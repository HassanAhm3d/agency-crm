import { z } from 'zod';
import { logActivity, assertCanEdit, audit } from '../domain/records.js';
import { api, atLeast, forbidden, invalid, notFound, type Ctx } from '../http.js';
import { listMembers } from '../platform/core.js';

const r = api('/tasks');

/** Rows returned per group; the counts are always complete. */
const PER_GROUP = 200;
const DONE_DAYS = 7;

const text = (max: number) => z.string().trim().max(max).refine((s) => !s.includes('\0'), 'has a character that is not allowed');
const due = z.iso.datetime({ offset: true }).refine((s) => { const y = new Date(s).getUTCFullYear(); return y >= 2000 && y < 2100; }, 'is not a sensible date');
const fields = {
  title: text(200).min(1, 'needs a few words'),
  notes: text(4000).nullable(),
  due_at: due.nullable(),
  assigned_to: z.uuid().nullable(),
  contact_id: z.uuid().nullable(),
  deal_id: z.uuid().nullable(),
};
const Create = z.object({ ...fields, notes: fields.notes.optional(), due_at: fields.due_at.optional(), assigned_to: fields.assigned_to.optional(), contact_id: fields.contact_id.optional(), deal_id: fields.deal_id.optional() });
const Change = z.object({ ...fields, done: z.boolean() }).partial();

const ROW = `SELECT t.id, t.title, t.notes, t.due_at, t.assigned_to, t.done_at, t.done_by, t.created_by, t.created_at, t.contact_id, t.deal_id,
    c.name AS contact_name, c.phone AS contact_phone, d.title AS deal_title
  FROM tasks t LEFT JOIN contacts c ON c.id = t.contact_id LEFT JOIN deals d ON d.id = t.deal_id`;

/** `who`: me (default), unassigned, created (I added it for someone else), all, or a person's id. Reps see the first three. */
r.get('/', 'rep', async (c) => {
  const { who } = c.query(z.object({ who: z.union([z.enum(['me', 'unassigned', 'created', 'all']), z.uuid()]).default('me') }));
  const own = who === 'me' || who === 'unassigned' || who === 'created' || who === c.user.id;
  if (!own && !atLeast(c.user.role, 'manager')) throw forbidden();
  const where = who === 'all' ? '$1::uuid IS NOT NULL' : who === 'unassigned' ? '$1::uuid IS NOT NULL AND t.assigned_to IS NULL'
    : who === 'created' ? 't.created_by = $1 AND t.assigned_to IS DISTINCT FROM $1' : 't.assigned_to = $1';
  // Days are calendar days at the dealership, so a 23- or 25-hour day still counts as one.
  const { rows } = await c.db.query(
    `WITH day AS (SELECT (now() AT TIME ZONE $2)::date AS today), grouped AS (
       SELECT x.*, CASE
         WHEN x.done_at IS NOT NULL THEN 'done'
         WHEN x.due_at IS NULL THEN 'none'
         WHEN x.due_at < now() THEN 'overdue'
         WHEN (x.due_at AT TIME ZONE $2)::date = day.today THEN 'today'
         WHEN (x.due_at AT TIME ZONE $2)::date <= day.today + 7 THEN 'week'
         ELSE 'later' END AS bucket
       FROM (${ROW} WHERE ${where}) x, day
       WHERE x.done_at IS NULL OR (x.done_at AT TIME ZONE $2)::date > day.today - ${DONE_DAYS}),
     numbered AS (SELECT *, count(*) OVER (PARTITION BY bucket)::int AS in_bucket,
       row_number() OVER (PARTITION BY bucket ORDER BY done_at DESC NULLS LAST, due_at, created_at, id) AS n FROM grouped)
     SELECT * FROM numbered WHERE n <= ${PER_GROUP} ORDER BY n`,
    [who === 'all' || who === 'unassigned' || who === 'created' || who === 'me' ? c.user.id : who, c.tenant.timezone]);
  const counts: Record<string, number> = { overdue: 0, today: 0, week: 0, later: 0, none: 0, done: 0 };
  for (const x of rows) { counts[x.bucket] = x.in_bucket; delete x.in_bucket; delete x.n; }
  return { tasks: rows, counts };
});

const one = async (c: Ctx, id: string) => (await c.db.one(`${ROW} WHERE t.id = $1`, [id]))!;

/** Reps take unassigned tasks and let go of their own; only managers give work to others. */
async function assertMayAssign(c: Ctx, to: string | null, from: string | null) {
  if (!atLeast(c.user.role, 'manager') && !((to === c.user.id || to === null) && (from === null || from === c.user.id))) throw forbidden('Only a manager can give a task to someone else.');
  if (to && !(await listMembers(c.tenant.id)).some((m) => m.id === to && m.active)) throw invalid('That person is not on the team.');
}

