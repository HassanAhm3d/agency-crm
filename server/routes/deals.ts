import { z } from 'zod';
import type { Db } from '../db.js';
import { openDeal } from '../domain/leads.js';
import { assertCanEdit, audit, contactForEdit, logActivity, moveDeal } from '../domain/records.js';
import { api, invalid, notFound, type Ctx } from '../http.js';
import { assertCanAssign, cents, likeText, nameOf, phoneDigits, required, text } from './sales-shared.js';

const r = api('/deals');
const PER_COLUMN = 200;

/** The board: cards in order per column, with totals that cover every match, not only the cards sent. */
r.get('/', 'rep', async (c) => {
  const q = c.query(z.object({ owner: z.union([z.uuid(), z.literal('none')]).optional(), search: text(100).optional() }));
  const digits = q.search ? phoneDigits(q.search) : null;
  const from = `FROM deals d JOIN stages s ON s.id = d.stage_id AND s.archived_at IS NULL JOIN contacts c ON c.id = d.contact_id
    WHERE d.archived_at IS NULL
      AND ($1::text IS NULL OR (CASE WHEN $1 = 'none' THEN d.assigned_to IS NULL ELSE d.assigned_to::text = $1 END))
      AND ($2::text IS NULL OR c.name ILIKE $2 OR c.company ILIKE $2 OR d.title ILIKE $2 OR c.email ILIKE $2 OR c.phone LIKE '%' || $3 || '%')`;
  const params = [q.owner ?? null, q.search ? likeText(q.search) : null, digits];
  const recent = `(s.kind = 'open' OR d.closed_at >= now() - interval '30 days')`;
  const deals = await c.db.query(
    `SELECT * FROM (
       SELECT d.id, d.contact_id, d.stage_id, d.title, d.value_cents, d.assigned_to, d.lost_reason, d.last_touch_at, d.closed_at, c.name, c.company, c.phone, c.source,
         CASE WHEN s.kind = 'open' THEN (SELECT min(received_at) FROM lead_submissions l WHERE l.contact_id = c.id AND l.responded_at IS NULL) END AS waiting_since,
         row_number() OVER (PARTITION BY d.stage_id ORDER BY d.position, d.id)::int AS place
       ${from} AND ${recent}) x WHERE place <= ${PER_COLUMN} ORDER BY place`, params);
  const totals = await c.db.query(
    `SELECT d.stage_id, count(*) FILTER (WHERE ${recent})::int AS count, coalesce(sum(d.value_cents) FILTER (WHERE ${recent}), 0)::bigint AS value_cents,
       count(*) FILTER (WHERE NOT ${recent})::int AS older ${from} GROUP BY d.stage_id`, params);
  const stages = await c.db.query(`SELECT id, name, position, kind FROM stages WHERE archived_at IS NULL ORDER BY position, id`);
  return { stages: stages.rows, deals: deals.rows, totals: totals.rows };
});

r.post('/', 'rep', async (c) => {
  const b = c.body(z.object({ contact_id: z.uuid(), title: required(200), value_cents: cents.default(0), stage_id: z.uuid().optional(), assigned_to: z.uuid().nullable().optional() }));
  const contact = await contactForEdit(c, b.contact_id);
  if (contact.archived_at) throw invalid('This client is archived. Restore them first.');
  const owner = b.assigned_to === undefined ? contact.assigned_to ?? (c.user.role === 'rep' ? c.user.id : null) : b.assigned_to;
  await assertCanAssign(c, contact.assigned_to, owner);
  if (b.stage_id && !(await c.db.one(`SELECT 1 AS x FROM stages WHERE id = $1 AND kind = 'open' AND archived_at IS NULL`, [b.stage_id]))) throw invalid('Pick an open stage for a new deal.');
  const id = await openDeal(c.db, { contactId: contact.id, title: b.title, valueCents: b.value_cents, stageId: b.stage_id, assignedTo: owner }, c.user.id);
  if (!contact.assigned_to && owner) await c.db.query(`UPDATE contacts SET assigned_to = $2, updated_at = now() WHERE id = $1`, [contact.id, owner]);
  await logActivity(c.db, contact.id, 'stage', `New deal: ${b.title}`, c.user.id);
  return { deal: await c.db.one(`SELECT * FROM deals WHERE id = $1`, [id]) };
});

/**
 * Loads and locks a deal the caller may change. Lock order is always contact,
 * column, deal: logging a call takes the contact then its deals, so any other
 * order could deadlock with it.
 */
async function dealForEdit(c: Ctx, id: string, stageId?: string) {
  const at = await c.db.one(`SELECT contact_id FROM deals WHERE id = $1`, [id]);
  if (!at) throw notFound();
  await c.db.query(`SELECT 1 FROM contacts WHERE id = $1 FOR KEY SHARE`, [at.contact_id]);
  if (stageId && !(await c.db.one(`SELECT 1 AS x FROM stages WHERE id = $1 AND archived_at IS NULL FOR NO KEY UPDATE`, [stageId]))) throw invalid('That stage no longer exists. Refresh the board.');
  const d = await c.db.one(`SELECT * FROM deals WHERE id = $1 FOR UPDATE`, [id]);
  if (!d) throw notFound();
  assertCanEdit(c, d.assigned_to);
  return d;
}

