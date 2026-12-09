/*
 * The end-of-day email to the owners. Built only from the database: no AI, no
 * cost. Every value from the database is escaped before it reaches the HTML.
 * Wording is for owners who are not developers: plain and short.
 */
import { config } from '../config.js';
import { withTenant, type Db } from '../db.js';
import { listMembers } from '../platform/core.js';
import type { ReviewTenant } from '../platform/review.js';

const NAVY = '#182742', GOLD = '#B8973F', SOFT = '#5d6880', LINE = '#ece6d6', CREAM = '#faf7ef';
const MAX = 25; // per list; the rest is "and N more"

type Row = Record<string, any>;
export type ReviewData = {
  day: string; // "Sat Dec 6"
  longDay: string; // "Saturday, December 6"
  inquiries: Row[]; inquiriesTotal: number;
  won: Row[]; lost: Row[]; moved: Row[];
  tasksDone: Row[]; tasksOverdue: Row[]; tasksTomorrow: Row[];
  waiting: Row[]; waitingTotal: number;
  ours: Row[]; clientAgents: Row[];
  workDone: Row[]; workNew: Row[]; contractsSigned: Row[];
  meetings: Row[];
};
export type Review = { subject: string; html: string; text: string; quiet: boolean; data: ReviewData };

const AGENT_NAMES: Record<string, string> = { lead: 'Lead', reply: 'Reply', followup: 'Follow-up', manager: 'Manager' };

