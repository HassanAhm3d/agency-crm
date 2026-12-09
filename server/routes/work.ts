import { z } from 'zod';
import { addService } from '../domain/clients.js';
import { assertCanEdit, audit, contactForEdit, logActivity } from '../domain/records.js';
import { api, notFound, type Ctx } from '../http.js';
import { assertCanAssign } from './sales-shared.js';

const r = api('/work');
const COLS = `id, contact_id, title, service, status, summary, next_step, url, owner_id, done_at, created_at, updated_at`;
const SAY = { planned: 'planned', doing: 'started', waiting: 'waiting', done: 'done' } as const;
const text = (max: number) => z.string().trim().max(max).nullable().transform((v) => v || null);
const Fields = {
  title: z.string().trim().min(1).max(160),
  service: text(60), summary: text(2000), next_step: text(500),
  url: text(500).refine((v) => v === null || (/^https?:\/\/\S+$/i.test(v) && URL.canParse(v)), 'The link has to start with https://'),
  status: z.enum(['planned', 'doing', 'waiting', 'done']), owner_id: z.uuid().nullable(),
};
const Change = z.object(Fields).partial();

/** One client's work: under way first, then planned, then finished. */
r.get('/contacts/:contactId', 'rep', async (c) => {
  if (!(await c.db.one(`SELECT 1 AS x FROM contacts WHERE id = $1`, [c.params.contactId]))) throw notFound();
  return { work: (await c.db.query(`SELECT ${COLS} FROM work_items WHERE contact_id = $1 ORDER BY array_position(ARRAY['doing','waiting','planned','done'], status), coalesce(done_at, created_at) DESC, id LIMIT 500`, [c.params.contactId])).rows };
});
r.post('/contacts/:contactId', 'rep', async (c) => {
  const b = c.body(Change.required({ title: true }));
  const contact = await contactForEdit(c, c.params.contactId!);
  const status = b.status ?? 'planned', owner = b.owner_id === undefined ? c.user.id : b.owner_id;
  await assertCanAssign(c, null, owner);
  const work = await c.db.one(
    `INSERT INTO work_items (contact_id, title, service, status, summary, next_step, url, owner_id, created_by, done_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9, CASE WHEN $4 = 'done' THEN now() END) RETURNING ${COLS}`,
    [contact.id, b.title, b.service ?? null, status, b.summary ?? null, b.next_step ?? null, b.url ?? null, owner, c.user.id]);
  await logActivity(c.db, contact.id, 'work', `Work ${SAY[status]}: ${b.title}`, c.user.id);
  await addService(c.db, contact.id, b.service);
  return { work };
});
/** Loads and locks a job. Whoever it belongs to may change it, and so may anyone who may change the client. */
async function forEdit(c: Ctx) {
  const w = await c.db.one(`SELECT w.*, k.assigned_to FROM work_items w JOIN contacts k ON k.id = w.contact_id WHERE w.id = $1 FOR UPDATE OF w`, [c.params.workId]);
  if (!w) throw notFound();
  if (w.owner_id !== c.user.id) assertCanEdit(c, w.assigned_to);
  return w;
}
r.patch('/:workId', 'rep', async (c) => {
  const b = c.body(Change), w = await forEdit(c);
  if (b.owner_id !== undefined) await assertCanAssign(c, w.owner_id, b.owner_id);
  const n = { ...w, ...Object.fromEntries(Object.entries(b).filter(([, v]) => v !== undefined)) };
  const work = await c.db.one(
    `UPDATE work_items SET title = $2, service = $3, status = $4, summary = $5, next_step = $6, url = $7, owner_id = $8, updated_at = now(),
       done_at = CASE WHEN $4 = 'done' THEN coalesce(done_at, now()) END WHERE id = $1 RETURNING ${COLS}`,
    [w.id, n.title, n.service, n.status, n.summary, n.next_step, n.url, n.owner_id]);
  if (n.service !== w.service) await addService(c.db, w.contact_id, n.service);
  if (n.status !== w.status) await logActivity(c.db, w.contact_id, 'work', `Work ${SAY[n.status as keyof typeof SAY]}: ${n.title}`, c.user.id);
  return { work };
});
r.delete('/:workId', 'rep', async (c) => {
  const w = await forEdit(c);
  await c.db.query(`DELETE FROM work_items WHERE id = $1`, [w.id]);
  await logActivity(c.db, w.contact_id, 'work', `Work removed: ${w.title}`, c.user.id);
  await audit(c.db, c.user.id, 'work_deleted', w.id, { contact_id: w.contact_id });
});
export default r.router;
