/*
 * Every minute: for each account, make rows for new addresses, mark stale
 * pictures, then take a few that are waiting. The picture itself is taken by
 * the camera service, never inside a database
 * transaction. One picture at a time.
 */
import { config } from '../config.js';
import { withTenant } from '../db.js';
import { MAX_TRIES, settle } from '../domain/pictures.js';
import { activeTenantIds } from '../platform/review.js';

export type Camera = (url: string, view: 'wide' | 'phone') => Promise<Buffer>;
/** A problem the camera can name in plain words; anything else becomes a general line. */
export class CameraError extends Error {}
const MAX_BYTES = 3_000_000, PER_TICK = 6, PER_ACCOUNT = 2;

/** The real camera: our own picture service. */
export function cameraService(): Camera | null {
  const s = config.pictures;
  if (!s) return null;
  return async (url, view) => {
    const res = await fetch(`${s.url}/shot`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${s.key}` },
      body: JSON.stringify({ url, view }), signal: AbortSignal.timeout(75_000),
    });
    if (res.status === 422) throw new CameraError(String(((await res.json().catch(() => ({}))) as { error?: string }).error ?? 'The page could not be photographed.').slice(0, 300));
    if (!res.ok || res.headers.get('content-type') !== 'image/jpeg') throw new Error(`camera answered ${res.status}`);
    const bytes = Buffer.from(await res.arrayBuffer());
    if (bytes.length > MAX_BYTES || bytes[0] !== 0xff || bytes[1] !== 0xd8) throw new Error('camera sent something that is not a JPEG');
    return bytes;
  };
}

export function createPictures(o: { camera?: Camera | null; onlyTenant?: string } = {}) {
  const camera = o.camera === undefined ? cameraService() : o.camera;
  let timer: NodeJS.Timeout | null = null, ticking: Promise<unknown> = Promise.resolve(), stopped = false, turn = 0;

  async function forTenant(tenantId: string, budget: number): Promise<number> {
    const wanted = await withTenant(tenantId, async (db) => {
      await settle(db);
      return (await db.query<{ id: string; url: string; view: 'wide' | 'phone' }>(
        `SELECT id, url, view FROM site_pictures WHERE wanted_at IS NOT NULL ORDER BY wanted_at, url, view LIMIT $1`, [budget])).rows;
    });
    for (const p of wanted) {
      if (stopped) break;
      try {
        const image = await camera!(p.url, p.view);
        await withTenant(tenantId, (db) => db.query(
          `UPDATE site_pictures SET image = $2, taken_at = now(), tried_at = now(), error = NULL, tries = 0, wanted_at = NULL WHERE id = $1`, [p.id, image]));
      } catch (e) {
        const why = e instanceof CameraError ? e.message : 'The picture could not be taken. It will be tried again later.';
        if (!(e instanceof CameraError)) console.error(`[pictures] ${(e as Error).message}`); // never the address: it belongs to a client
        await withTenant(tenantId, (db) => db.query(
          `UPDATE site_pictures SET error = $2, tried_at = now(), tries = least(tries + 1, $3), wanted_at = NULL WHERE id = $1`, [p.id, why, MAX_TRIES]));
      }
    }
    return wanted.length;
  }

  async function tick() {
    if (!camera) return 0;
    let budget = PER_TICK;
    // A different account goes first each minute, and none takes more than its share, so a big one cannot starve the rest.
    const ids = (await activeTenantIds(!!o.onlyTenant)).filter((x) => !o.onlyTenant || x === o.onlyTenant);
    const start = ids.length ? turn++ % ids.length : 0;
    const share = o.onlyTenant ? PER_TICK : PER_ACCOUNT;
    for (const id of [...ids.slice(start), ...ids.slice(0, start)]) {
      if (stopped || budget <= 0) break;
      try { budget -= await forTenant(id, Math.min(budget, share)); } catch (e) { console.error(`[pictures] ${id}: ${(e as { code?: string }).code ?? (e as Error).name}`); }
    }
    return PER_TICK - budget;
  }

  return {
    tick: () => { const p = ticking.then(tick); ticking = p.catch(() => {}); return p; },
    start(everyMs = 60_000) {
      if (!camera) return void console.log('[pictures] CRM_SHOTS_URL / CRM_SHOTS_KEY are not set, so no website pictures are taken.');
      const go = async () => { await this.tick().catch((e) => console.error(`[pictures] ${(e as Error).name}`)); if (!stopped) timer = setTimeout(go, everyMs); };
      timer = setTimeout(go, 20_000);
    },
    async stop() { stopped = true; if (timer) clearTimeout(timer); await ticking; },
  };
}