/** Everything the email says, read in one transaction at `at` (default now). */
export async function gatherReview(db: Db, tz: string, names: Map<string, string>, at = new Date()): Promise<ReviewData> {
  const T0 = `(date_trunc('day', $1::timestamptz AT TIME ZONE $2) AT TIME ZONE $2)`;
  const T1 = `((date_trunc('day', $1::timestamptz AT TIME ZONE $2) + interval '1 day') AT TIME ZONE $2)`;
  const T2 = `((date_trunc('day', $1::timestamptz AT TIME ZONE $2) + interval '2 days') AT TIME ZONE $2)`;
  const p = [at.toISOString(), tz];
  // Postgres refuses a parameter a statement does not use.
  const q = async (sql: string) => (await db.query(sql, sql.includes('$2') ? p : sql.includes('$1') ? p.slice(0, 1) : [])).rows;
  const who = (id: string | null) => (id ? names.get(id) ?? 'Someone who left' : null);

  const inquiries = await q(
    `SELECT s.contact_id, c.name, coalesce(s.interest, c.interest) AS interest, s.source, c.assigned_to, s.received_at, count(*) OVER () AS total
     FROM lead_submissions s JOIN contacts c ON c.id = s.contact_id
     WHERE s.received_at >= ${T0} AND s.received_at < ${T1} ORDER BY s.received_at LIMIT ${MAX}`);
  const stageMoves = await q(
    `SELECT * FROM (SELECT DISTINCT ON (e.deal_id) e.deal_id, d.contact_id, c.name, d.title, d.value_cents, d.lost_reason, s.name AS stage, s.kind, e.user_id, e.created_at
       FROM deal_events e JOIN deals d ON d.id = e.deal_id JOIN contacts c ON c.id = d.contact_id JOIN stages s ON s.id = e.to_stage_id
       WHERE e.from_stage_id IS NOT NULL AND e.created_at >= ${T0} AND e.created_at < ${T1} ORDER BY e.deal_id, e.created_at DESC) x
     ORDER BY created_at LIMIT 100`);
  const taskCols = `t.id, t.title, t.contact_id, c.name AS contact_name, t.assigned_to, t.done_by, t.due_at, t.done_at`;
  const tasksDone = await q(`SELECT ${taskCols} FROM tasks t LEFT JOIN contacts c ON c.id = t.contact_id WHERE t.done_at >= ${T0} AND t.done_at < ${T1} ORDER BY t.done_at LIMIT 100`);
  const tasksOverdue = await q(`SELECT ${taskCols} FROM tasks t LEFT JOIN contacts c ON c.id = t.contact_id WHERE t.done_at IS NULL AND t.due_at < $1::timestamptz AND (c.id IS NULL OR c.archived_at IS NULL) ORDER BY t.due_at LIMIT 100`);
  const tasksTomorrow = await q(`SELECT ${taskCols} FROM tasks t LEFT JOIN contacts c ON c.id = t.contact_id WHERE t.done_at IS NULL AND t.due_at >= ${T1} AND t.due_at < ${T2} AND (c.id IS NULL OR c.archived_at IS NULL) ORDER BY t.due_at LIMIT 100`);
  const waiting = await q(
    `SELECT a.id, a.kind, a.channel, a.contact_id, c.name, c.assigned_to, a.created_at, count(*) OVER () AS total
     FROM approvals a JOIN contacts c ON c.id = a.contact_id WHERE a.status = 'waiting' ORDER BY a.created_at LIMIT ${MAX}`);
  const ours = await q(
    `SELECT agent, count(*) FILTER (WHERE status IN ('done','waiting') AND finished_at >= ${T0} AND finished_at < ${T1})::int AS done,
       count(*) FILTER (WHERE status = 'failed' AND finished_at >= ${T0} AND finished_at < ${T1})::int AS failed,
       count(*) FILTER (WHERE (status = 'queued' AND run_after < $1::timestamptz - interval '1 hour') OR (status = 'running' AND lease_until < $1::timestamptz))::int AS stuck
     FROM agent_runs WHERE finished_at >= ${T0} OR status IN ('queued','running') GROUP BY agent`);
  const clientAgents = await q(
    `SELECT a.id, a.name, a.state, a.last_error, a.contact_id, c.name AS client_name, coalesce(n.done, 0) AS done, coalesce(n.failed, 0) AS failed, coalesce(n.running, 0) AS running
     FROM client_agents a JOIN contacts c ON c.id = a.contact_id AND c.archived_at IS NULL
     LEFT JOIN LATERAL (SELECT count(*) FILTER (WHERE r.status = 'done')::int AS done, count(*) FILTER (WHERE r.status = 'failed')::int AS failed, count(*) FILTER (WHERE r.status = 'running')::int AS running
       FROM client_agent_runs r WHERE r.client_agent_id = a.id AND r.started_at < ${T1} AND (r.finished_at >= ${T0} OR r.status = 'running')) n ON true
     WHERE a.state = 'error' OR n.done + n.failed + n.running > 0 ORDER BY a.state <> 'error', c.name, a.name LIMIT 50`);
  const workDone = await q(`SELECT w.id, w.title, w.service, w.contact_id, c.name, w.owner_id FROM work_items w JOIN contacts c ON c.id = w.contact_id WHERE w.done_at >= ${T0} AND w.done_at < ${T1} ORDER BY w.done_at LIMIT ${MAX}`);
  const workNew = await q(`SELECT w.id, w.title, w.service, w.contact_id, c.name, w.owner_id FROM work_items w JOIN contacts c ON c.id = w.contact_id WHERE w.created_at >= ${T0} AND w.created_at < ${T1} AND w.status <> 'done' ORDER BY w.created_at LIMIT ${MAX}`);
  const contractsSigned = await q(`SELECT k.id, k.title, k.value_cents, k.contact_id, c.name FROM contracts k JOIN contacts c ON c.id = k.contact_id WHERE k.signed_on = ($1::timestamptz AT TIME ZONE $2)::date ORDER BY k.title LIMIT ${MAX}`);
  const meetings = await q(`SELECT m.id, m.title, m.starts_at, m.place, m.who, m.contact_id, c.name FROM meetings m JOIN contacts c ON c.id = m.contact_id WHERE m.starts_at >= ${T1} AND m.starts_at < ${T2} ORDER BY m.starts_at LIMIT ${MAX}`);

  const withWho = <R extends Row>(rows: R[], key: string) => rows.map((r) => ({ ...r, who: who(r[key]) }));
  const fmt = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('en-US', { timeZone: tz, ...o }).format(at);
  return {
    day: fmt({ weekday: 'short', month: 'short', day: 'numeric' }).replace(',', ''),
    longDay: fmt({ weekday: 'long', month: 'long', day: 'numeric' }),
    inquiries: withWho(inquiries, 'assigned_to'), inquiriesTotal: Number(inquiries[0]?.total ?? 0),
    won: withWho(stageMoves.filter((m) => m.kind === 'won'), 'user_id'),
    lost: withWho(stageMoves.filter((m) => m.kind === 'lost'), 'user_id'),
    moved: withWho(stageMoves.filter((m) => m.kind === 'open'), 'user_id'),
    tasksDone: withWho(tasksDone.map((t) => ({ ...t, person: t.done_by ?? t.assigned_to })), 'person'),
    tasksOverdue: withWho(tasksOverdue, 'assigned_to'),
    tasksTomorrow: withWho(tasksTomorrow, 'assigned_to'),
    waiting: withWho(waiting, 'assigned_to'), waitingTotal: Number(waiting[0]?.total ?? 0),
    ours: ours.filter((o) => o.done || o.failed || o.stuck).sort((a, b) => Object.keys(AGENT_NAMES).indexOf(a.agent) - Object.keys(AGENT_NAMES).indexOf(b.agent)),
    clientAgents,
    workDone: withWho(workDone, 'owner_id'), workNew: withWho(workNew, 'owner_id'), contractsSigned,
    meetings,
  };
}

