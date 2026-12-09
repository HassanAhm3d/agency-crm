/*
 * What each agent does, as fixed steps. An answer from the model is only ever
 * used as text in one of these places; nothing in it can choose a step, a
 * customer, a channel or an address.
 */
import { z } from 'zod';
import { BUSINESS } from '../config.js';
import type { Db } from '../db.js';
import { currentConsent } from '../domain/consent.js';
import { logActivity } from '../domain/records.js';
import { listMembers, type Member } from '../platform/core.js';
import { STALE_DAYS } from '../routes/reports.js';
import { AgentError, type AgentKey } from './model.js';
import { practiceLead, practiceManager, practiceWrite } from './practice.js';
import type { Job, Outcome } from './worker.js';

const tidy = (s: string) => s.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f​-‏‪-‮⁦-⁩]|\p{Surrogate}/gu, '').replace(/\[\[|\]\]/g, '').trim();
const line = (max: number) => z.string().overwrite((s) => tidy(s).replace(/\s+/g, ' ').slice(0, max));
const cut = (s: string | null, max: number) => (s && s.length > max ? `${s.slice(0, max)}…` : s);
const days = (d: Date) => Math.floor((Date.now() - +d) / 86400_000);
const ago = (d: Date) => { const h = Math.round((Date.now() - +d) / 3600_000); return h < 1 ? 'less than an hour ago' : h === 1 ? '1 hour ago' : h < 48 ? `${h} hours ago` : `${Math.round(h / 24)} days ago`; };

/**
 * Links, addresses and phone numbers. Someone could fill in our form with
 * another person's email address and a link, to have us send that person the
 * link; so no draft may hold one, whoever wrote it first.
 */
const CONTACT_DETAILS = /https?:|www\.|\S@\S|\b[a-z0-9-]+\.(com|ca|net|org|io|co|ai|app|dev|info|biz|xyz|link|me|ly|ru|cn|uk|us|site|online|shop|store|top|tv|cc)\b|(\d[\s().-]{0,2}){10,}/i;

// ── Lead ────────────────────────────────────────────────────────────────────
const SERVICES = Object.keys(BUSINESS.services) as [keyof typeof BUSINESS.services, ...(keyof typeof BUSINESS.services)[]];
const LeadShape = z.object({
  services: z.array(z.enum(SERVICES)).describe('What they want from the agency, most important first'),
  need: line(120).describe('What they need, in at most 12 plain words, e.g. "New website with online booking". "Not clear yet" when they do not say.'),
  size: z.enum(['small', 'medium', 'large', 'unknown']).describe('small: one simple piece. medium: one larger project or a few pieces. large: several services or ongoing work.'),
  timing: z.enum(['now', 'soon', 'later', 'unknown']).describe('now: within days. soon: within weeks. later: just looking.'),
});
export type LeadAnswer = z.output<typeof LeadShape>;
export type LeadFacts = { inquiries: { received: string; came_from: string; asked_about: string | null; message: string | null }[]; already_on_file: string | null };
const LEAD_SYSTEM = `${BUSINESS.about}\n\nYou read new inquiries for the agency. Work out which services the customer wants, how big the job is and how soon they want it. Use only what they wrote; when they do not say, choose "unknown" rather than guessing.`;
const SIZE = { small: 'Small job', medium: 'Medium job', large: 'Large job', unknown: 'Size not clear yet' };
const TIMING = { now: 'wants it now', soon: 'wants it in the coming weeks', later: 'just looking for now', unknown: 'no date mentioned' };

const inquiriesOf = async (db: Db, contactId: string) => (await db.query(
  `SELECT source, interest, message, received_at, responded_at FROM lead_submissions WHERE contact_id = $1 ORDER BY responded_at IS NOT NULL, received_at DESC LIMIT 3`, [contactId])).rows;
const unanswered = async (db: Db, contactId: string) => !!(await db.one(`SELECT 1 AS x FROM lead_submissions WHERE contact_id = $1 AND responded_at IS NULL LIMIT 1`, [contactId]));

