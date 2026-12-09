import { Router, type NextFunction, type Request, type Response } from 'express';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { z, type ZodType } from 'zod';
import { config } from './config.js';
import { withTenant, type Db } from './db.js';
import { getSession, type Role, type Session } from './platform/core.js';

export class HttpError extends Error {
  constructor(public status: number, public code: string, message: string) { super(message); }
}
export const notFound = () => new HttpError(404, 'not_found', 'Not found.');
export const forbidden = (m = 'You do not have permission to do that.') => new HttpError(403, 'forbidden', m);
export const invalid = (m: string) => new HttpError(400, 'invalid', m);

export const COOKIE = config.prod ? '__Host-crm' : 'crm';
export const cookieOptions = { httpOnly: true, secure: config.prod, sameSite: 'lax' as const, path: '/', maxAge: 14 * 86400_000 };
export function sessionToken(req: Request): string | null {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === COOKIE) return part.slice(i + 1).trim();
  }
  return null;
}
/** Who is calling. One IPv6 customer holds a whole /64, so that counts as one address. */
export function address(req: Request): string {
  const ip = (req.ip ?? '').replace(/^::ffff:(?=\d+\.)/, '');
  if (!ip.includes(':')) return ip;
  const [head = '', tail = ''] = ip.split('::');
  const h = head.split(':').filter(Boolean), rest = tail.split(':').filter(Boolean);
  return [...h, ...Array(Math.max(0, 8 - h.length - rest.length)).fill('0'), ...rest].slice(0, 4).join(':');
}
/** Browser writes must come from our own page (CSRF). */
export function requireSameOrigin(req: Request, _res: Response, next: NextFunction) {
  const safe = ['GET', 'HEAD', 'OPTIONS'].includes(req.method);
  next(safe || req.headers.origin === new URL(config.publicUrl).origin ? undefined : new HttpError(403, 'bad_origin', 'Request blocked.'));
}

const RANK: Record<Role, number> = { rep: 1, manager: 2, owner: 3 };
export const atLeast = (have: Role, need: Role) => RANK[have] >= RANK[need];

export type Ctx = Session & {
  db: Db;
  req: Request;
  params: Record<string, string>;
  body<T>(schema: ZodType<T>): T;
  query<T>(schema: ZodType<T>): T;
  /** Send a download instead of JSON. A Buffer goes out in pieces as the client reads, so a slow reader is visible (see routes/data.ts). */
  file(name: string, type: string, content: string | Buffer): void;
  /** Send a picture instead of JSON, shown in the page (not downloaded). JPEG unless said otherwise; only PNG and JPEG are allowed. */
  image(bytes: Buffer, type?: ImageType): void;
  /** What the route's `outside` step returned (see `api`). */
  prepared: unknown;
};
export type ImageType = 'image/jpeg' | 'image/png';
const IMAGE_TYPES: readonly string[] = ['image/jpeg', 'image/png'];
type Handler = (c: Ctx) => Promise<unknown>;
/** Runs after the sign-in and role checks but before the database transaction: the place for a call to another service. */
type Outside = (c: Session & { req: Request; params: Record<string, string>; body<T>(schema: ZodType<T>): T }) => Promise<unknown>;
export type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';

/** Every signed-in route. The isolation and permission tests walk this list, so nothing can be added untested. */
export const routeRegistry: { method: Method; path: string; role: Role }[] = [];

export function parse<T>(schema: ZodType<T>, data: unknown): T {
  const r = schema.safeParse(data ?? {});
  if (r.success) return r.data;
  const i = r.error.issues[0];
  throw invalid(`${i?.path.join('.') || 'input'}: ${i?.message ?? 'invalid'}`);
}

