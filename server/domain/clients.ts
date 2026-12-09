/* The business behind a client: its links, its services, and putting two records of it together. */
import { z } from 'zod';
import type { Db } from '../db.js';
import { invalid } from '../http.js';
import { inOrder, serviceOf } from '../services.js';

const MAX_LINK = 500;
/** A web address, with https:// added when it was left out. Blank gives null; anything else that could run or mislead is refused. */
export function linkIn(raw: string): string | null {
  const s = raw.trim();
  if (!s) return null;
  const full = /^[a-z][a-z\d+.-]*:\/\//i.test(s) ? s : `https://${s}`;
  const u = !/\s/.test(s) && URL.canParse(full) ? new URL(full) : null;
  if (!u || !/^https?:$/.test(u.protocol) || u.username || u.password || !/[^.]\.[^.]/.test(u.hostname) || u.href.length > MAX_LINK) throw invalid(`“${s.slice(0, 60)}” is not a web address. It should look like https://example.com`);
  return u.href.replace(/^(https?:\/\/[^/]+)\/$/, '$1');
}
export const link = z.string().max(MAX_LINK).nullable().transform((s) => (s === null ? null : linkIn(s)));
export const MAX_SOCIALS = 20;
export const links = z.array(z.string().max(MAX_LINK)).max(MAX_SOCIALS).transform((l) => [...new Set(l.map(linkIn).filter((x) => x !== null))]);

/** Work of a listed type means the client has that service with us. */
export async function addService(db: Db, contactId: string, type: string | null | undefined) {
  const service = serviceOf(type);
  if (service) await db.query(`UPDATE contacts SET services = array_append(services, $2), updated_at = now() WHERE id = $1 AND NOT $2 = ANY (services)`, [contactId, service]);
}

type Business = { company: string | null; website: string | null; socials: string[]; budget: string | null; billing_note: string | null; services: string[] };
/** Merging: blanks are filled, services and links are joined. `rest` is what did not fit, for the timeline. */
export async function mergeBusiness(db: Db, keep: Business & { id: string }, gone: Business): Promise<string[]> {
  const socials = [...new Set([...keep.socials, ...gone.socials])], cut = socials.splice(MAX_SOCIALS);
  await db.query(`UPDATE contacts SET company = $2, website = $3, budget = $4, billing_note = $5, socials = $6, services = $7 WHERE id = $1`,
    [keep.id, keep.company ?? gone.company, keep.website ?? gone.website, keep.budget ?? gone.budget, keep.billing_note ?? gone.billing_note, socials, inOrder([...keep.services, ...gone.services])]);
  const other = ([['Company', 'company'], ['Website', 'website'], ['Budget', 'budget'], ['Billing note', 'billing_note']] as const)
    .filter(([, k]) => keep[k] && gone[k] && keep[k] !== gone[k]).map(([label, k]) => `${label}: ${gone[k]}`);
  return cut.length ? [...other, `Social links: ${cut.join(', ')}`] : other;
}
