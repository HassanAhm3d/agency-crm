import type { Db } from '../db.js';
import { atLeast, forbidden, notFound, type Ctx } from '../http.js';

export type ActivityKind = 'created' | 'inquiry' | 'note' | 'call' | 'text' | 'email' | 'visit' | 'stage' | 'task' | 'assigned' | 'consent' | 'merged' | 'edited' | 'agent' | 'work' | 'meeting' | 'contract' | 'client_agent' | 'link';
export const logActivity = (db: Db, contactId: string, kind: ActivityKind, body: string, userId: string | null) =>
  db.query(`INSERT INTO activities (contact_id, kind, body, user_id) VALUES ($1, $2, $3, $4)`, [contactId, kind, body.slice(0, 4000), userId]);

/** Security-relevant actions. `detail` must never hold customer names, numbers or message text. */
export const audit = (db: Db, actor: string, action: string, target?: string | null, detail?: object) =>
  db.query(`INSERT INTO audit_log (actor, action, target, detail) VALUES ($1, $2, $3, $4)`, [actor, action, target ?? null, detail ? JSON.stringify(detail) : null]);

/** Someone really reached out (call, text, email, visit): freshens the deal and stops the reply clock. */
export async function recordTouch(db: Db, contactId: string, userId: string | null) {
  await db.query(`UPDATE contacts SET last_activity_at = now() WHERE id = $1`, [contactId]);
  await db.query(`UPDATE deals SET last_touch_at = now() WHERE contact_id = $1 AND closed_at IS NULL AND archived_at IS NULL`, [contactId]);
  await db.query(`UPDATE lead_submissions SET responded_at = now(), responded_by = $2 WHERE contact_id = $1 AND responded_at IS NULL`, [contactId, userId]);
}

/** Reps see everything but change only their own and unassigned records. */
export function assertCanEdit(c: Pick<Ctx, 'user'>, assignedTo: string | null) {
  if (!atLeast(c.user.role, 'manager') && assignedTo !== null && assignedTo !== c.user.id) throw forbidden('This belongs to someone else. Ask a manager to reassign it.');
}
/** Loads and locks a contact the caller may change; 404 if it is not this dealership's. */
export async function contactForEdit(c: Pick<Ctx, 'user' | 'db'>, id: string) {
  const row = await c.db.one(`SELECT * FROM contacts WHERE id = $1 FOR UPDATE`, [id]);
  if (!row) throw notFound();
  assertCanEdit(c, row.assigned_to);
  return row;
}

/** Moves a deal, keeping history, closed_at and the timeline consistent. The caller has checked permission. */
export async function moveDeal(db: Db, dealId: string, stageId: string, userId: string | null, o: { position?: number; lostReason?: string | null } = {}) {
  const d = await db.one(`SELECT d.*, s.name AS from_name, s.kind AS from_kind FROM deals d JOIN stages s ON s.id = d.stage_id WHERE d.id = $1 FOR UPDATE OF d`, [dealId]);
  const to = await db.one(`SELECT * FROM stages WHERE id = $1 AND archived_at IS NULL FOR SHARE`, [stageId]);
  if (!d || !to) throw notFound();
  const changed = d.stage_id !== stageId, outcome = changed && d.from_kind !== to.kind; // between two sold stages it was still sold when it was sold
  const top = async () => (await db.one(`SELECT coalesce(min(position), 0) - 1 AS p FROM deals WHERE stage_id = $1`, [stageId]))!.p as number;
  const position = o.position ?? (changed ? await top() : d.position);
  await db.query(
    `UPDATE deals SET stage_id = $2, position = $3, updated_at = now(),
       closed_at = CASE WHEN $4 = 'open' THEN NULL WHEN $6 THEN now() ELSE closed_at END,
       lost_reason = CASE WHEN $4 = 'lost' THEN coalesce($5, lost_reason) END WHERE id = $1`,
    [dealId, stageId, position, to.kind, o.lostReason ?? null, outcome]);
  if (changed) {
    await db.query(`INSERT INTO deal_events (deal_id, from_stage_id, to_stage_id, user_id) VALUES ($1, $2, $3, $4)`, [dealId, d.stage_id, stageId, userId]);
    await logActivity(db, d.contact_id, 'stage', `${d.title}: ${d.from_name} → ${to.name}${o.lostReason ? ` (${o.lostReason})` : ''}`, userId);
    if (to.kind === 'won' && outcome) {
      // A purchase is implied consent for two years (CASL).
      await db.query(
        `INSERT INTO consent_events (contact_id, channel, kind, address, source, expires_at, user_id)
         SELECT c.id, v.channel, 'implied_purchase', v.address, 'deal_won', now() + interval '2 years', $2
         FROM contacts c, LATERAL (VALUES ('email', c.email), ('sms', c.phone), ('phone', c.phone)) v (channel, address) WHERE c.id = $1 AND v.address IS NOT NULL`, [d.contact_id, userId]);
    }
  }
  return { contactId: d.contact_id as string, changed };
}