async function lead(j: Job): Promise<void> {
  const open = await j.look(async (db) => {
    // Written down now, so one that arrives while we work gets its own turn.
    await db.query(`UPDATE agent_runs SET covers = ARRAY(SELECT id::text FROM lead_submissions WHERE contact_id = $2 AND responded_at IS NULL) WHERE id = $1`, [j.run.id, j.run.contact_id]);
    const rows = (await inquiriesOf(db, j.run.contact_id!)).filter((i) => !i.responded_at);
    await j.step(db, 'read', 'inquiries', rows.length > 1 ? 'Read their unanswered inquiries' : 'Read the inquiry');
    return rows;
  });
  if (!open.length) return j.finish(async () => skip('Someone already answered them.'));
  await j.pause();
  const known = await j.look(async (db) => {
    await j.step(db, 'read', 'customers', 'Checked what we already know about them');
    return (await db.one(`SELECT interest FROM contacts WHERE id = $1`, [j.run.contact_id]))?.interest as string | null;
  });
  await j.pause();
  await j.look((db) => j.step(db, 'think', 'lead', 'Working out what they need, how big it is and how soon'));
  const facts: LeadFacts = {
    inquiries: open.map((i) => ({ received: ago(i.received_at), came_from: i.source, asked_about: cut(i.interest, 200), message: cut(i.message, 2500) })),
    already_on_file: cut(known, 200),
  };
  const a = await j.think({ agent: 'lead', system: LEAD_SYSTEM, facts, schema: LeadShape, maxTokens: 2000 }, () => practiceLead(facts));
  const clear = a.need && !/^not clear/i.test(a.need) && !CONTACT_DETAILS.test(a.need) ? a.need : null;
  const services = [...new Set(a.services)].filter((s) => s !== 'other').map((s) => BUSINESS.services[s]).join(', ');
  const wants = clear ?? (services ? services[0]!.toUpperCase() + services.slice(1) : null);
  const team = (await listMembers(j.workplace.id)).filter((m) => m.active && m.role === 'rep');

  await j.finish(async (db, c) => {
    if (c!.archived_at) return skip('The client was archived.');
    if (wants && !c!.interest) {
      await db.query(`UPDATE contacts SET interest = $2, updated_at = now() WHERE id = $1`, [c!.id, wants]);
      await j.step(db, 'write', 'customers', 'Filled in what they need');
    }
    if (!c!.assigned_to && team.length) {
      const to = await leastBusy(db, team);
      await db.query(`UPDATE contacts SET assigned_to = $2, updated_at = now() WHERE id = $1`, [c!.id, to.id]);
      await db.query(`UPDATE deals SET assigned_to = $2, updated_at = now() WHERE contact_id = $1 AND closed_at IS NULL AND archived_at IS NULL AND assigned_to IS NULL`, [c!.id, to.id]);
      await logActivity(db, c!.id, 'assigned', `Given to ${to.name} by the lead agent`, null);
      await j.step(db, 'write', 'team', `Gave them to ${to.name}, who has the fewest open deals`);
    }
    const summary = `${wants ? `Wants: ${wants}` : 'It is not clear yet what they want'}. ${SIZE[a.size]}, ${TIMING[a.timing]}.`;
    await logActivity(db, c!.id, 'agent', `Lead agent${j.practice ? ' (practice)' : ''}: ${summary}`, null);
    const on = (await db.one(`SELECT enabled FROM agent_settings WHERE agent = 'reply' FOR SHARE`))?.enabled !== false;
    if (!(await unanswered(db, c!.id))) await j.step(db, 'note', 'lead', 'Someone answered them in the meantime, so no draft is needed');
    else if (!on) await j.step(db, 'note', 'lead', 'The reply agent is paused, so no draft was asked for');
    else {
      await db.query(`INSERT INTO agent_runs (agent, trigger, practice, contact_id, deal_id, parent_run_id, dedupe_key) VALUES ('reply', 'handoff', $1, $2, $3, $4, $5) ON CONFLICT (tenant_id, dedupe_key) DO NOTHING`,
        [j.practice, c!.id, j.run.deal_id, j.run.id, `reply:${j.run.id}`]);
      await j.step(db, 'handoff', 'reply', 'Asked the reply agent for a draft');
    }
    return { status: 'done', summary, reason: 'A new inquiry came in.' };
  });
}
async function leastBusy(db: Db, team: Member[]): Promise<Member> {
  const r = await db.one(
    `SELECT m.id, (SELECT count(*) FROM deals d WHERE d.assigned_to = m.id AND d.closed_at IS NULL AND d.archived_at IS NULL) AS deals,
       (SELECT count(*) FROM contacts c WHERE c.assigned_to = m.id AND c.created_at > now() - interval '7 days') AS recent
     FROM unnest($1::uuid[]) m (id) ORDER BY deals, recent, id LIMIT 1`, [team.map((m) => m.id)]);
  return team.find((m) => m.id === r!.id)!;
}

