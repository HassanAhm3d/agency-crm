/*
 * Every minute: for each account, make rows for new tool links, mark stale
 * previews, then read a few that are waiting from Figma, GitHub or Google
 * Drive with that account's own key. The calls out happen between database
 * transactions, never inside one. Logs name the tool and the status code only:
 * never an address (it belongs to a client) or a key.
 */
import { withTenant } from '../db.js';
import { MAX_TRIES, notConnected, settle } from '../domain/previews.js';
import { activeTenantIds } from '../platform/review.js';
import { drivePreview, readServiceAccount } from './drive.js';
import { figmaPreview } from './figma.js';
import { githubPreview } from './github.js';
import { parseLink, SOURCES, type Parsed, type Source } from './links.js';
import { providerFetch, ProviderError, type Fetch, type Preview } from './net.js';
import { openConnections } from './store.js';

const PER_TICK = 8, PER_ACCOUNT = 2;
const GENERAL = 'This preview could not be loaded. It will be tried again later.';

/** Reads one link with the account's key for that tool. */
export async function readPreview(f: Fetch, link: Parsed, secret: string): Promise<Preview> {
  switch (link.source) {
    case 'figma': return figmaPreview(f, secret, link.key);
    case 'github': return githubPreview(f, secret, link.owner, link.repo);
    case 'drive': {
      const sa = readServiceAccount(secret);
      if (!sa) throw new ProviderError(0, 'The Google Drive key can no longer be read. Ask AI Advanced Gen to connect Drive again.', true);
      return drivePreview(f, sa, link.id, link.folder);
    }
  }
}

export function createPreviews(o: { fetch?: Fetch; onlyTenant?: string } = {}) {
  const f = o.fetch ?? providerFetch;
  let timer: NodeJS.Timeout | null = null, ticking: Promise<unknown> = Promise.resolve(), stopped = false, turn = 0;

  async function forTenant(tenantId: string, budget: number): Promise<number> {
    const { wanted, keys } = await withTenant(tenantId, async (db) => {
      const { keys, broken } = await openConnections(db, tenantId);
      const unusable = new Map<Source, string>(SOURCES.filter((s) => !keys.has(s)).map((s) => [s, broken.get(s) ?? notConnected(s)]));
      await settle(db, unusable);
      const wanted = (await db.query<{ id: string; url: string; source: Source }>(
        `SELECT id, url, source FROM tool_previews WHERE wanted_at IS NOT NULL AND source = ANY ($2) ORDER BY wanted_at, url LIMIT $1`,
        [budget, [...keys.keys()]])).rows;
      return { wanted, keys };
    });
    const dead = new Set<Source>();
    for (const p of wanted) {
      if (stopped) break;
      if (dead.has(p.source)) continue; // its key just stopped working: leave the rest waiting
      const link = parseLink(p.url);
      try {
        if (!link || link.source !== p.source) throw new ProviderError(0, GENERAL);
        const v = await readPreview(f, link, keys.get(p.source)!);
        await withTenant(tenantId, async (db) => {
          await db.query(
            `UPDATE tool_previews SET title = $2, updated_at_remote = $3, summary = $4, entries = $5, image = $6, image_type = $7,
               fetched_at = now(), tried_at = now(), error = NULL, tries = 0, wanted_at = NULL WHERE id = $1`,
            [p.id, v.title, v.updated_at, v.summary, JSON.stringify(v.entries.slice(0, 20)), v.image?.bytes ?? null, v.image?.type ?? null]);
          await db.query(`UPDATE connections SET last_ok_at = now() WHERE kind = $1`, [p.source]);
        });
      } catch (e) {
        const known = e instanceof ProviderError;
        console.error(`[previews] ${p.source} ${known ? e.status : (e as Error).name}`); // never the address or the key
        const why = known ? e.message : GENERAL;
        await withTenant(tenantId, async (db) => {
          await db.query(`UPDATE tool_previews SET error = $2, tried_at = now(), tries = least(tries + 1, $3), wanted_at = NULL WHERE id = $1`, [p.id, why, MAX_TRIES]);
          if (known && e.auth) {
            dead.add(p.source);
            await db.query(`UPDATE connections SET last_error = $2 WHERE kind = $1`, [p.source, why]);
          }
        });
      }
    }
    return wanted.length;
  }

  async function tick() {
    let budget = PER_TICK;
    // A different account goes first each minute, and none takes more than its share, so a big one cannot starve the rest.
    const ids = (await activeTenantIds(!!o.onlyTenant)).filter((x) => !o.onlyTenant || x === o.onlyTenant);
    const start = ids.length ? turn++ % ids.length : 0;
    const share = o.onlyTenant ? PER_TICK : PER_ACCOUNT;
    for (const id of [...ids.slice(start), ...ids.slice(0, start)]) {
      if (stopped || budget <= 0) break;
      try { budget -= await forTenant(id, Math.min(budget, share)); } catch (e) { console.error(`[previews] ${id}: ${(e as { code?: string }).code ?? (e as Error).name}`); }
    }
    return PER_TICK - budget;
  }

  return {
    tick: () => { const p = ticking.then(tick); ticking = p.catch(() => {}); return p; },
    start(everyMs = 60_000) {
      const go = async () => { await this.tick().catch((e) => console.error(`[previews] ${(e as Error).name}`)); if (!stopped) timer = setTimeout(go, everyMs); };
      timer = setTimeout(go, 25_000);
    },
    async stop() { stopped = true; if (timer) clearTimeout(timer); await ticking; },
  };
}
