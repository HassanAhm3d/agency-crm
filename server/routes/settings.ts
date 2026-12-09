import { z } from 'zod';
import { config } from '../config.js';
import type { Db } from '../db.js';
import { audit, moveDeal } from '../domain/records.js';
import { HttpError, api, invalid, limiter, notFound, sessionToken } from '../http.js';
import { inviteTransport, invitesByEmail, sendInvite } from '../invite-mail.js';
import { listMembers } from '../platform/core.js';
import * as team from '../platform/team.js';

const r = api('/settings');
const Role = z.enum(['owner', 'manager', 'rep']);
const Name = (max: number) => z.string().trim().min(1, 'cannot be empty').max(max).regex(/^\P{Cc}*$/u, 'has characters that are not allowed');
const conflict = (m: string) => new HttpError(409, 'conflict', m);
/** The token sits after #, so it never reaches a server log. Shown once; only its hash is kept. */
const linkFor = (l: { token: string; expires_at: Date }) => ({ link: `${config.publicUrl}/link#${l.token}`, expires_at: l.expires_at });

// ── Team ────────────────────────────────────────────────────────────────────
r.get('/team', 'manager', async (c) => {
  const work = (await c.db.query(
    `SELECT who, sum(contacts)::int AS contacts, sum(deals)::int AS deals, sum(tasks)::int AS tasks, sum(jobs)::int AS jobs FROM (
       SELECT assigned_to AS who, 1 AS contacts, 0 AS deals, 0 AS tasks, 0 AS jobs FROM contacts WHERE archived_at IS NULL
       UNION ALL SELECT assigned_to, 0, 1, 0, 0 FROM deals WHERE closed_at IS NULL AND archived_at IS NULL
       UNION ALL SELECT assigned_to, 0, 0, 1, 0 FROM tasks WHERE done_at IS NULL
       UNION ALL SELECT owner_id, 0, 0, 0, 1 FROM work_items WHERE done_at IS NULL) x WHERE who IS NOT NULL GROUP BY who`)).rows;
  const byId = new Map(work.map(({ who, ...n }) => [who, n]));
  return {
    members: (await listMembers(c.tenant.id)).map((m) => ({ ...m, open_work: byId.get(m.id) ?? { contacts: 0, deals: 0, tasks: 0, jobs: 0 } })),
    invites: await team.pendingInvites(c.tenant.id),
    invites_by_email: invitesByEmail(),
  };
});
/** Each one may send an email to an address we do not know: keep that small. */
const invitesSent = limiter(30, 3600_000);
r.post('/team/invites', 'manager', async (c) => {
  const b = c.body(z.object({ email: z.string().trim().toLowerCase().max(200).pipe(z.email('is not a valid address')), role: Role }));
  const mail = inviteTransport();
  if (!mail) return linkFor(await team.invite(c.tenant.id, c.user.id, b.email, b.role)); // no email settings (dev, tests): hand the link back
  invitesSent.hit(c.tenant.id);
  // With email set up, the link goes ONLY to the invited address: the inviter must not be able to open it themselves.
  const l = await team.invite(c.tenant.id, c.user.id, b.email, b.role);
  try {
    await sendInvite(mail, { to: b.email, link: linkFor(l).link, expiresAt: l.expires_at, inviter: c.user.name, account: c.tenant.name, role: b.role, timezone: c.tenant.timezone });
  } catch (e) {
    console.error(`[invite] email not sent for ${c.tenant.id}: ${(e as { code?: string }).code ?? (e as Error).name}`);
    await team.inviteNotSent(c.tenant.id, c.user.id, l.id);
    throw new HttpError(502, 'not_sent', 'The invite email could not be sent, so the invite was cancelled. Please try again in a minute.');
  }
  return { sent: true, email: b.email, expires_at: l.expires_at };
});
r.post('/team/invites/:linkId/cancel', 'manager', async (c) => { await team.cancelInvite(c.tenant.id, c.user.id, c.params.linkId!); });
r.post('/team/:memberId/role', 'owner', async (c) => { await team.setRole(c.tenant.id, c.user.id, c.params.memberId!, c.body(z.object({ role: Role })).role); });
r.post('/team/:memberId/enable', 'owner', async (c) => { await team.switchOn(c.tenant.id, c.user.id, c.params.memberId!); });
r.post('/team/:memberId/reset-link', 'owner', async (c) => linkFor(await team.ownerResetLink(c.tenant.id, c.user.id, c.params.memberId!)));