// ── Writing to a customer: reply and follow-up ──────────────────────────────
const WriteShape = z.object({
  message: z.string().overwrite(tidy).describe('The message, ready to send, without a signature'),
  why: line(200).describe('One short sentence for our own salesperson: what the message answers and what to check'),
});
export type WriteAnswer = z.output<typeof WriteShape>;
export type WriteFacts = {
  channel: 'email' | 'text message'; customer_first_name: string; need: string | null; quiet_for_days: number | null;
  inquiries: { received: string; asked_about: string | null; message: string | null }[]; earlier_contact: { when: string; how: string; what: string }[];
};
const RULES = `Write as the agency, in "I" or "we", in the language the customer wrote in. Warm, plain and short: at most 4 sentences for a text message, 120 words for an email. No subject line, signature, emoji or exclamation marks. Suggest a short call and ask which day suits them.
Never state or promise a price, discount, timeline, guarantee, past result or the name of another client: you do not have them, so say it is something to go through on the call. Never write a link, web address, email address or phone number, not even one the customer gave; say "your website" instead.`;
const REPLY_SYSTEM = `${BUSINESS.about}\n\nYou draft the agency's answer to a customer. A person reads, edits and sends it. Answer what they asked as far as the facts allow.\n${RULES}`;
const NUDGE_SYSTEM = `${BUSINESS.about}\n\nYou draft a friendly follow-up to a customer whose proposal or conversation has gone quiet. A person reads, edits and sends it. Refer to what they need, ask one easy question, and make it easy to say no. No pressure.\n${RULES}`;

type Channel = 'email' | 'sms';
const LIMIT = { email: 3000, sms: 800 };
const NAME = { email: 'an email', sms: 'a text message' };
/** Where we may write to them today: express permission first, then email. Null when we may not write at all. */
export async function permittedChannel(db: Db, contact: Record<string, any>, only?: Channel): Promise<Channel | null> {
  const ok = (await currentConsent(db, contact)).filter((c) => c.channel !== 'phone' && !!(c.channel === 'email' ? contact.email : contact.phone)
    && (c.status === 'express' || c.status === 'implied') && (!only || c.channel === only));
  return ((ok.find((c) => c.status === 'express') ?? ok[0])?.channel as Channel | undefined) ?? null;
}
export const NO_PERMISSION = 'We have no permission to email or text them, so no message was written.';

/** Only what is needed to write: no contact details, internal notes or money. */
async function history(db: Db, contactId: string): Promise<WriteFacts['earlier_contact']> {
  return (await db.query(`SELECT kind, body, created_at FROM activities WHERE contact_id = $1 AND kind IN ('call','text','email','visit') ORDER BY created_at DESC LIMIT 6`, [contactId])).rows
    .map((a) => ({ when: ago(a.created_at), how: a.kind, what: cut(a.body, 500)! }));
}
const firstName = (name: string) => (tidy(name).split(/\s+/)[0] ?? '').slice(0, 30);