/** A few requests at a time per dealership; the rest wait their turn, so one can never hold every database connection. */
const AT_ONCE = 4, MAX_WAITING = 100;
const lanes = new Map<string, { busy: number; waiting: (() => void)[] }>();
async function inLane<T>(tenantId: string, fn: () => Promise<T>): Promise<T> {
  let l = lanes.get(tenantId);
  if (!l) lanes.set(tenantId, (l = { busy: 0, waiting: [] }));
  if (l.busy < AT_ONCE) l.busy++;
  else if (l.waiting.length >= MAX_WAITING) throw new HttpError(429, 'busy', 'Too much is happening at once. Please try again in a moment.');
  else await new Promise<void>((ok) => l.waiting.push(ok)); // the one finishing hands over its place
  try { return await fn(); } finally {
    const next = l.waiting.shift();
    if (next) next(); else if (--l.busy === 0) lanes.delete(tenantId);
  }
}

type Entry = { method: Method; path: string; role: Role; fn: Handler; outside?: Outside };
/** Every route by `method path`, so the AI assistant (routes/mcp.ts) goes through exactly the same checks as the pages. */
const entries = new Map<string, Entry>();
type Sent = { out: unknown; file?: { name: string; type: string; content: string | Buffer }; image?: { bytes: Buffer; type: string } };

/** The checks and the transaction every route gets, for a caller who is already known. */
async function execute(e: Entry, session: Session, req: Request, params: Record<string, string>, rawBody: unknown, rawQuery: unknown): Promise<Sent> {
  if (!atLeast(session.user.role, e.role)) throw forbidden();
  if (session.support && e.method !== 'get') throw forbidden('Support access can only look, not change.');
  if (e.method !== 'get') writes.hit(session.user.id);
  for (const v of Object.values(params)) if (!z.uuid().safeParse(v).success) throw notFound();
  const body = <T>(s: ZodType<T>) => parse(s, rawBody);
  const prepared = e.outside ? await e.outside({ ...session, req, params, body }) : undefined;
  const sent: NonNullable<Sent['file']>[] = [], images: NonNullable<Sent['image']>[] = [];
  const out = await inLane(session.tenant.id, () => withTenant(session.tenant.id, (db) => e.fn({
    ...session, db, req, params, prepared,
    body, query: (s) => parse(s, rawQuery),
    file: (name, type, content) => void sent.push({ name, type, content }),
    image: (bytes, type = 'image/jpeg') => {
      if (!IMAGE_TYPES.includes(type)) throw new Error('only PNG and JPEG pictures are served');
      images.push({ bytes, type });
    },
  })));
  return { out, file: sent[0], image: images[0] };
}

/**
 * Runs a registered route for a caller who signed in another way (a personal key),
 * with the same role, support, rate and id checks and the same locked
 * transaction. JSON answers only: downloads and pictures are refused.
 */
export async function callRoute(session: Session, req: Request, method: Method, path: string, o: { params?: Record<string, string>; body?: unknown; query?: Record<string, string> } = {}): Promise<unknown> {
  const e = entries.get(`${method} ${path}`);
  if (!e) throw new Error(`no route ${method} ${path}`);
  const r = await execute(e, session, req, o.params ?? {}, o.body ?? {}, o.query ?? {});
  if (r.file || r.image) throw new HttpError(400, 'not_here', 'That can only be opened in the CRM itself.');
  return r.out ?? { ok: true };
}

/**
 * Router for signed-in JSON routes. `c.db` is a transaction locked to the
 * caller's dealership; the return value is sent after it commits. Path
 * parameters are always uuids. Agency support sessions may only read.
 */
