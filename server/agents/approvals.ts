/* A person decides on a draft. Nothing here sends anything: they copy it, send it themselves, and say so. */
import type { Db } from '../db.js';
import { contactForEdit, audit, logActivity, recordTouch } from '../domain/records.js';
import { HttpError, notFound, type Ctx } from '../http.js';
import { permittedChannel } from './jobs.js';
import { addStep } from './worker.js';

type Who = Pick<Ctx, 'user' | 'db'>;
const LIST = `SELECT a.id, a.run_id, a.kind, a.channel, a.draft, a.final_text, a.status, a.contact_id, c.name AS contact_name, c.assigned_to, r.reason AS why, a.created_at, a.decided_by, a.decided_at, a.sent_at
  FROM approvals a JOIN contacts c ON c.id = a.contact_id JOIN agent_runs r ON r.id = a.run_id`;
export const listApprovals = async (db: Db, where: string, params: unknown[] = []) => (await db.query(`${LIST} WHERE ${where} LIMIT 200`, params)).rows;

/** Customer first, then the draft: the order everything else uses. */
async function forEdit(c: Who, id: string) {
  const seen = await c.db.one(`SELECT contact_id FROM approvals WHERE id = $1`, [id]);
  if (!seen) throw notFound();
  const contact = await contactForEdit(c, seen.contact_id);
  const a = await c.db.one(`SELECT * FROM approvals WHERE id = $1 AND contact_id = $2 FOR UPDATE`, [id, contact.id]);
  if (!a) throw new HttpError(409, 'changed', 'This draft just changed. Refresh and try again.');
  return { a, contact };
}
async function mustBeAllowed(db: Db, contact: Record<string, any>, channel: 'email' | 'sms', more = '') {
  if (!(await permittedChannel(db, contact, channel))) throw new HttpError(409, 'no_permission', `We may no longer ${channel === 'email' ? 'email' : 'text'} this client: they asked us to stop, or their permission ran out.${more}`);
}

export async function decide(c: Who, id: string, b: { decision: 'approve' | 'reject'; text?: string | null; note?: string | null }) {
  const { a, contact } = await forEdit(c, id);
  if (a.status !== 'waiting') throw new HttpError(409, 'decided', a.status === 'expired' ? 'This draft is out of date. Ask for a new one.' : 'Someone already decided on this draft.');
  const yes = b.decision === 'approve', text = b.text ?? a.draft;
  if (yes) await mustBeAllowed(c.db, contact, a.channel);
  await c.db.query(`UPDATE approvals SET status = $2, final_text = $3, note = $4, decided_by = $5, decided_at = now() WHERE id = $1`, [id, yes ? 'approved' : 'rejected', yes ? text : null, b.note ?? null, c.user.id]);
  await c.db.query(`UPDATE agent_runs SET status = 'done' WHERE id = $1 AND status = 'waiting'`, [a.run_id]);
  await addStep(c.db, a.run_id, 'approval', 'approvals', yes ? (text === a.draft ? 'Approved by a person' : 'Edited and approved by a person') : 'Rejected by a person');
  await audit(c.db, c.user.id, yes ? 'draft_approved' : 'draft_rejected', id, { contact_id: contact.id });
}

/** They sent it themselves. This is what counts as answering the customer. */
export async function markSent(c: Who, id: string) {
  const { a, contact } = await forEdit(c, id);
  if (a.status !== 'approved') throw new HttpError(409, 'not_approved', a.status === 'expired' ? 'This draft is out of date. If you already sent it, log it on the client’s page.' : 'Approve the draft first.');
  if (a.sent_at) return;
  await mustBeAllowed(c.db, contact, a.channel, ' Please do not send it. If you already did, log it on the client’s page.');
  await c.db.query(`UPDATE approvals SET sent_at = now(), sent_by = $2 WHERE id = $1`, [id, c.user.id]);
  await logActivity(c.db, contact.id, a.channel === 'email' ? 'email' : 'text', a.final_text, c.user.id);
  await recordTouch(c.db, contact.id, c.user.id);
  await addStep(c.db, a.run_id, 'write', 'customers', 'Sent by a person and added to the client’s history');
}