/** `hand_to` is required: a colleague's id, or null to leave the work unassigned. */
r.post('/team/:memberId/disable', 'owner', async (c) => {
  const { hand_to } = c.body(z.object({ hand_to: z.uuid().nullable() }));
  const id = c.params.memberId!;
  // One at a time, so work is never handed to someone being switched off in the same moment.
  await c.db.query(`SELECT pg_advisory_xact_lock(hashtextextended('handover:' || app_tenant()::text, 0))`);
  // Access ends first and is saved on its own: if moving the work fails, they are still out and the owner can repeat this.
  const { from, to } = await team.switchOff(c.tenant.id, c.user.id, id, hand_to);
  const contacts = await c.db.query(`UPDATE contacts SET assigned_to = $2, updated_at = now() WHERE assigned_to = $1 AND archived_at IS NULL RETURNING id`, [id, hand_to]);
  const deals = await c.db.query(`UPDATE deals SET assigned_to = $2, updated_at = now() WHERE assigned_to = $1 AND closed_at IS NULL AND archived_at IS NULL`, [id, hand_to]);
  const tasks = await c.db.query(`UPDATE tasks SET assigned_to = $2 WHERE assigned_to = $1 AND done_at IS NULL`, [id, hand_to]);
  const jobs = await c.db.query(`UPDATE work_items SET owner_id = $2, updated_at = now() WHERE owner_id = $1 AND done_at IS NULL`, [id, hand_to]);
  await c.db.query(`INSERT INTO activities (contact_id, kind, body, user_id) SELECT x, 'assigned', $2::text, $3::uuid FROM unnest($1::uuid[]) x`,
    [contacts.rows.map((x) => x.id), to ? `Handed from ${from} to ${to}` : `Unassigned from ${from}`, c.user.id]);
  const moved = { contacts: contacts.rowCount, deals: deals.rowCount, tasks: tasks.rowCount, jobs: jobs.rowCount };
  if (moved.contacts + moved.deals + moved.tasks + moved.jobs) await audit(c.db, c.user.id, 'work_handed_over', id, { to: hand_to, ...moved });
  return { moved };
});

// ── Dealership ──────────────────────────────────────────────────────────────
r.patch('/dealership', 'owner', async (c) => {
  await team.updateDealership(c.tenant.id, c.user.id, c.body(z.object({
    name: Name(100).optional(), city: z.string().max(100).nullable().optional(), timezone: z.string().max(60).optional(), mailing_address: z.string().trim().max(300).nullable().optional(),
  })));
});

// ── Pipeline stages. Never deleted: stage history points at them. ───────────
type Stage = { id: string; name: string; position: number; kind: 'open' | 'won' | 'lost' };
const KIND = { open: 'in progress', won: 'won', lost: 'lost' };
/** Queues stage changes for this dealership and returns the live stages in order. */
async function lockStages(db: Db) {
  await db.query(`SELECT pg_advisory_xact_lock(hashtextextended('stages:' || app_tenant()::text, 0))`);
  return (await db.query<Stage>(`SELECT id, name, position, kind FROM stages WHERE archived_at IS NULL ORDER BY position, id`)).rows;
}
const setOrder = (db: Db, ids: string[]) => db.query(`UPDATE stages s SET position = o.n - 1 FROM unnest($1::uuid[]) WITH ORDINALITY o(id, n) WHERE s.id = o.id AND s.position <> o.n - 1`, [ids]);
function assertNewName(live: Stage[], name: string, except?: string) {
  if (live.some((s) => s.id !== except && s.name.toLowerCase() === name.toLowerCase())) throw conflict('You already have a stage with that name.');
}