export async function buildReview(tenant: ReviewTenant, at = new Date()): Promise<Review> {
  const names = new Map((await listMembers(tenant.id)).map((m) => [m.id, m.name]));
  const data = await withTenant(tenant.id, (db) => gatherReview(db, tenant.timezone, names, at));
  return renderReview(tenant, data);
}

// ── Words ───────────────────────────────────────────────────────────────────
const esc = (v: unknown) => String(v ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!);
/** Plain text: no control characters, one line. */
const flat = (v: unknown) => String(v ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const money = (cents: number) => `$${Math.round(cents / 100).toLocaleString('en-CA')}`;
const SOURCE: Record<string, string> = { website: 'website', phone: 'phone call', facebook: 'Facebook', instagram: 'Instagram', walk_in: 'walk-in', referral: 'referral', import: 'import', manual: 'added by hand' };

type Item = { text: string; href?: string; note?: string; tone?: 'bad' | 'good' };
type Group = { label?: string; items: Item[]; more?: number };
type Block = { heading: string; groups: Group[]; more?: number };
const PER_GROUP = 12;
/** Long groups end in "and N more", so a busy day stays readable. */
const capped = (g: Group): Group => (g.items.length > PER_GROUP ? { ...g, items: g.items.slice(0, PER_GROUP), more: (g.more ?? 0) + g.items.length - PER_GROUP } : g);

function byPerson(rows: Row[], line: (r: Row) => Item): { label?: string; items: Item[] }[] {
  const groups = new Map<string, Item[]>();
  for (const r of rows) {
    const k = r.who ?? 'Nobody yet';
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k)!.push(line(r));
  }
  return [...groups].sort(([a], [b]) => (a === 'Nobody yet' ? 1 : b === 'Nobody yet' ? -1 : a.localeCompare(b))).map(([label, items]) => ({ label, items }));
}