r.patch('/:dealId', 'rep', async (c) => {
  const b = c.body(z.object({ title: required(200).optional(), value_cents: cents.optional(), assigned_to: z.uuid().nullable().optional(), archived: z.boolean().optional() }));
  const d = await dealForEdit(c, c.params.dealId!);
  if (b.assigned_to !== undefined && b.assigned_to !== d.assigned_to) {
    await assertCanAssign(c, d.assigned_to, b.assigned_to);
    await logActivity(c.db, d.contact_id, 'assigned', `${d.title}: given to ${await nameOf(c, b.assigned_to)}`, c.user.id);
    // Taking a deal from a client nobody looks after means taking the client.
    if (b.assigned_to) await c.db.query(`UPDATE contacts SET assigned_to = $2, updated_at = now() WHERE id = $1 AND assigned_to IS NULL`, [d.contact_id, b.assigned_to]);
  }
  if (b.archived === false && d.archived_at && (await c.db.one(`SELECT archived_at FROM contacts WHERE id = $1`, [d.contact_id]))?.archived_at) throw invalid('This client is archived. Restore them first.');
  if (b.archived !== undefined && b.archived !== !!d.archived_at) {
    await logActivity(c.db, d.contact_id, 'stage', `${d.title}: ${b.archived ? 'removed from the board' : 'put back on the board'}`, c.user.id);
    await audit(c.db, c.user.id, b.archived ? 'deal_removed' : 'deal_restored', d.id);
  }
  const deal = await c.db.one(
    `UPDATE deals SET title = $2, value_cents = $3, assigned_to = $4, archived_at = CASE WHEN $5 THEN coalesce(archived_at, now()) END, updated_at = now() WHERE id = $1 RETURNING *`,
    [d.id, b.title ?? d.title, b.value_cents ?? d.value_cents, b.assigned_to === undefined ? d.assigned_to : b.assigned_to, b.archived ?? !!d.archived_at]);
  return { deal };
});

r.post('/:dealId/move', 'rep', async (c) => {
  const b = c.body(z.object({ stage_id: z.uuid(), after_id: z.uuid().nullish(), before_id: z.uuid().nullish(), lost_reason: text(200).nullish() }));
  const d = await dealForEdit(c, c.params.dealId!, b.stage_id);
  if (d.archived_at) throw invalid('This deal was removed from the board.');
  const to = (await c.db.one(`SELECT kind FROM stages WHERE id = $1`, [b.stage_id]))!;
  if (to.kind === 'lost' && d.stage_id !== b.stage_id && !b.lost_reason) throw invalid('Say why the deal was lost.');
  const position = await placeFor(c.db, d.id, b.stage_id, b.after_id, b.before_id);
  await moveDeal(c.db, d.id, b.stage_id, c.user.id, { position, lostReason: b.lost_reason || null });
  return { deal: await c.db.one(`SELECT * FROM deals WHERE id = $1`, [d.id]) };
});

/**
 * Where a card goes, worked out from the neighbours as they are now. The caller
 * holds the column's lock. A neighbour that has since left the column is
 * ignored; with none left the card goes to the top.
 */
async function placeFor(db: Db, dealId: string, stageId: string, afterId?: string | null, beforeId?: string | null, retried = false): Promise<number> {
  const mine = `stage_id = $1 AND archived_at IS NULL AND id <> $2`;
  const at = (id?: string | null) => (id ? db.one(`SELECT id, position FROM deals WHERE ${mine} AND id = $3`, [stageId, dealId, id]) : null);
  let lo = await at(afterId), hi = lo ? null : await at(beforeId);
  if (lo) hi = await db.one(`SELECT id, position FROM deals WHERE ${mine} AND (position, id) > ($3, $4) ORDER BY position, id LIMIT 1`, [stageId, dealId, lo.position, lo.id]);
  else if (hi) lo = await db.one(`SELECT id, position FROM deals WHERE ${mine} AND (position, id) < ($3, $4) ORDER BY position DESC, id DESC LIMIT 1`, [stageId, dealId, hi.position, hi.id]);
  else hi = await db.one(`SELECT id, position FROM deals WHERE ${mine} ORDER BY position, id LIMIT 1`, [stageId, dealId]);
  const p = lo && hi ? (lo.position + hi.position) / 2 : lo ? lo.position + 1 : hi ? hi.position - 1 : 0;
  if ((!lo || p > lo.position) && (!hi || p < hi.position)) return p;
  if (retried) throw new Error('could not make room in the column');
  // No room left between two neighbours (or they tied): spread the column out.
  await db.query(`UPDATE deals d SET position = n.place FROM (SELECT id, row_number() OVER (ORDER BY position, id) AS place FROM deals WHERE stage_id = $1) n WHERE d.id = n.id`, [stageId]);
  return placeFor(db, dealId, stageId, afterId, beforeId, true);
}
export default r.router;