r.get('/stages', 'owner', async (c) => ({
  stages: (await c.db.query(
    `SELECT s.id, s.name, s.position, s.kind, (SELECT count(*)::int FROM deals d WHERE d.stage_id = s.id) AS deals
     FROM stages s WHERE s.archived_at IS NULL ORDER BY s.position, s.id`)).rows,
}));
r.post('/stages', 'owner', async (c) => {
  const b = c.body(z.object({ name: Name(40), kind: z.enum(['open', 'won', 'lost']) }));
  const live = await lockStages(c.db);
  if (live.length >= 20) throw conflict('20 stages is the most a pipeline can have.');
  assertNewName(live, b.name);
  const row = (await c.db.one<Stage>(`INSERT INTO stages (name, kind, position) VALUES ($1, $2, $3) RETURNING id, name, position, kind`, [b.name, b.kind, live.length]))!;
  // Next to the others of its kind, so a new step lands before Sold and Lost.
  const ids = live.map((s) => s.id);
  ids.splice(live.findLastIndex((s) => s.kind === b.kind) + 1, 0, row.id);
  await setOrder(c.db, ids);
  await audit(c.db, c.user.id, 'stage_added', row.id);
  return { stage: { ...row, position: ids.indexOf(row.id) } };
});
r.post('/stages/order', 'owner', async (c) => {
  const { ids } = c.body(z.object({ ids: z.array(z.uuid()).max(50) }));
  const live = await lockStages(c.db);
  if (ids.length !== live.length || new Set(ids).size !== ids.length || !live.every((s) => ids.includes(s.id))) throw conflict('The stages changed while you were moving them. Reload and try again.');
  await setOrder(c.db, ids);
  await audit(c.db, c.user.id, 'stages_reordered');
});
r.patch('/stages/:stageId', 'owner', async (c) => {
  const { name } = c.body(z.object({ name: Name(40) }));
  const live = await lockStages(c.db), s = live.find((x) => x.id === c.params.stageId);
  if (!s) throw notFound();
  if (s.name === name) return;
  assertNewName(live, name, s.id);
  await c.db.query(`UPDATE stages SET name = $2 WHERE id = $1`, [s.id, name]);
  await audit(c.db, c.user.id, 'stage_renamed', s.id);
});
/** Deals go to a stage of the same kind: anything else would mark a whole column sold, lost or reopened. */
r.post('/stages/:stageId/archive', 'owner', async (c) => {
  const { move_to } = c.body(z.object({ move_to: z.uuid().nullable().optional() }));
  const live = await lockStages(c.db), s = live.find((x) => x.id === c.params.stageId);
  if (!s) throw notFound();
  if (!live.some((x) => x.kind === s.kind && x.id !== s.id)) throw conflict(`You need at least one "${KIND[s.kind]}" stage. Add another first.`);
  // Waits for anyone moving a deal in here right now, so the list below is complete.
  await c.db.query(`SELECT 1 FROM stages WHERE id = $1 FOR UPDATE`, [s.id]);
  const deals = (await c.db.query(`SELECT id FROM deals WHERE stage_id = $1 ORDER BY position DESC`, [s.id])).rows;
  if (deals.length) {
    if (!move_to) throw conflict(`This stage has ${deals.length} deal${deals.length === 1 ? '' : 's'}. Choose a stage to move them to.`);
    const to = live.find((x) => x.id === move_to && x.id !== s.id);
    if (!to || to.kind !== s.kind) throw invalid(`Choose another "${KIND[s.kind]}" stage for these deals.`);
    if (s.kind === 'open') for (const d of deals) await moveDeal(c.db, d.id, to.id, c.user.id); // last first, so they keep their order
    else await relabelClosed(c.db, s, to, c.user.id);
  }
  await c.db.query(`UPDATE stages SET archived_at = now() WHERE id = $1`, [s.id]);
  await setOrder(c.db, live.filter((x) => x.id !== s.id).map((x) => x.id));
  await audit(c.db, c.user.id, 'stage_archived', s.id, { moved: deals.length, to: deals.length ? move_to : null });
  return { moved: deals.length };
});
/**
 * Sold to another sold stage (or lost to lost). moveDeal would count each as sold
 * again today and record two more years of purchase consent, neither of which is true.
 */
