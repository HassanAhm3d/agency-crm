// Downloads of a dealership's own data.
import type { Db } from '../db.js';
import { HttpError } from '../http.js';

/**
 * Every dealership table that goes into "download everything". A test fails
 * when a table is in neither list, so a new one needs a decision here.
 */
export const EXPORTED = ['stages', 'contacts', 'deals', 'deal_events', 'lead_submissions', 'consent_events', 'opt_outs', 'activities', 'tasks', 'work_items', 'meetings', 'contracts', 'client_agents', 'client_agent_runs', 'client_links', 'agent_settings', 'agent_runs', 'agent_steps', 'approvals', 'audit_log'];
/** Bookkeeping only: which days' end-of-day emails went out. */
export const NOT_EXPORTED: string[] = ['daily_reviews', 'site_pictures', // pictures of public websites, taken again any time
  'tool_previews', // what Figma, Drive and GitHub last said about a link: read again any time
  'connections']; // the account's keys for those tools: never in a download

/**
 * Where one person's records are ($1 = contact id). Also what erasure works
 * through, see erase.ts. A test fails when a table can reach a contact and is
 * not listed.
 */
const THEIR_DEALS = `SELECT id FROM deals WHERE contact_id = $1`;
export const PERSON: Record<string, string> = {
  contacts: `id = $1`,
  lead_submissions: `contact_id = $1`,
  deals: `contact_id = $1`,
  deal_events: `deal_id IN (${THEIR_DEALS})`,
  consent_events: `contact_id = $1`,
  opt_outs: `(channel, address) IN (SELECT channel, address FROM consent_events WHERE contact_id = $1 UNION SELECT 'email', email FROM contacts WHERE id = $1 UNION SELECT ch, phone FROM contacts, unnest(ARRAY['sms','phone']) ch WHERE id = $1)`,
  activities: `contact_id = $1`,
  tasks: `contact_id = $1 OR deal_id IN (${THEIR_DEALS})`,
  work_items: `contact_id = $1`,
  meetings: `contact_id = $1`,
  contracts: `contact_id = $1`,
  client_agents: `contact_id = $1`,
  client_links: `contact_id = $1`,
  client_agent_runs: `client_agent_id IN (SELECT id FROM client_agents WHERE contact_id = $1)`,
  agent_runs: `contact_id = $1`,
  agent_steps: `run_id IN (SELECT id FROM agent_runs WHERE contact_id = $1)`,
  approvals: `contact_id = $1`,
};
/** Log lines about the person: ids only, but still about them. */
const THEIR_LOG = `target IN (SELECT $1::text UNION ALL SELECT id::text FROM deals WHERE contact_id = $1 UNION ALL SELECT id::text FROM tasks WHERE ${PERSON.tasks} UNION ALL SELECT id::text FROM work_items WHERE contact_id = $1 UNION ALL SELECT id::text FROM meetings WHERE contact_id = $1 UNION ALL SELECT id::text FROM contracts WHERE contact_id = $1 UNION ALL SELECT id::text FROM client_agents WHERE contact_id = $1 UNION ALL SELECT id::text FROM client_links WHERE contact_id = $1 UNION ALL SELECT id::text FROM agent_runs WHERE contact_id = $1 UNION ALL SELECT id::text FROM approvals WHERE contact_id = $1) OR detail->>'contact_id' = $1::text`;

const MB = 1_000_000;
/**
 * Writes the file straight into one buffer outside the JavaScript heap, a
 * thousand rows at a time, so a dealership with a long history cannot run the
 * server out of memory for everybody. One statement, so it is a single moment
 * in time; the database makes the JSON, so values are exact.
 */
/** A file being written outside the JavaScript heap, refused once it passes `max` bytes. */
function offHeap(max: number) {
  const buf = Buffer.allocUnsafeSlow(max); // memory is only really taken as it fills
  let used = 0;
  return {
    add(text: string) {
      if (used + Buffer.byteLength(text) > max) throw new HttpError(413, 'too_big', 'This is too much for one download. Ask AI Advanced Gen and we will send you the file.');
      used += buf.write(text, used);
    },
    file: () => buf.subarray(0, used),
  };
}