/** Refuses a draft nobody should be handed, and adds who it is from and how to say stop. */
async function finished(j: Job, a: WriteAnswer, f: WriteFacts, channel: Channel, ownerId: string | null) {
  if (!a.message || a.message.length > LIMIT[channel]) throw new AgentError('The AI gave an answer we could not use.', { retry: true });
  if (CONTACT_DETAILS.test(a.message)) throw new AgentError('The AI put a link, address or phone number in the draft, which agents may not do. Please write this one yourself.', { retry: true });
  const theirs = JSON.stringify(f.inquiries), odd = (a.message.match(/[$€£]\s?\d[\d,.]*|\b\d[\d,.]*\s?(dollars|percent|%)/gi) ?? []).filter((m) => !theirs.includes(m));
  const owner = ownerId ? (await listMembers(j.workplace.id)).find((x) => x.id === ownerId && x.active) : null;
  const from = [owner && firstName(owner.name), j.workplace.name.replace(/\s*\((demo|sample)\)$/i, '')].filter(Boolean), nudge = f.quiet_for_days !== null;
  const draft = channel === 'email'
    ? [a.message, nudge && 'If you would rather not hear from us, just reply and say so.', [...from, j.workplace.mailing_address].filter(Boolean).join('\n')].filter(Boolean).join('\n\n')
    : `${a.message}${nudge ? ' Reply STOP and we will not text again.' : ''}\n${from.join(', ')}`;
  return { draft, why: CONTACT_DETAILS.test(a.why) ? '' : a.why, warning: odd.length ? `Check before sending: it mentions ${odd.join(', ')}.` : '' };
}
/** One draft per customer waits at a time; a newer one replaces it. */
async function putUp(j: Job, db: Db, contactId: string, kind: 'reply' | 'nudge', channel: Channel, draft: string) {
  await expire(db, `contact_id = $1 AND status = 'waiting'`, [contactId]);
  await db.query(`INSERT INTO approvals (run_id, contact_id, kind, channel, draft) VALUES ($1, $2, $3, $4, $5)`, [j.run.id, contactId, kind, channel, draft]);
  await j.step(db, 'write', 'approvals', `Wrote ${NAME[channel]} for a person to check`);
}
/** Drafts that may no longer be used, and the runs that were waiting for a decision on them. */
export async function expire(db: Db, where: string, params: unknown[]): Promise<number> {
  const gone = (await db.query(`UPDATE approvals SET status = 'expired', final_text = NULL, decided_by = NULL, decided_at = now() WHERE ${where} RETURNING run_id`, params)).rows.map((x) => x.run_id);
  if (gone.length) await db.query(`UPDATE agent_runs SET status = 'done' WHERE id = ANY ($1::uuid[]) AND status = 'waiting'`, [gone]);
  return gone.length;
}