export function api(base: string) {
  const router = Router();
  const add = (method: Method) => (path: string, role: Role, fn: Handler, outside?: Outside) => {
    const full = `/api${base}${path === '/' ? '' : path}`, entry: Entry = { method, path: full, role, fn, outside };
    routeRegistry.push({ method, path: full, role });
    entries.set(`${method} ${full}`, entry);
    router[method](path, async (req: Request, res: Response) => {
      const token = sessionToken(req);
      const session = token ? await getSession(token) : null;
      if (!session) throw new HttpError(401, 'signed_out', 'Please sign in.');
      // Tabs share one sign-in. A page still showing another dealership must not read or save here.
      const shown = req.get('x-dealership') ?? req.query.dealership;
      if (shown !== undefined && shown !== session.tenant.id) throw new HttpError(409, 'other_dealership', 'You switched account in another tab, so nothing was saved here. Reload this page.');
      const { out, file: f, image: img } = await execute(entry, session, req, req.params as Record<string, string>, req.body, req.query);
      if (img) res.set({ 'Content-Type': img.type, 'Cache-Control': 'private, max-age=600', 'Content-Disposition': 'inline' }).send(img.bytes);
      else if (f) {
        res.set({ 'Content-Type': `${f.type}; charset=utf-8`, 'Content-Disposition': `attachment; filename="${f.name.replace(/[^\w.-]/g, '_')}"` });
        if (typeof f.content === 'string') res.send(f.content);
        else await sendPieces(res, f.content);
      }
      else res.json(out ?? { ok: true });
    });
  };
  return { router, get: add('get'), post: add('post'), put: add('put'), patch: add('patch'), delete: add('delete') };
}

const PIECE = 64 * 1024;
/** Writes a big buffer 64 KB at a time, waiting for the client each time, without copying it. */
async function sendPieces(res: Response, buf: Buffer) {
  res.set('Content-Length', String(buf.length));
  res.flushHeaders();
  const pieces = function* () { for (let at = 0; at < buf.length; at += PIECE) yield buf.subarray(at, at + PIECE); };
  try { await pipeline(Readable.from(pieces(), { objectMode: false }), res); } catch { res.destroy(); } // the client went away: nothing more to say
}

/** More than anyone does by hand; stops one login filling the database. */
const writes = limiter(240, 60_000);
/** Fixed-window limiter; one process, so memory is enough. */
export function limiter(max: number, windowMs: number) {
  const hits = new Map<string, { n: number; until: number }>();
  setInterval(() => { const t = Date.now(); for (const [k, v] of hits) if (v.until < t) hits.delete(k); }, windowMs).unref();
  return {
    hit(key: string) {
      const t = Date.now(), h = hits.get(key);
      if (!h || h.until < t) return void hits.set(key, { n: 1, until: t + windowMs });
      if (++h.n > max) throw new HttpError(429, 'slow_down', 'Too many attempts. Please wait a few minutes.');
    },
    clear: (key: string) => void hits.delete(key),
  };
}

export function errorHandler(err: unknown, _req: Request, res: Response, _next: NextFunction) {
  if (res.headersSent) return void res.end();
  if (err instanceof HttpError) return void res.status(err.status).json({ error: err.code, message: err.message });
  const e = err as { status?: number; code?: string };
  // Foreign key: includes any attempt to point at another dealership's record.
  if (e.code === '23503') return void res.status(400).json({ error: 'invalid', message: 'That item does not exist.' });
  if (e.code === '22P02' || e.code === '23514' || e.code === '22003' || e.code === '22021' || e.code === '22008') return void res.status(400).json({ error: 'invalid', message: 'That value is not allowed.' });
  if (e.code === '23505') return void res.status(409).json({ error: 'exists', message: 'That already exists. Please refresh and try again.' });
  if (e.code === '40P01' || e.code === '40001') return void res.status(409).json({ error: 'busy', message: 'Someone changed that at the same moment. Please try again.' });
  if (e.status && e.status >= 400 && e.status < 500) return void res.status(e.status).json({ error: 'bad_request', message: 'Bad request.' });
  // Never the whole error: a database error's `detail` can carry the values it was given (an email, a name).
  console.error('[crm] unhandled', e.code ?? '', (err as Error)?.stack ?? String(err).slice(0, 200));
  res.status(500).json({ error: 'internal', message: 'Something went wrong. Please try again.' });
}