export function renderReview(tenant: ReviewTenant, d: ReviewData): Review {
  const url = config.publicUrl, contact = (id: string) => `${url}/contacts/${id}`;
  const time = (t: Date) => new Intl.DateTimeFormat('en-US', { timeZone: tenant.timezone, hour: 'numeric', minute: '2-digit' }).format(t);
  const blocks: Block[] = [];

  if (d.inquiries.length) blocks.push({
    heading: `New inquiries today (${d.inquiriesTotal})`,
    groups: [{ items: d.inquiries.map((r) => ({ text: flat(r.name), href: contact(r.contact_id), note: [r.interest ? flat(r.interest) : null, `from ${SOURCE[r.source] ?? flat(r.source)}`, r.who ? `with ${r.who}` : 'not given to anyone yet'].filter(Boolean).join(' · ') })) }],
    more: d.inquiriesTotal - d.inquiries.length,
  });
  const deals: Block['groups'] = [];
  if (d.won.length) deals.push({ label: 'Won', items: d.won.map((r) => ({ text: flat(r.name), href: contact(r.contact_id), note: [flat(r.title), r.value_cents ? money(r.value_cents) : null, r.who ? `by ${r.who}` : null].filter(Boolean).join(' · '), tone: 'good' as const })) });
  if (d.lost.length) deals.push({ label: 'Lost', items: d.lost.map((r) => ({ text: flat(r.name), href: contact(r.contact_id), note: [flat(r.title), r.lost_reason ? `why: ${flat(r.lost_reason)}` : null].filter(Boolean).join(' · '), tone: 'bad' as const })) });
  if (d.moved.length) deals.push({ label: 'Moved forward or back', items: d.moved.map((r) => ({ text: flat(r.name), href: contact(r.contact_id), note: `now at ${flat(r.stage)}${r.who ? ` · by ${r.who}` : ''}` })) });
  if (deals.length) blocks.push({ heading: 'Deals that changed today', groups: deals });

  const task = (r: Row, when?: string): Item => ({ text: flat(r.title), href: r.contact_id ? contact(r.contact_id) : `${url}/tasks`, note: [r.contact_name ? flat(r.contact_name) : null, when].filter(Boolean).join(' · ') || undefined });
  const days = (due: Date) => { const n = Math.max(1, Math.floor((Date.now() - +due) / 86_400_000)); return n === 1 ? 'a day late' : `${n} days late`; };
  if (d.tasksDone.length) blocks.push({ heading: `Tasks done today (${d.tasksDone.length})`, groups: byPerson(d.tasksDone, (r) => task(r)) });
  if (d.tasksOverdue.length) blocks.push({ heading: `Tasks running late (${d.tasksOverdue.length})`, groups: byPerson(d.tasksOverdue, (r) => ({ ...task(r, days(new Date(r.due_at))), tone: 'bad' })) });
  if (d.tasksTomorrow.length) blocks.push({ heading: `Tasks due tomorrow (${d.tasksTomorrow.length})`, groups: byPerson(d.tasksTomorrow, (r) => task(r, time(new Date(r.due_at)))) });

  if (d.waiting.length) blocks.push({
    heading: `Waiting for your approval (${d.waitingTotal})`,
    groups: [{ items: d.waiting.map((r) => ({ text: flat(r.name), href: `${url}/agents/waiting`, note: `${r.kind === 'nudge' ? 'a follow-up' : 'a reply'} by ${r.channel === 'sms' ? 'text' : 'email'}, written by our agent` })) }],
    more: d.waitingTotal - d.waiting.length,
  });

  const agentGroups: Block['groups'] = [];
  if (d.ours.length) agentGroups.push({ label: 'Our agents', items: d.ours.map((o) => ({
    text: AGENT_NAMES[o.agent] ?? flat(o.agent), href: `${url}/agents/${encodeURIComponent(o.agent)}`,
    note: [o.done ? `${plural(o.done, 'job')} done` : 'nothing done', o.failed ? `${o.failed} failed` : null, o.stuck ? `${o.stuck} stuck` : null].filter(Boolean).join(' · '),
    tone: o.failed || o.stuck ? 'bad' as const : undefined,
  })) });
  if (d.clientAgents.length) agentGroups.push({ label: 'Agents we run for clients', items: d.clientAgents.map((a) => ({
    text: `${flat(a.name)} for ${flat(a.client_name)}`, href: contact(a.contact_id),
    note: [a.done || a.failed || a.running ? `${plural(a.done + a.failed + a.running, 'run')} today` : null, a.failed ? `${a.failed} failed` : null, a.running ? `${a.running} still going` : null,
      a.state === 'error' ? `needs a look: ${flat(a.last_error) || 'it reported a problem'}` : null].filter(Boolean).join(' · '),
    tone: a.state === 'error' || a.failed ? 'bad' as const : undefined,
  })) });
  if (agentGroups.length) blocks.push({ heading: 'What the agents did today', groups: agentGroups });

  const work: Block['groups'] = [];
  if (d.workDone.length) work.push({ label: 'Finished', items: d.workDone.map((w) => ({ text: flat(w.title), href: contact(w.contact_id), note: [flat(w.name), w.service ? flat(w.service) : null, w.who ? `by ${w.who}` : null].filter(Boolean).join(' · '), tone: 'good' as const })) });
  if (d.workNew.length) work.push({ label: 'Added', items: d.workNew.map((w) => ({ text: flat(w.title), href: contact(w.contact_id), note: [flat(w.name), w.service ? flat(w.service) : null, w.who ? `for ${w.who}` : null].filter(Boolean).join(' · ') })) });
  if (d.contractsSigned.length) work.push({ label: 'Contracts signed', items: d.contractsSigned.map((k) => ({ text: flat(k.title), href: contact(k.contact_id), note: [flat(k.name), k.value_cents ? money(k.value_cents) : null].filter(Boolean).join(' · '), tone: 'good' as const })) });
  if (work.length) blocks.push({ heading: 'Client work today', groups: work });

  if (d.meetings.length) blocks.push({
    heading: `Tomorrow's meetings (${d.meetings.length})`,
    groups: [{ items: d.meetings.map((m) => ({ text: `${time(new Date(m.starts_at))}  ${flat(m.title)}`, href: contact(m.contact_id), note: [flat(m.name), m.place ? flat(m.place) : null].filter(Boolean).join(' · ') })) }],
  });

  for (const b of blocks) b.groups = b.groups.map(capped);
  const quiet = blocks.length === 0;
  const parts = [d.inquiriesTotal ? plural(d.inquiriesTotal, 'new inquiry', 'new inquiries') : null, d.won.length ? plural(d.won.length, 'deal') + ' won' : null, d.waitingTotal ? `${d.waitingTotal} waiting for you` : null].filter(Boolean);
  const subject = `End of day, ${d.day}: ${parts.length ? parts.join(', ') : quiet ? 'a quiet day' : 'your summary'}`;
  const intro = quiet ? 'Quiet day: nothing new came in and nothing is waiting for you.' : `Here is how today went at ${flat(tenant.name)}.`;
  return { subject, quiet, data: d, html: html(tenant, d, blocks, intro), text: text(tenant, d, blocks, intro) };
}