async function reply(j: Job): Promise<void> {
  const asked = j.run.trigger === 'person';
  const { c, channel } = await j.look(async (db) => {
    const c = (await db.one(`SELECT * FROM contacts WHERE id = $1`, [j.run.contact_id]))!;
    await j.step(db, 'read', 'customers', 'Read who they are and whether we may write to them');
    return { c, channel: await permittedChannel(db, c) };
  });
  if (!channel) return j.finish(async () => skip(NO_PERMISSION));
  await j.pause();
  const { inquiries, earlier } = await j.look(async (db) => {
    const all = await inquiriesOf(db, j.run.contact_id!), open = all.filter((i) => !i.responded_at), earlier = await history(db, j.run.contact_id!);
    await j.step(db, 'read', 'inquiries', `Read ${open.length ? 'what they asked' : 'their earlier inquiries'}${earlier.length ? ' and our earlier contact' : ''}`);
    return { inquiries: open.length ? open : asked ? all : [], earlier };
  });
  if (!inquiries.length && !asked) return j.finish(async () => skip('Someone already answered them.'));
  await j.pause();
  await j.look((db) => j.step(db, 'think', 'reply', 'Writing a draft'));
  const facts: WriteFacts = {
    channel: channel === 'email' ? 'email' : 'text message', customer_first_name: firstName(c.name), need: cut(c.interest, 200), quiet_for_days: null,
    inquiries: inquiries.map((i) => ({ received: ago(i.received_at), asked_about: cut(i.interest, 200), message: cut(i.message, 2500) })), earlier_contact: earlier,
  };
  const a = await j.think({ agent: 'reply', system: REPLY_SYSTEM, facts, schema: WriteShape, maxTokens: 3000 }, () => practiceWrite(facts));
  const text = await finished(j, a, facts, channel, c.assigned_to);

  await j.finish(async (db, now) => {
    if (now!.archived_at) return skip('The client was archived.');
    if (!(await permittedChannel(db, now!, channel))) return skip('They asked us to stop, or permission ran out, while the draft was being written.');
    if (!asked && !(await unanswered(db, now!.id))) return skip('Someone answered them while the draft was being written.');
    await putUp(j, db, now!.id, 'reply', channel, text.draft);
    return { status: 'waiting', summary: `Drafted ${NAME[channel]} for a person to approve.`, reason: [text.why, text.warning].filter(Boolean).join(' ') || 'They are waiting for an answer.' };
  });
}

/** Quiet long enough, still open, and nobody has a task for it. `d` is the deal. */
export const QUIET = `d.closed_at IS NULL AND d.archived_at IS NULL AND d.last_touch_at <= now() - make_interval(days => ${STALE_DAYS})`;
export const NO_TASK = `NOT EXISTS (SELECT 1 FROM tasks t WHERE t.done_at IS NULL AND (t.deal_id = d.id OR t.contact_id = d.contact_id))`;
const MOVED = 'It is no longer quiet: someone got in touch, closed it, or already has a task for it.';

async function followup(j: Job): Promise<void> {
  const dealNow = (db: Db) => db.one(`SELECT d.id, d.title, d.assigned_to, d.last_touch_at FROM deals d WHERE d.id = $1 AND d.contact_id = $2 AND ${QUIET} AND ${NO_TASK}`, [j.run.deal_id, j.run.contact_id]);
  const deal = await j.look(async (db) => {
    const d = await dealNow(db);
    await j.step(db, 'read', 'deals', 'Checked how long it has been quiet');
    return d;
  });
  if (!deal) return j.finish(async () => skip(MOVED));
  await j.pause();
  const { c, channel, inquiries, earlier } = await j.look(async (db) => {
    const c = (await db.one(`SELECT * FROM contacts WHERE id = $1`, [j.run.contact_id]))!;
    await j.step(db, 'read', 'customers', 'Read their history and whether we may write to them');
    return { c, channel: await permittedChannel(db, c), inquiries: await inquiriesOf(db, c.id), earlier: await history(db, c.id) };
  });
  const quiet = days(deal.last_touch_at);
  let text: Awaited<ReturnType<typeof finished>> | null = null;
  await j.pause();
  if (channel) {
    await j.look((db) => j.step(db, 'think', 'followup', 'Writing a friendly follow-up'));
    const facts: WriteFacts = {
      channel: channel === 'email' ? 'email' : 'text message', customer_first_name: firstName(c.name), need: cut(c.interest, 200), quiet_for_days: quiet,
      inquiries: inquiries.map((i) => ({ received: ago(i.received_at), asked_about: cut(i.interest, 200), message: cut(i.message, 1500) })), earlier_contact: earlier,
    };
    const a = await j.think({ agent: 'followup', system: NUDGE_SYSTEM, facts, schema: WriteShape, maxTokens: 2500 }, () => practiceWrite(facts));
    text = await finished(j, a, facts, channel, deal.assigned_to ?? c.assigned_to);
  }
  await j.finish(async (db, now) => {
    const d = await dealNow(db);
    if (!d || now!.archived_at) return skip(MOVED);
    const title = `Follow up: ${d.title}`.slice(0, 200), reason = `No contact for ${quiet} days.`;
    await db.query(
      `INSERT INTO tasks (contact_id, deal_id, title, notes, due_at, assigned_to) VALUES ($1, $2, $3, $4,
         greatest(now() + interval '2 hours', ((now() AT TIME ZONE $6)::date + time '17:00') AT TIME ZONE $6), $5)`,
      [now!.id, d.id, title, `${reason} Added by the follow-up agent.`, d.assigned_to ?? now!.assigned_to, j.workplace.timezone]);
    await logActivity(db, now!.id, 'task', `Task added by the follow-up agent${j.practice ? ' (practice)' : ''}: ${title}`, null);
    await j.step(db, 'write', 'tasks', 'Added a task to follow up');
    if (!text || !channel || !(await permittedChannel(db, now!, channel))) {
      await j.step(db, 'note', 'followup', NO_PERMISSION);
      return { status: 'done', summary: 'Added a task to follow up. No message was written.', reason: `${reason} ${NO_PERMISSION}` };
    }
    await putUp(j, db, now!.id, 'nudge', channel, text.draft);
    return { status: 'waiting', summary: `Added a task and drafted ${NAME[channel]} for a person to approve.`, reason: [reason, text.warning].filter(Boolean).join(' ') };
  });
}

