// Machine route: authenticates by API key, no cookie.
/*
 * Website forms, sent by the website's own server:
 *   POST /api/intake/lead   X-Api-Key: <key>   Content-Type: application/json
 *   { name, email?, phone?, city?, interest?, message?, page?, idempotency_key?, consent?: { channels, wording } }
 * A key only ever adds leads. The answer is the same for a new person, a known
 * one and a repeat, so it never says who is already a client. Nothing here
 * may log the body, the key, or a database error's text (it quotes the row).
 */
import { Router, type Request } from 'express';
import { z } from 'zod';
import { sha256 } from '../crypto.js';
import { withTenant } from '../db.js';
import { createLead, normalizePhone, type Channel } from '../domain/leads.js';
import { HttpError, address, limiter, parse } from '../http.js';
import { tenantForApiKey } from '../platform/core.js';

const MIN = 60_000, LOCK_MIN = 15, BAD_KEYS = 10;
const perIp = limiter(120, MIN), perKey = limiter(30, MIN), perKeyDay = limiter(1000, 1440 * MIN);

/** Counts distinct things per address; `full` once there have been BAD_KEYS of them. */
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
async function authenticate(req: Request): Promise<{ id: string; tenant_id: string }> {
  const ip = address(req), key = req.get('x-api-key')?.trim() ?? '';
  perIp.hit(ip);
  const hash = sha256(key);
  // Repeated wrong keys lock the address, or only that key.
  const locked = () => badCount(ip) >= BAD_KEYS || badCount(`${ip} ${hash}`) >= BAD_KEYS;
  const stop = () => new HttpError(429, 'locked', `Too many wrong keys. Wait ${LOCK_MIN} minutes, then check the key.`);
  if (locked()) throw stop();
  const found = key && key.length <= 200 ? await tenantForApiKey(key) : null;
  if (found) return found;
  badCount(ip, hash);
  badCount(`${ip} ${hash}`, String(badCount(`${ip} ${hash}`)));
  if (locked()) console.warn(`[intake] locked out ${ip} for ${LOCK_MIN} min after repeated wrong keys`);
  throw new HttpError(401, 'bad_key', 'This key is not valid.'); // wrong, revoked, missing or suspended: one answer
}

// Postgres refuses NUL and broken surrogate pairs; the other control characters are noise.
const clean = (s: string) => s.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f]|\p{Surrogate}/gu, '').trim();
const text = (max: number) => z.string().transform(clean).pipe(z.string().max(max));
const line = (max: number) => z.string().transform((s) => clean(s).replace(/\s+/g, ' ')).pipe(z.string().max(max));
/** Forms send '' or null for a box left empty. */
const optional = <T extends z.ZodType<string>>(s: T) => z.preprocess((v) => (v === null || (typeof v === 'string' && !v.trim()) ? undefined : v), s.optional());

const Lead = z.object({
  name: line(100).pipe(z.string().min(1, 'is required')),
  email: optional(line(200).pipe(z.email('is not a valid email address'))),
  phone: optional(line(40)),
  city: optional(line(100)),
  interest: optional(line(200)),
  message: optional(text(3500)),
  page: optional(line(500)),
  idempotency_key: optional(line(200)),
  consent: z.object({ channels: z.array(z.enum(['email', 'sms', 'phone'])).max(3), wording: text(2000).pipe(z.string().min(1, 'must be the exact words next to the box')) }).nullish(),
});

const router = Router();
router.use((req, _res, next) => {
  // Browsers add Origin; servers don't. A key inside a web page can be copied by anyone who visits it.
  next(req.headers.origin === undefined ? undefined : new HttpError(403, 'browser_not_allowed',
    'Send leads from your website\'s server, not from the visitor\'s browser. In a browser, anyone could read the key.'));
});
router.post('/lead', async (req, res) => {
  const key = await authenticate(req);
  perKey.hit(key.id);
  perKeyDay.hit(key.id);
  if (!req.is('json')) throw new HttpError(415, 'not_json', 'Send the lead as JSON, with Content-Type: application/json.');
  const { idempotency_key, ...b } = parse(Lead, req.body);
  const phone = normalizePhone(b.phone);
  if (!b.email && !phone) throw new HttpError(400, 'invalid', b.phone ? 'phone: is not a valid phone number, and there is no email.' : 'An email or a phone number is required.');
  // A number we can't read must not lose the lead: staff see it as typed.
  const message = b.phone && !phone ? `${b.message ? `${b.message}\n\n` : ''}Phone as typed: ${b.phone}` : b.message;
  const channels = [...new Set(b.consent?.channels ?? [])].filter((ch: Channel) => (ch === 'email' ? b.email : phone));

  for (let attempt = 1; ; attempt++) {
    try {
      await withTenant(key.tenant_id, (db) => createLead(db, {
        name: b.name, email: b.email, phone, city: b.city, source: 'website', interest: b.interest, message, page: b.page,
        raw: b, idempotencyKey: idempotency_key, inquiry: true,
        express: channels.length ? { channels, wording: b.consent!.wording } : undefined,
      }, null));
      break;
    } catch (e) {
      if (e instanceof HttpError) throw e;
      const code = (e as { code?: string }).code ?? (e as Error).name;
      // The matching contact was erased or merged at this very moment, or a deadlock: nothing was saved, so go again.
      if (attempt < 3 && ['23503', '40001', '40P01'].includes(code)) continue;
      console.error(`[intake] lead not saved: ${code} (key ${key.id})`);
      throw new HttpError(500, 'internal', 'The lead was not saved. Please send it again.');
    }
  }
  res.json({ ok: true });
});
export default router;