async function relabelClosed(db: Db, from: Stage, to: Stage, userId: string) {
  await db.query(`INSERT INTO deal_events (deal_id, from_stage_id, to_stage_id, user_id) SELECT id, $1::uuid, $2::uuid, $3::uuid FROM deals WHERE stage_id = $1`, [from.id, to.id, userId]);
  await db.query(
    `INSERT INTO activities (contact_id, kind, body, user_id) SELECT contact_id, 'stage', title || $2::text, $3::uuid FROM deals WHERE stage_id = $1`, [from.id, `: ${from.name} → ${to.name}`, userId]);
  await db.query(
    `UPDATE deals SET stage_id = $2, updated_at = now(), position = position
       + (SELECT coalesce(min(position), 0) FROM deals WHERE stage_id = $2) - (SELECT max(position) FROM deals WHERE stage_id = $1) - 1 WHERE stage_id = $1`, [from.id, to.id]);
}

// ── Website lead keys ───────────────────────────────────────────────────────
r.get('/keys', 'owner', async (c) => ({ keys: await team.listKeys(c.tenant.id), endpoint: `${config.publicUrl}/api/intake/lead` }));
r.post('/keys', 'owner', async (c) => team.createKey(c.tenant.id, c.user.id, c.body(z.object({ name: Name(60) })).name));
r.post('/keys/:keyId/revoke', 'owner', async (c) => { await team.revokeKey(c.tenant.id, c.user.id, c.params.keyId!); });

// ── Activity log ────────────────────────────────────────────────────────────
const PAGE = 50;
r.get('/activity', 'owner', async (c) => {
  const { before } = c.query(z.object({ before: z.uuid().optional() }));
  const { rows } = await c.db.query(
    `SELECT id, actor, action, target, detail, created_at FROM audit_log
     WHERE $1::uuid IS NULL OR (created_at, id) < (SELECT created_at, id FROM audit_log WHERE id = $1) ORDER BY created_at DESC, id DESC LIMIT ${PAGE + 1}`, [before ?? null]);
  const entries = rows.slice(0, PAGE);
  const ids = [...new Set(entries.flatMap((e) => [e.actor, e.target, e.detail?.to]).filter((x): x is string => typeof x === 'string'))];
  const own = (await c.db.query(
    `SELECT id, name FROM stages WHERE id::text = ANY ($1) UNION ALL SELECT id, name FROM contacts WHERE id::text = ANY ($1)
     UNION ALL SELECT id, title FROM deals WHERE id::text = ANY ($1) UNION ALL SELECT id, title FROM tasks WHERE id::text = ANY ($1)`, [ids])).rows;
  return { entries, names: { ...Object.fromEntries(own.map((x) => [x.id, x.name])), ...(await team.namesFor(c.tenant.id, ids)) }, more: rows.length > PAGE };
});

// ── My account (everyone) ───────────────────────────────────────────────────
const tries = limiter(8, 15 * 60_000);
r.post('/account/password', 'rep', async (c) => {
  const b = c.body(z.object({ current: z.string().min(1).max(200), password: z.string().min(1).max(200) }));
  tries.hit(c.user.id);
  await team.changePassword(c.tenant.id, c.user.id, { current: b.current, next: b.password, keepSession: sessionToken(c.req)! });
  tries.clear(c.user.id);
});
r.post('/account/sign-out-everywhere', 'rep', async (c) => { await team.signOutEverywhere(c.tenant.id, c.user.id); });
export default r.router;
