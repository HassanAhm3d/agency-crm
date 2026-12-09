/*
 * Tool previews follow the records, like website pictures: every Figma, Drive
 * or GitHub link stored for a client (client links, work links, their website)
 * gets one row per account, kept under the address rebuilt from its ids. A
 * link nobody refers to any more loses its preview on the next tick (or at
 * once on erasure). Archived clients are left out.
 */
import type { Db } from '../db.js';
import { parseLink, SOURCE_NAME, SOURCES, type Parsed, type Source } from '../connectors/links.js';

/** Read again after this long. */
export const FRESH_HOURS = 6;
/** Failures in a row before a link is left alone until somebody presses refresh. */
export const MAX_TRIES = 3;
/** At most this many previews per account. */
export const MAX_PREVIEWS = 200;

/** Only rows that could be one of ours reach JavaScript; parseLink decides. */
const CANDIDATE = String.raw`^https://((www\.)?figma\.com|drive\.google\.com|docs\.google\.com|(www\.)?github\.com)/`;
const LINKS = `
  SELECT url, contact_id FROM (
    SELECT c.website AS url, c.id AS contact_id FROM contacts c WHERE c.website IS NOT NULL AND c.archived_at IS NULL
    UNION SELECT w.url, w.contact_id FROM work_items w JOIN contacts c ON c.id = w.contact_id AND c.archived_at IS NULL WHERE w.url IS NOT NULL
    UNION SELECT l.url, l.contact_id FROM client_links l JOIN contacts c ON c.id = l.contact_id AND c.archived_at IS NULL
  ) a WHERE url ~ '${CANDIDATE}' AND length(url) <= 500`;

function parsedOf(urls: string[]): Map<string, Parsed> {
  const out = new Map<string, Parsed>();
  for (const u of urls) { const p = parseLink(u); if (p && !out.has(p.url)) out.set(p.url, p); }
  return out;
}
/** Every tool link in this account, by the address we keep it under. */
export async function allLinks(db: Db) {
  return parsedOf((await db.query<{ url: string }>(`SELECT DISTINCT url FROM (${LINKS}) a ORDER BY url LIMIT 5000`)).rows.map((r) => r.url));
}
/** One client's tool links. */
export async function linksOf(db: Db, contactId: string) {
  return parsedOf((await db.query<{ url: string }>(`SELECT DISTINCT url FROM (${LINKS}) a WHERE contact_id = $1 ORDER BY url`, [contactId])).rows.map((r) => r.url));
}

/** Rows for links that have none yet, within the account's limit. Returns how many links have a row. */
async function ensure(db: Db, links: Map<string, Parsed>) {
  const known = new Set((await db.query<{ url: string }>(`SELECT url FROM tool_previews`)).rows.map((r) => r.url));
  let room = MAX_PREVIEWS - known.size;
  const add = [...links.values()].filter((p) => !known.has(p.url)).sort((a, b) => a.url.localeCompare(b.url)).filter(() => room-- > 0);
  if (add.length) {
    await db.query(`INSERT INTO tool_previews (url, source) SELECT * FROM unnest($1::text[], $2::text[]) ON CONFLICT (tenant_id, url) DO NOTHING`,
      [add.map((p) => p.url), add.map((p) => p.source)]);
  }
}

/** Plain words for a tool the job cannot use in this account. */
export const notConnected = (s: Source) => `Connect ${SOURCE_NAME[s]} in Settings → Connections.`;

/**
 * New rows, a new try for stale ones, no previews of links nobody refers to,
 * and waiting rows of a tool without a working key say why they wait.
 */
export async function settle(db: Db, unusable: Map<Source, string>) {
  const links = await allLinks(db);
  await ensure(db, links);
  await db.query(
    `UPDATE tool_previews SET wanted_at = now() WHERE wanted_at IS NULL AND tries < $2
       AND coalesce(fetched_at, tried_at, '-infinity') < now() - make_interval(hours => $1)`, [FRESH_HOURS, MAX_TRIES]);
  await db.query(`DELETE FROM tool_previews WHERE NOT url = ANY ($1)`, [[...links.keys()]]);
  for (const s of SOURCES) {
    const why = unusable.get(s);
    if (why) await db.query(`UPDATE tool_previews SET error = $2 WHERE source = $1 AND wanted_at IS NOT NULL AND error IS DISTINCT FROM $2`, [s, why]);
  }
}
/** Previews of links nobody refers to any more (erasure calls this at once). */
export async function prune(db: Db) {
  return (await db.query(`DELETE FROM tool_previews WHERE NOT url = ANY ($1)`, [[...(await allLinks(db)).keys()]])).rowCount;
}

/** The client page: make sure each of their links has a row; returns them. */
export async function forClient(db: Db, contactId: string) {
  const links = await linksOf(db, contactId);
  await ensure(db, links);
  return [...links.keys()];
}
/** Somebody pressed refresh: read all of this client's previews again, soon. */
export async function wantAgain(db: Db, contactId: string) {
  const urls = await forClient(db, contactId);
  return (await db.query(`UPDATE tool_previews SET wanted_at = now(), tries = 0 WHERE url = ANY ($1)`, [urls])).rowCount;
}
