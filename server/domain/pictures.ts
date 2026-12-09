/*
 * Pictures of the websites we know about for a client: their own website and
 * the links on their work. One row per address and view (wide, phone), kept
 * per account. The rows follow the records: an address nobody refers to any
 * more loses its pictures the next time the job runs (or at once on erasure).
 */
import type { Db } from '../db.js';

export const VIEWS = ['wide', 'phone'] as const;
export type View = (typeof VIEWS)[number];
/** Taken again after this long. */
export const FRESH_HOURS = 24;
/** Failures in a row before an address is left alone until somebody presses refresh. */
export const MAX_TRIES = 3;

/**
 * Every address worth a picture in this account; with a contact, only theirs. Archived clients are left out.
 * Work links are skipped when they are private share or sign-in pages (Drive, Figma, Canva...) or carry a
 * key in the address: opening those could use up a one-time link, and they would only show a sign-in page.
 * An address the picture table would refuse (spaces, too long) is skipped too, so one bad link cannot stop
 * the account's pictures.
 */
const PRIVATE = String.raw`^https?://([^/?#]*\.)?(google\.com|figma\.com|canva\.com|notion\.so|notion\.site|dropbox\.com|github\.com|gitlab\.com|vercel\.com|loom\.com|onedrive\.live\.com|sharepoint\.com|box\.com|wetransfer\.com)([/:?#]|$)`;
const SECRET = String.raw`[?&#](token|key|sig|signature|code|auth|access_token|x-amz-signature|expires)=`;
const ADDRESSES = `
  SELECT url, contact_id FROM (
    SELECT c.website AS url, c.id AS contact_id FROM contacts c WHERE c.website IS NOT NULL AND c.archived_at IS NULL
    UNION SELECT w.url, w.contact_id FROM work_items w JOIN contacts c ON c.id = w.contact_id AND c.archived_at IS NULL
      WHERE w.url IS NOT NULL AND w.url !~* '${PRIVATE}' AND w.url !~* '${SECRET}'
  ) a WHERE url ~ '^https?://[^\\s]+$' AND length(url) <= 500`;
/** At most this many addresses per account get pictures per account. */
export const MAX_ADDRESSES = 200;

export async function addressesOf(db: Db, contactId: string): Promise<string[]> {
  return (await db.query<{ url: string }>(`SELECT DISTINCT url FROM (${ADDRESSES}) a WHERE contact_id = $1 ORDER BY url`, [contactId])).rows.map((r) => r.url);
}

/** Rows for new addresses, a new try for stale ones, and no pictures of addresses nobody refers to. */
export async function settle(db: Db) {
  await db.query(
    `INSERT INTO site_pictures (url, view)
     SELECT u.url, v FROM (SELECT DISTINCT url FROM (${ADDRESSES}) a ORDER BY url LIMIT $2) u, unnest($1::text[]) v
     WHERE (SELECT count(DISTINCT url) FROM site_pictures) < $2 OR EXISTS (SELECT 1 FROM site_pictures s WHERE s.url = u.url)
     ON CONFLICT (tenant_id, url, view) DO NOTHING`, [VIEWS, MAX_ADDRESSES]);
  await db.query(
    `UPDATE site_pictures SET wanted_at = now() WHERE wanted_at IS NULL AND tries < $2
       AND coalesce(taken_at, tried_at, '-infinity') < now() - make_interval(hours => $1)`, [FRESH_HOURS, MAX_TRIES]);
  await prune(db);
}
export const prune = (db: Db) => db.query(`DELETE FROM site_pictures p WHERE NOT EXISTS (SELECT 1 FROM (${ADDRESSES}) a WHERE a.url = p.url)`);

/** Somebody pressed refresh: take all of this client's pictures again, soon. */
export async function wantAgain(db: Db, contactId: string) {
  const known = new Set((await db.query<{ url: string }>(`SELECT DISTINCT url FROM site_pictures`)).rows.map((r) => r.url));
  let room = MAX_ADDRESSES - known.size;
  const urls = (await addressesOf(db, contactId)).filter((u) => known.has(u) || room-- > 0);
  await db.query(
    `INSERT INTO site_pictures (url, view) SELECT u, v FROM unnest($1::text[]) u, unnest($2::text[]) v
     ON CONFLICT (tenant_id, url, view) DO UPDATE SET wanted_at = now(), tries = 0`, [urls, VIEWS]);
  return urls.length;
}
