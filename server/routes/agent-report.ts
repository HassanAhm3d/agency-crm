/*
 * The agents we run for clients report each run, from their own server:
 *   POST /api/agent-report   Authorization: Bearer <key>   Content-Type: application/json
 *   { run_id?, status: 'running'|'done'|'failed', title, detail?, error? }
 * The same run_id updates the same run; no run_id starts a new one each call.
 * A key only ever writes runs of its own agent, in its own account. Nothing
 * here logs the body, the key, or a database error's text.
 */
import { Router, type Request } from 'express';
import { z } from 'zod';
import { sha256 } from '../crypto.js';
import { withTenant, type Db } from '../db.js';
import { readReportKey } from '../domain/report-keys.js';
import { HttpError, address, limiter, parse } from '../http.js';
import { isActiveTenant } from '../platform/review.js';

const MIN = 60_000, LOCK_MIN = 15, BAD_KEYS = 10;
const perIp = limiter(120, MIN), perKey = limiter(60, MIN), perKeyDay = limiter(5000, 1440 * MIN);

/** Same rule as website intake: repeated wrong keys lock the address, or only that key. */
const bad = new Map<string, { seen: Set<string>; until: number }>();
setInterval(() => { for (const [k, v] of bad) if (v.until < Date.now()) bad.delete(k); }, MIN).unref();
function badCount(key: string, what?: string): number {
  let b = bad.get(key);
  if (b && b.until < Date.now()) { bad.delete(key); b = undefined; }
  if (what !== undefined) {
    if (!b) bad.set(key, (b = { seen: new Set(), until: 0 }));
    if (b.seen.size < BAD_KEYS) { b.seen.add(what); b.until = Date.now() + LOCK_MIN * MIN; }
  }
  return b?.seen.size ?? 0;
}
const NOT_VALID = () => new HttpError(401, 'bad_key', 'This key is not valid.'); // wrong, revoked, missing or suspended: one answer

type Found = { tenantId: string; agentId: string; hash: string };
async function authenticate(req: Request): Promise<Found> {
  const ip = address(req), header = req.get('authorization') ?? '';
  perIp.hit(ip);
  const key = /^Bearer\s+(\S{1,200})\s*$/i.exec(header)?.[1] ?? '';
  const read = readReportKey(key), hash = read?.hash ?? sha256(key);
  const locked = () => badCount(ip) >= BAD_KEYS || badCount(`${ip} ${hash}`) >= BAD_KEYS;
  if (locked()) throw new HttpError(429, 'locked', `Too many wrong keys. Wait ${LOCK_MIN} minutes, then check the key.`);
  if (read && (await isActiveTenant(read.tenantId))) {
    const a = await withTenant(read.tenantId, (db) => db.one(`SELECT id FROM client_agents WHERE report_key_hash = $1`, [read.hash]));
    if (a) return { tenantId: read.tenantId, agentId: a.id, hash: read.hash };
  }
  badCount(ip, hash);
  badCount(`${ip} ${hash}`, String(badCount(`${ip} ${hash}`)));
  if (locked()) console.warn(`[agent-report] locked out ${ip} for ${LOCK_MIN} min after repeated wrong keys`);
  throw NOT_VALID();
}

// Postgres refuses NUL and broken surrogate pairs; the other control characters are noise.
const clean = (s: string) => s.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f]|\p{Surrogate}/gu, '').trim();
const text = (max: number) => z.string().transform(clean).pipe(z.string().max(max));
const line = (max: number) => z.string().transform((s) => clean(s).replace(/\s+/g, ' ')).pipe(z.string().max(max));
const optional = <T extends z.ZodType<string>>(s: T) => z.preprocess((v) => (v === null || (typeof v === 'string' && !v.trim()) ? undefined : v), s.optional());

const Report = z.object({
  run_id: optional(line(100)),
  status: z.enum(['running', 'done', 'failed']),
  title: line(200).pipe(z.string().min(1, 'is required')),
  detail: optional(text(2000)),
  error: optional(text(1000)),
});
export type Report = z.infer<typeof Report>;

const router = Router();
router.use((req, _res, next) => {
  next(req.headers.origin === undefined ? undefined : new HttpError(403, 'browser_not_allowed',
    'Send reports from the agent\'s server, not from a browser. In a browser, anyone could read the key.'));
});
router.post('/', async (req, res) => {
  const found = await authenticate(req);
  perKey.hit(found.agentId);
  perKeyDay.hit(found.agentId);
  if (!req.is('json')) throw new HttpError(415, 'not_json', 'Send the report as JSON, with Content-Type: application/json.');
  const b = parse(Report, req.body);
  let id: string | null;
  try {
    id = await withTenant(found.tenantId, (db) => saveReport(db, found.agentId, found.hash, b));
  } catch (e) {
    if (e instanceof HttpError) throw e;
    console.error(`[agent-report] not saved: ${(e as { code?: string }).code ?? (e as Error).name} (agent ${found.agentId})`);
    throw new HttpError(500, 'internal', 'The report was not saved. Please send it again.');
  }
  if (!id) throw NOT_VALID(); // revoked a moment ago
  res.json({ ok: true, id });
});
export default router;

/** One run written, and the agent's state with it. Null when the key stopped being valid. */
export async function saveReport(db: Db, agentId: string, hash: string, b: Report): Promise<string | null> {
  // The agent first, so two reports at once are written one after the other and a revoke waits for us.
  if (!(await db.one(`SELECT id FROM client_agents WHERE id = $1 AND report_key_hash = $2 FOR UPDATE`, [agentId, hash]))) return null;
  const run = (await db.one(
    `INSERT INTO client_agent_runs (client_agent_id, external_id, status, title, detail, error, finished_at)
     VALUES ($1, $2, $3, $4, $5, $6, CASE WHEN $3 <> 'running' THEN now() END)
     ON CONFLICT (tenant_id, client_agent_id, external_id) DO UPDATE SET
       status = excluded.status, title = excluded.title, detail = coalesce(excluded.detail, client_agent_runs.detail),
       error = CASE WHEN excluded.error IS NOT NULL OR excluded.status <> 'failed' THEN excluded.error ELSE client_agent_runs.error END,
       finished_at = CASE WHEN excluded.status = 'running' THEN NULL WHEN client_agent_runs.status = 'running' THEN now() ELSE client_agent_runs.finished_at END,
       updated_at = now()
     RETURNING id, error`, [agentId, b.run_id ?? null, b.status, b.title, b.detail ?? null, b.error ?? null]))!;
  // A run left "running" for a day no longer counts: whatever sent it has stopped.
  await db.query(
    `UPDATE client_agents SET last_run_at = now(),
       state = CASE WHEN $2 = 'failed' THEN 'error'
         WHEN EXISTS (SELECT 1 FROM client_agent_runs r WHERE r.client_agent_id = $1 AND r.status = 'running' AND r.updated_at > now() - interval '1 day') THEN 'running' ELSE 'idle' END,
       last_error = CASE WHEN $2 = 'failed' THEN coalesce($3, 'The run failed without saying why.') WHEN $2 = 'done' THEN NULL ELSE last_error END
     WHERE id = $1`, [agentId, b.status, run.error]);
  return run.id;
}
