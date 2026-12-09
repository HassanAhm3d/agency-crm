// Permanent erasure of one person.
import type { Db } from '../db.js';
import { HttpError, notFound } from '../http.js';
import { ERASED_NAME, PERSON } from './export.js';
import { prune } from './pictures.js';
import { prune as prunePreviews } from './previews.js';

/**
 * What happens to each table in PERSON. Anything not deleted lists every column
 * it keeps or blanks; a test compares that with the real tables, so a new
 * column on a kept row needs a decision here too.
 *
 * What stays is what the reports count: when an inquiry came in, from where and
 * how fast it was answered; what a deal was worth and how it ended. It hangs on
 * a new, empty, archived contact with a new id, so the old id (in the log, in
 * files downloaded earlier) leads nowhere.
 */
export const ERASE: Record<string, 'delete' | { keep: string[]; blank: string[] }> = {
  activities: 'delete',
  consent_events: 'delete',
  opt_outs: 'delete', // unless another customer has the same address
  tasks: 'delete',
  work_items: 'delete',
  meetings: 'delete',
  contracts: 'delete',
  client_agent_runs: 'delete',
  client_agents: 'delete',
  client_links: 'delete',
  approvals: 'delete',
  agent_steps: 'delete',
  agent_runs: 'delete', // what they cost stays in the platform's own ledger
  deal_events: { keep: ['id', 'tenant_id', 'deal_id', 'from_stage_id', 'to_stage_id', 'user_id', 'created_at'], blank: [] },
  lead_submissions: {
    keep: ['id', 'tenant_id', 'contact_id', 'deal_id', 'source', 'received_at', 'responded_at', 'responded_by', 'idempotency_key'], // the last is a fingerprint: it stops the website re-sending them
    blank: ['page', 'interest', 'message', 'raw'],
  },
  deals: { // title and lost_reason are replaced below
    keep: ['id', 'tenant_id', 'contact_id', 'stage_id', 'value_cents', 'position', 'assigned_to', 'last_touch_at', 'closed_at', 'archived_at', 'created_at', 'updated_at'],
    blank: ['title', 'lost_reason'],
  },
  contacts: 'delete',
};

export type Erased = { deleted: Record<string, number>; kept: Record<string, number>; /** Null when there was too much text to look through in time. */ elsewhere: { contact_id: string | null; where: string }[] | null };

export async function erasePerson(db: Db, id: string): Promise<Erased> {
  // The same locks createLead takes, so a website lead from this person waits and then starts a fresh contact.
  const seen = await db.one(`SELECT email, phone FROM contacts WHERE id = $1`, [id]);
  if (!seen) throw notFound();
  for (const key of [seen.email && `e:${seen.email}`, seen.phone && `p:${seen.phone}`].filter(Boolean).sort()) {
    await db.query(`SELECT pg_advisory_xact_lock(hashtextextended(app_tenant()::text || $1, 0))`, [key]);
  }
  const who = await db.one(`SELECT * FROM contacts WHERE id = $1 FOR UPDATE`, [id]);
  if (!who) throw notFound();
  if (who.email !== seen.email || who.phone !== seen.phone) throw new HttpError(409, 'changed', 'Someone just edited this person. Please try again.');
  await db.query(`SELECT 1 FROM deals WHERE contact_id = $1 FOR UPDATE`, [id]);

  const deleted: Record<string, number> = {}, kept: Record<string, number> = {};
  const optOuts = (await db.query(`SELECT channel, address FROM opt_outs WHERE ${PERSON.opt_outs}`, [id])).rows;
  for (const t of ['approvals', 'agent_steps', 'agent_runs', 'activities', 'consent_events', 'tasks', 'work_items', 'meetings', 'contracts', 'client_agent_runs', 'client_agents', 'client_links']) deleted[t] = (await db.query(`DELETE FROM ${t} WHERE ${PERSON[t]}`, [id])).rowCount;

  // Morning summaries point at people as [[id]].
  await db.query(`UPDATE agent_runs SET summary = replace(summary, $1, 'a removed client') WHERE strpos(summary, $1) > 0`, [`[[${id}]]`]);

  const n = (await db.one(`SELECT (SELECT count(*)::int FROM deals WHERE contact_id = $1) AS deals, (SELECT count(*)::int FROM lead_submissions WHERE contact_id = $1) AS inquiries`, [id]))!;
  if (n.deals || n.inquiries) {
    const blank = (await db.one(
      `INSERT INTO contacts (name, source, assigned_to, dnc_email, dnc_sms, dnc_phone, created_at, last_activity_at, archived_at)
       SELECT $2, source, assigned_to, true, true, true, created_at, last_activity_at, now() FROM contacts WHERE id = $1 RETURNING id`, [id, ERASED_NAME]))!.id;
    kept.lead_submissions = (await db.query(
      `UPDATE lead_submissions SET contact_id = $2, ${(ERASE.lead_submissions as { blank: string[] }).blank.map((c) => `${c} = NULL`).join(', ')} WHERE contact_id = $1`, [id, blank])).rowCount;
    // Deals still open come off the board. A lost reason stays only when another customer's deal has the same one.
    kept.deals = (await db.query(
      `UPDATE deals d SET contact_id = $2, title = $3, updated_at = now(),
         archived_at = CASE WHEN closed_at IS NULL THEN coalesce(archived_at, now()) ELSE archived_at END,
         lost_reason = CASE WHEN EXISTS (SELECT 1 FROM deals o WHERE o.contact_id <> $1 AND lower(btrim(o.lost_reason)) = lower(btrim(d.lost_reason))) THEN lost_reason END
       WHERE contact_id = $1`, [id, blank, ERASED_NAME])).rowCount;
  }
  // A table this function does not know about still points here, and stops the whole thing.
  deleted.contacts = (await db.query(`DELETE FROM contacts WHERE id = $1`, [id])).rowCount;
  deleted.site_pictures = (await prune(db)).rowCount; // their website, unless another client has the same one
  deleted.tool_previews = await prunePreviews(db); // their Figma, Drive and GitHub previews, unless another client has the same link
  deleted.opt_outs = 0;
  for (const o of optOuts) deleted.opt_outs += (await db.query(`DELETE FROM opt_outs WHERE channel = $1 AND address = $2 AND NOT EXISTS (SELECT 1 FROM contacts WHERE ${o.channel === 'email' ? 'email' : 'phone'} = $2)`, [o.channel, o.address])).rowCount;
  return { deleted, kept, elsewhere: await mentions(db, who) };
}