function html(tenant: ReviewTenant, d: ReviewData, blocks: Block[], intro: string): string {
  const url = config.publicUrl;
  const item = (i: Item) => {
    const mark = i.tone === 'bad' ? '#B03427' : i.tone === 'good' ? '#15803D' : GOLD;
    const name = i.href ? `<a href="${esc(i.href)}" style="color:${NAVY};text-decoration:none;font-weight:600;">${esc(i.text)}</a>` : `<span style="font-weight:600;">${esc(i.text)}</span>`;
    return `<tr><td width="14" valign="top" style="padding:7px 0 7px 0;color:${mark};font-size:14px;line-height:20px;">&#9679;</td>`
      + `<td style="padding:7px 0;font-size:15px;line-height:20px;color:${NAVY};">${name}${i.note ? `<div style="font-size:13px;line-height:18px;color:${SOFT};">${esc(i.note)}</div>` : ''}</td></tr>`;
  };
  const block = (b: Block) => `<tr><td style="padding:22px 32px 4px 32px;">`
    + `<div style="font-size:12px;letter-spacing:1px;text-transform:uppercase;color:${GOLD};font-weight:700;border-bottom:1px solid ${LINE};padding-bottom:8px;">${esc(b.heading)}</div>`
    + b.groups.map((g) => `${g.label ? `<div style="font-size:13px;font-weight:700;color:${NAVY};padding:12px 0 2px 0;">${esc(g.label)}</div>` : ''}`
      + `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${g.items.map(item).join('')}</table>`
      + (g.more ? `<div style="font-size:13px;color:${SOFT};padding:2px 0 0 14px;">and ${g.more} more</div>` : '')).join('')
    + (b.more && b.more > 0 ? `<div style="font-size:13px;color:${SOFT};padding-top:4px;">and ${b.more} more in the CRM</div>` : '')
    + `</td></tr>`;
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light"><title>${esc(`End of day, ${d.day}`)}</title></head>`
    + `<body style="margin:0;padding:0;background:${CREAM};">`
    + `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${CREAM};"><tr><td align="center" style="padding:24px 12px;">`
    + `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:600px;background:#ffffff;border:1px solid ${LINE};border-top:4px solid ${GOLD};font-family:Helvetica,Arial,sans-serif;color:${NAVY};">`
    + `<tr><td style="padding:28px 32px 0 32px;"><div style="font-size:12px;letter-spacing:2px;text-transform:uppercase;color:${GOLD};font-weight:700;">AI Advanced Gen CRM</div>`
    + `<h1 style="margin:8px 0 6px 0;font-size:24px;line-height:30px;color:${NAVY};font-weight:700;">End of day, ${esc(d.longDay)}</h1>`
    + `<p style="margin:0;font-size:15px;line-height:22px;color:${NAVY};">${esc(intro)}</p></td></tr>`
    + blocks.map(block).join('')
    + `<tr><td style="padding:26px 32px 8px 32px;"><a href="${esc(url)}" style="display:inline-block;background:${GOLD};color:${NAVY};font-weight:700;font-size:15px;text-decoration:none;padding:12px 22px;border-radius:6px;">Open the CRM</a></td></tr>`
    + `<tr><td style="padding:16px 32px 28px 32px;font-size:12px;line-height:18px;color:${SOFT};">Sent to the owners of ${esc(tenant.name)} at the end of each day. Times are ${esc(tenant.timezone.replace(/_/g, ' '))} time.</td></tr>`
    + `</table></td></tr></table></body></html>`;
}

function text(tenant: ReviewTenant, d: ReviewData, blocks: Block[], intro: string): string {
  const out = [`End of day, ${d.longDay}`, '', intro];
  for (const b of blocks) {
    out.push('', b.heading.toUpperCase());
    for (const g of b.groups) {
      if (g.label) out.push(`${g.label}:`);
      for (const i of g.items) out.push(`- ${i.text}${i.note ? ` (${i.note})` : ''}${i.href ? `\n  ${i.href}` : ''}`);
      if (g.more) out.push(`  and ${g.more} more`);
    }
    if (b.more && b.more > 0) out.push(`and ${b.more} more in the CRM`);
  }
  out.push('', `Open the CRM: ${config.publicUrl}`, '', `Sent to the owners of ${flat(tenant.name)} at the end of each day.`);
  return out.join('\n');
}