/** Checks the client and deal exist here, belong together, and are the caller's to write on. */
async function linked(c: Ctx, contactId: string | null, dealId: string | null) {
  const deal = dealId ? await c.db.one(`SELECT contact_id, assigned_to FROM deals WHERE id = $1`, [dealId]) : null;
  if (dealId && !deal) throw notFound();
  const id: string | null = contactId ?? deal?.contact_id ?? null;
  if (!id) return { contact_id: null, deal_id: null };
  const contact = await c.db.one(`SELECT assigned_to FROM contacts WHERE id = $1`, [id]);
  if (!contact) throw notFound();
  if (deal && deal.contact_id !== id) throw invalid('That deal belongs to a different client.');
  if (!deal || deal.assigned_to !== c.user.id) assertCanEdit(c, contact.assigned_to);
  return { contact_id: id, deal_id: dealId };
}

r.post('/', 'rep', async (c) => {
  const b = c.body(Create);
  const to = b.assigned_to === undefined ? c.user.id : b.assigned_to;
  await assertMayAssign(c, to, null);
  const link = await linked(c, b.contact_id ?? null, b.deal_id ?? null);
  const row = await c.db.one(
    `INSERT INTO tasks (title, notes, due_at, assigned_to, contact_id, deal_id, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
    [b.title, b.notes || null, b.due_at ?? null, to, link.contact_id, link.deal_id, c.user.id]);
  if (link.contact_id) await logActivity(c.db, link.contact_id, 'task', `Task added: ${b.title}`, c.user.id);
  return { task: await one(c, row!.id) };
});

/** Loads and locks a task the caller may change. */
async function forEdit(c: Ctx) {
  const t = await c.db.one(`SELECT * FROM tasks WHERE id = $1 FOR UPDATE`, [c.params.taskId]);
  if (!t) throw notFound();
  if (t.created_by !== c.user.id) assertCanEdit(c, t.assigned_to);
  return t;
}

r.patch('/:taskId', 'rep', async (c) => {
  const b = c.body(Change);
  const t = await forEdit(c);
  if (b.assigned_to !== undefined && b.assigned_to !== t.assigned_to) await assertMayAssign(c, b.assigned_to, t.assigned_to);
  let link = { contact_id: t.contact_id, deal_id: t.deal_id };
  const contact = b.contact_id === undefined ? t.contact_id : b.contact_id;
  // Removing the client, or switching without naming a deal, lets go of the old client's deal.
  const deal = b.deal_id !== undefined ? b.deal_id : contact === t.contact_id ? t.deal_id : null;
  if (contact !== t.contact_id || deal !== t.deal_id) link = await linked(c, contact, deal);
  const finishing = b.done === true && !t.done_at, reopening = b.done === false && !!t.done_at;
  const title = b.title ?? t.title;
  await c.db.query(
    `UPDATE tasks SET title = $2, notes = $3, due_at = $4, assigned_to = $5, contact_id = $6, deal_id = $7,
       done_at = CASE WHEN $8 THEN now() WHEN $9 THEN NULL ELSE done_at END, done_by = CASE WHEN $8 THEN $10::uuid WHEN $9 THEN NULL ELSE done_by END WHERE id = $1`,
    [t.id, title, b.notes === undefined ? t.notes : b.notes || null, b.due_at === undefined ? t.due_at : b.due_at,
      b.assigned_to === undefined ? t.assigned_to : b.assigned_to, link.contact_id, link.deal_id, finishing, reopening, c.user.id]);
  // A finished task is not a reply to the client: recordTouch is deliberately not called.
  if (link.contact_id && finishing) await logActivity(c.db, link.contact_id, 'task', `Task done: ${title}`, c.user.id);
  if (link.contact_id && reopening) await logActivity(c.db, link.contact_id, 'task', `Task reopened: ${title}`, c.user.id);
  return { task: await one(c, t.id) };
});

r.delete('/:taskId', 'rep', async (c) => {
  const t = await forEdit(c);
  await c.db.query(`DELETE FROM tasks WHERE id = $1`, [t.id]);
  if (t.contact_id && !t.done_at) await logActivity(c.db, t.contact_id, 'task', `Task deleted: ${t.title}`, c.user.id);
  await audit(c.db, c.user.id, 'task_deleted', t.id, t.contact_id ? { contact_id: t.contact_id } : undefined);
});
export default r.router;