/** Free text on OTHER records that names them. Only a person can judge these, so they are reported, not changed. Looking must never undo the erasure, so it gives up after a few seconds. */
async function mentions(db: Db, who: Record<string, any>) {
  const digits = (who.phone as string | null)?.replace(/\D/g, '').slice(-10) || null;
  const name = /\S\s+\S/.test(who.name) ? who.name.toLowerCase() : null; // a first name alone matches too much
  await db.query('SAVEPOINT looking');
  await db.query(`SET LOCAL statement_timeout = '6s'`);
  const found = await db.query<{ contact_id: string | null; where: string }>(
    `SELECT DISTINCT contact_id, "where" FROM (
       SELECT id AS contact_id, 'contact' AS "where", concat_ws(' ', name, email, phone, interest, company, website, array_to_string(socials, ' '), budget, billing_note) AS body FROM contacts
       UNION ALL SELECT contact_id, 'history', body FROM activities
       UNION ALL SELECT contact_id, 'task', concat_ws(' ', title, notes) FROM tasks
       UNION ALL SELECT contact_id, 'work', concat_ws(' ', title, service, summary, next_step, url) FROM work_items
       UNION ALL SELECT contact_id, 'meeting', concat_ws(' ', title, place, who, notes) FROM meetings
       UNION ALL SELECT contact_id, 'contract', concat_ws(' ', title, url, note) FROM contracts
       UNION ALL SELECT contact_id, 'client_agent', concat_ws(' ', name, task, last_error, url, notes) FROM client_agents
       UNION ALL SELECT contact_id, 'link', concat_ws(' ', title, url) FROM client_links
       UNION ALL SELECT a.contact_id, 'client_agent', concat_ws(' ', r.title, r.detail, r.error) FROM client_agent_runs r JOIN client_agents a ON a.id = r.client_agent_id
       UNION ALL SELECT contact_id, 'draft', concat_ws(' ', draft, final_text, note) FROM approvals
       UNION ALL SELECT contact_id, 'deal', concat_ws(' ', title, lost_reason) FROM deals
       UNION ALL SELECT contact_id, 'inquiry', concat_ws(' ', page, interest, message, raw->>'name', raw->>'email', raw->>'phone', raw->>'message') FROM lead_submissions) x
     WHERE strpos(lower(body), $1) > 0 OR strpos(lower(body), $2) > 0 OR (strpos(body, right($3, 4)) > 0 AND strpos(regexp_replace(body, '\\D', '', 'g'), $3) > 0)
     ORDER BY 1, 2 LIMIT 50`, [who.email, name, digits]).catch((e) => { if (e.code !== '57014') throw e; return null; });
  await db.query(found ? 'RELEASE SAVEPOINT looking' : 'ROLLBACK TO SAVEPOINT looking');
  await db.query(`SET LOCAL statement_timeout = '15s'`);
  return found && found.rows;
}