// ── Manager ─────────────────────────────────────────────────────────────────
const ManagerShape = z.object({ summary: z.string().overwrite((s) => tidy(s).slice(0, 2500)).describe('The summary, as short plain lines without headings or markdown') });
export type ManagerAnswer = z.output<typeof ManagerShape>;
export type ManagerFacts = {
  new_inquiries: number; inquiries_unanswered: number; quiet_proposals: number; drafts_to_approve: number; tasks_overdue: number; won_yesterday: number;
  who_to_call: { who: string; why: string }[]; work_waiting: { who: string; days: number }[];
};
const MANAGER_SYSTEM = `${BUSINESS.about}\n\nYou write the morning summary for the people who run the agency. At most 8 short lines: what came in, which proposals have gone quiet, which client work is waiting or stuck, and who to call first and why. Clients appear as codes such as C1; write the code exactly as given, our system shows the name. Use only these numbers. Plain words, no headings.`;

/** Numbers and codes only: no customer text reaches this agent, and names are added when the page is shown. */
async function manager(j: Job): Promise<void> {
  const refs: string[] = [];
  const ref = (id: string) => { if (!refs.includes(id)) refs.push(id); return `C${refs.indexOf(id) + 1}`; };
  const HERE = `JOIN contacts c ON c.archived_at IS NULL AND c.id =`;
  const came = await j.look(async (db) => {
    await j.step(db, 'read', 'inquiries', 'Counted what came in and who is still waiting');
    return {
      n: (await db.one(`SELECT count(*) FILTER (WHERE s.received_at > now() - interval '1 day')::int AS fresh, count(*) FILTER (WHERE s.responded_at IS NULL)::int AS open FROM lead_submissions s ${HERE} s.contact_id`))!,
      waiting: (await db.query(`SELECT s.contact_id AS id, min(s.received_at) AS at FROM lead_submissions s ${HERE} s.contact_id WHERE s.responded_at IS NULL AND s.received_at > now() - interval '30 days' GROUP BY 1 ORDER BY 2 DESC LIMIT 3`)).rows,
    };
  });
  await j.pause();
  const deals = await j.look(async (db) => {
    await j.step(db, 'read', 'deals', 'Looked for proposals that went quiet');
    return {
      n: (await db.one(`SELECT count(*)::int AS n FROM deals d ${HERE} d.contact_id WHERE ${QUIET}`))!.n as number,
      top: (await db.query(`SELECT d.contact_id AS id, d.last_touch_at AS at FROM deals d ${HERE} d.contact_id WHERE ${QUIET} ORDER BY d.value_cents DESC, d.last_touch_at LIMIT 3`)).rows,
      won: (await db.one(`SELECT count(*)::int AS n FROM deals d JOIN stages s ON s.id = d.stage_id AND s.kind = 'won' WHERE d.archived_at IS NULL AND d.closed_at > now() - interval '1 day'`))!.n as number,
    };
  });
  await j.pause();
  const work = await j.look(async (db) => {
    await j.step(db, 'read', 'tasks', 'Checked client work that is waiting or stuck, and overdue tasks');
    return {
      items: (await db.query(`SELECT w.contact_id AS id, min(w.updated_at) AS at FROM work_items w ${HERE} w.contact_id WHERE w.status = 'waiting' OR (w.status = 'doing' AND w.updated_at < now() - interval '7 days') GROUP BY 1 ORDER BY 2 LIMIT 5`)).rows,
      overdue: (await db.one(`SELECT count(*)::int AS n FROM tasks WHERE done_at IS NULL AND due_at < now()`))!.n as number,
    };
  });
  await j.pause();
  const drafts = await j.look(async (db) => {
    await j.step(db, 'read', 'approvals', 'Counted drafts waiting for a decision');
    return (await db.one(`SELECT count(*)::int AS n FROM approvals WHERE status = 'waiting'`))!.n as number;
  });
  const waiting = came.waiting.map((w) => ({ who: ref(w.id), why: `wrote ${ago(w.at)} and has no answer` }));
  const facts: ManagerFacts = {
    new_inquiries: came.n.fresh, inquiries_unanswered: came.n.open, quiet_proposals: deals.n, drafts_to_approve: drafts, tasks_overdue: work.overdue, won_yesterday: deals.won,
    who_to_call: [...waiting, ...deals.top.filter((d) => !refs.includes(d.id)).map((d) => ({ who: ref(d.id), why: `quiet for ${days(d.at)} days` }))],
    work_waiting: work.items.map((w) => ({ who: ref(w.id), days: days(w.at) })),
  };
  await j.look((db) => j.step(db, 'think', 'manager', 'Writing the summary'));
  const a = await j.think({ agent: 'manager', system: MANAGER_SYSTEM, facts, schema: ManagerShape, maxTokens: 3000 }, () => practiceManager(facts));
  if (!a.summary || CONTACT_DETAILS.test(a.summary)) throw new AgentError('The AI gave an answer we could not use.', { retry: true });
  await j.finish(async (db) => {
    // A code becomes [[customer id]], which the page turns into today's name. Holding the records stops one being erased as we write.
    const alive = new Set((await db.query(`SELECT id FROM contacts WHERE id = ANY ($1::uuid[]) ORDER BY id FOR KEY SHARE`, [refs])).rows.map((r) => r.id));
    const summary = a.summary.replace(/\bC(\d{1,2})\b/g, (_, n) => { const id = refs[Number(n) - 1]; return id && alive.has(id) ? `[[${id}]]` : 'a client'; });
    await j.step(db, 'write', 'reports', "Saved this morning's summary");
    return { status: 'done', summary, reason: 'The daily morning summary.' };
  });
}

const skip = (why: string): Outcome => ({ status: 'skipped', summary: 'Nothing to do.', reason: why });
export const JOBS: Record<AgentKey, (j: Job) => Promise<void>> = { lead, reply, followup, manager };

/** Puts customers' present names where [[id]] stands. */
export async function withNames(db: Db, texts: (string | null)[]): Promise<(string | null)[]> {
  const REF = /\[\[([0-9a-f-]{36})\]\]/g, ids = [...new Set(texts.flatMap((t) => [...(t ?? '').matchAll(REF)].map((m) => m[1]!)))];
  if (!ids.length) return texts;
  const names = new Map((await db.query(`SELECT id, name FROM contacts WHERE id = ANY ($1::uuid[])`, [ids])).rows.map((r) => [r.id as string, r.name as string]));
  return texts.map((t) => t && t.replace(REF, (_, id) => names.get(id) ?? 'a removed client'));
}