async function write(db: Db, head: object, where: Record<string, string>, params: unknown[], max: number) {
  const names = Object.keys(where), counts: Record<string, number> = Object.fromEntries(names.map((t) => [t, 0]));
  const out = offHeap(max), add = out.add;
  add(JSON.stringify(head, null, 2).slice(0, -2));
  await db.query(`DECLARE export_rows NO SCROLL CURSOR FOR SELECT n, j FROM (${names.map((t, i) => `SELECT ${i} AS n, (to_jsonb(x) - 'tenant_id' - 'report_key_hash')::text AS j FROM ${t} x WHERE ${where[t]}`).join(' UNION ALL ')}) y ORDER BY n`, params);
  let at = -1;
  const until = (n: number) => { while (at < n) { if (at >= 0) add(counts[names[at]!] ? '\n  ]' : ']'); if (++at < names.length) add(`,\n  "${names[at]}": [`); } };
  for (;;) {
    const { rows } = await db.query<{ n: number; j: string }>('FETCH 1000 FROM export_rows');
    for (const { n, j } of rows) { until(n); add(`${counts[names[n]!]!++ ? ',' : ''}\n    ${j}`); }
    if (rows.length < 1000) break;
  }
  until(names.length);
  add('\n}\n');
  await db.query('CLOSE export_rows');
  return { file: out.file(), counts };
}

export const exportDealership = (db: Db, head: object) => write(db, head, Object.fromEntries(EXPORTED.map((t) => [t, 'true'])), [], 200 * MB);
/** Null when the person is not this dealership's. */
export async function exportPerson(db: Db, contactId: string, head: object) {
  if (!(await db.one(`SELECT 1 AS x FROM contacts WHERE id = $1`, [contactId]))) return null;
  return write(db, head, { ...PERSON, audit_log: THEIR_LOG }, [contactId], 20 * MB);
}

// ── Spreadsheet ─────────────────────────────────────────────────────────────
/** Every cell is quoted. One a spreadsheet would run as a formula gets a leading ', which shows it as plain text. */
export function csvCell(v: string | null | undefined): string {
  const s = v ?? '';
  return `"${(/^(\s*[=+\-@＝＋－＠]|[\t\r\n])/.test(s) ? `'${s}` : s).replace(/"/g, '""')}"`;
}
export const toCsv = (rows: (string | null | undefined)[][]) => `\ufeff${rows.map((r) => r.map(csvCell).join(',')).join('\r\n')}\r\n`; // BOM: Excel reads accents correctly

export const ERASED_NAME = 'Erased client';
const CSV_HEAD = ['Name', 'Email', 'Phone', 'Company', 'Website', 'Social links', 'Services', 'Budget', 'Billing note', 'Address', 'City', 'Map pin', 'Source', 'Interest', 'Assigned to', 'Do not email', 'Do not text', 'Do not call', 'Archived', 'Added', 'Last activity'];
const csvLine = (r: (string | null | undefined)[]) => `${r.map(csvCell).join(',')}\r\n`;
/**
 * The same file `toCsv` would make, written a thousand rows at a time into a
 * buffer outside the JavaScript heap (as `write` does), so a long client list
 * cannot run the server out of memory for every account.
 */
export async function contactsCsv(db: Db, timezone: string, nameOf: (id: string | null) => string, max = 100 * MB) {
  const out = offHeap(max), yes = (b: boolean) => (b ? 'Yes' : 'No');
  out.add(`\ufeff${csvLine(CSV_HEAD)}`); // BOM: Excel reads accents correctly
  await db.query(
    `DECLARE csv_rows NO SCROLL CURSOR FOR SELECT name, email, phone, company, website, array_to_string(socials, ' ') AS socials, array_to_string(services, ', ') AS services, budget, billing_note, address, city, pin_lat || ', ' || pin_lng AS pin, source, interest, assigned_to, dnc_email, dnc_sms, dnc_phone, archived_at IS NOT NULL AS archived,
       to_char(created_at AT TIME ZONE $1, 'YYYY-MM-DD HH24:MI') AS added, to_char(last_activity_at AT TIME ZONE $1, 'YYYY-MM-DD HH24:MI') AS active
     FROM contacts WHERE NOT (name = $2 AND archived_at IS NOT NULL AND email IS NULL AND phone IS NULL) ORDER BY created_at, id`, [timezone, ERASED_NAME]);
  let count = 0;
  for (;;) {
    const { rows } = await db.query('FETCH 1000 FROM csv_rows');
    for (const r of rows) {
      out.add(csvLine([r.name, r.email, r.phone?.replace(/^\+1(\d{3})(\d{3})(\d{4})$/, '($1) $2-$3'), r.company, r.website, r.socials, r.services, r.budget, r.billing_note, r.address, r.city, r.pin, r.source, r.interest, nameOf(r.assigned_to),
        yes(r.dnc_email), yes(r.dnc_sms), yes(r.dnc_phone), yes(r.archived), r.added, r.active]));
    }
    count += rows.length;
    if (rows.length < 1000) break;
  }
  await db.query('CLOSE csv_rows');
  return { count, file: out.file() };
}
