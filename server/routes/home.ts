import { z } from 'zod';
import { contactForEdit, logActivity } from '../domain/records.js';
import { api } from '../http.js';

const r = api('/home');
/** Globe, map and headline numbers: this dealership's clients only. */
r.get('/', 'rep', async (c) => {
  const points = await c.db.query(
    `SELECT c.id, c.name, c.company, c.services, c.city, c.lat, c.lng, c.address, c.pin_lat, c.pin_lng, c.interest, c.assigned_to, s.name AS stage, s.kind, s.position, coalesce(d.value_cents, 0) AS value_cents
     FROM contacts c
     LEFT JOIN LATERAL (SELECT * FROM deals x WHERE x.contact_id = c.id AND x.archived_at IS NULL ORDER BY x.closed_at IS NULL DESC, x.created_at DESC LIMIT 1) d ON true
     LEFT JOIN stages s ON s.id = d.stage_id
     WHERE c.archived_at IS NULL ORDER BY c.last_activity_at DESC LIMIT 2000`);
  const numbers = await c.db.one(
    `SELECT
      (SELECT count(*)::int FROM deals WHERE closed_at IS NULL AND archived_at IS NULL) AS open_deals,
      (SELECT coalesce(sum(value_cents), 0)::bigint FROM deals WHERE closed_at IS NULL AND archived_at IS NULL) AS open_value,
      (SELECT count(DISTINCT l.contact_id)::int FROM lead_submissions l JOIN contacts c ON c.id = l.contact_id AND c.archived_at IS NULL WHERE l.responded_at IS NULL) AS waiting,
      (SELECT count(*)::int FROM tasks WHERE done_at IS NULL AND due_at < now() AND assigned_to = $1) AS overdue,
      (SELECT count(*)::int FROM deals d JOIN stages s ON s.id = d.stage_id AND s.kind = 'won'
        WHERE d.archived_at IS NULL AND d.closed_at >= date_trunc('month', now() AT TIME ZONE $2) AT TIME ZONE $2) AS won_month`, [c.user.id, c.tenant.timezone]);
  return { points: points.rows, numbers };
});
/** The exact spot is placed by hand on the map, so no address is sent to a lookup service. */
const Location = z.object({ address: z.string().trim().max(200).nullable(), lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) });
r.patch('/contacts/:contactId/location', 'rep', async (c) => {
  const b = c.body(Location);
  const contact = await contactForEdit(c, c.params.contactId!);
  await c.db.query(`UPDATE contacts SET address = $2, pin_lat = $3, pin_lng = $4, updated_at = now() WHERE id = $1`, [contact.id, b.address, b.lat, b.lng]);
  await logActivity(c.db, contact.id, 'edited', contact.pin_lat === null ? 'Exact location set' : 'Exact location changed', c.user.id);
});
export default r.router;
