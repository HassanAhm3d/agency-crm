import { createHmac, timingSafeEqual } from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import { config } from '../config.js';
import { z } from 'zod';
import { CITIES } from '../cities.js';
import { COOKIE, HttpError, address, api, cookieOptions, invalid, limiter, notFound, parse, sessionToken } from '../http.js';
import { PASSWORD_MIN, acceptLink, dealershipsOf, endSession, getSession, listMembers, login, readLink, switchDealership } from '../platform/core.js';
import { ticketEmail, useTicket } from '../platform/two-step.js';
import { weakPassword } from '../passwords.js';

/** Sign-in, links, switching. No dealership transaction here; attempts are rate limited. */
export const authRouter = Router();
const byIp = limiter(40, 15 * 60_000), linkIp = limiter(60, 15 * 60_000);
// Limits per person and address, per person, per address and per link.
const byPair = limiter(8, 15 * 60_000), byEmail = limiter(200, 15 * 60_000);
const viaLink = limiter(8, 60 * 60_000); // passwords tried through invites
const gone = () => new HttpError(404, 'gone', 'This link has expired or was already used.');

/*
 * A browser that has signed in as this person before gets a signed mark (a
 * cookie), which the per-email limit takes into account.
 */
const DEVICE = config.prod ? '__Host-crm-dev' : 'crm-dev';
let deviceKey: Buffer | null = null;
const mark = (who: string) => {
  deviceKey ??= createHmac('sha256', 'crm device mark').update(config.platformDbUrl).digest();
  return createHmac('sha256', deviceKey).update(who).digest('base64url');
};
function markedFor(req: Request, who: string) {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === DEVICE) {
      const got = Buffer.from(part.slice(i + 1).trim()), want = Buffer.from(mark(who));
      if (got.length === want.length && timingSafeEqual(got, want)) return true;
    }
  }
  return false;
}

authRouter.post('/login', async (req, res) => {
  const b = parse(z.object({ email: z.string().trim().min(3).max(200), password: z.string().min(1).max(200) }), req.body);
  byIp.hit(address(req));
  const bad = new HttpError(401, 'bad_login', 'That email and password do not match.');
  if (!/^[\x21-\x7e]+$/.test(b.email)) throw bad; // letters the database folds differently would dodge the limits
  const who = b.email.toLowerCase(), pair = `${who} ${address(req)}`;
  byPair.hit(pair);
  if (!markedFor(req, who)) byEmail.hit(who);
  const r = await login(b.email, b.password);
  if (!r) throw bad;
  byPair.clear(pair);
  // Two-step on: no session yet. The browser is marked only once the code is right too.
  if ('ticket' in r) return void res.json({ step: 'code', ticket: r.ticket });
  await signedIn(req, res, who, r.session);
});

/** The same ending for every way of signing in: the older session goes, the browser is marked, the cookie is set. */
async function signedIn(req: Request, res: Response, who: string, session: string) {
  const before = sessionToken(req);
  if (before) await endSession(before); // signing in again leaves no older session behind
  res.cookie(DEVICE, mark(who), { ...cookieOptions, maxAge: 365 * 86400_000 });
  res.cookie(COOKIE, session, cookieOptions).json({ ok: true });
}

/*
 * The code step. Limited per address, per person and per ticket.
 */
const codeIp = limiter(30, 15 * 60_000), codeUser = limiter(10, 15 * 60_000);
authRouter.post('/login/code', async (req, res) => {
  const b = parse(z.object({ ticket: z.string().min(20).max(100), code: z.string().trim().min(1).max(40) }), req.body);
  codeIp.hit(address(req));
  const gone = new HttpError(401, 'ticket_gone', 'That took too long or had too many tries. Please sign in again.');
  const who = await ticketEmail(b.ticket);
  if (!who) throw gone;
  codeUser.hit(who);
  const r = await useTicket(b.ticket, b.code);
  if ('error' in r) {
    if (r.error === 'gone') throw gone;
    throw new HttpError(401, 'bad_code', 'That code is not right. Use the newest code in your app, or a recovery code.');
  }
  codeUser.clear(who);
  await signedIn(req, res, who, r.session);
});
authRouter.post('/logout', async (req, res) => {
  const t = sessionToken(req);
  if (t) await endSession(t);
  res.clearCookie(COOKIE, { ...cookieOptions, maxAge: undefined }).json({ ok: true });
});
authRouter.post('/switch', async (req, res) => {
  const t = sessionToken(req);
  const s = t ? await getSession(t) : null;
  if (!t || !s || s.support) throw new HttpError(401, 'signed_out', 'Please sign in.');
  const next = await switchDealership(s.user.id, parse(z.object({ tenantId: z.uuid() }), req.body).tenantId);
  if (!next) throw notFound();
  await endSession(t);
  res.cookie(COOKIE, next, cookieOptions).json({ ok: true });
});

// The link page reads the token from the URL fragment and POSTs it, so tokens
// never reach server logs and a mail scanner opening the link changes nothing.
const Token = z.object({ token: z.string().min(20).max(100) });
authRouter.post('/link', async (req, res) => {
  linkIp.hit(address(req));
  const info = await readLink(parse(Token, req.body).token);
  if (!info) throw gone();
  res.json(info);
});
authRouter.post('/link/accept', async (req, res) => {
  linkIp.hit(address(req));
  const b = parse(Token.extend({ name: z.string().trim().max(100).optional(), password: z.string().min(1).max(200) }), req.body);
  const info = await readLink(b.token);
  if (!info) throw gone();
  const checks = info.existingAccount || info.kind === 'support', who = info.email.toLowerCase();
  // A password being chosen here (a new login, or a reset) must not be an easy one. One being checked is left alone.
  if (!checks) { const weak = weakPassword(b.password, info.email); if (weak) throw invalid(weak); }
  if (checks) viaLink.hit(who);
  const r = await acceptLink(b.token, b);
  if ('error' in r) {
    if (r.error === 'gone') throw gone();
    if (r.error === 'too_short') throw invalid(`Use at least ${PASSWORD_MIN} characters.`);
    throw new HttpError(401, 'bad_login', 'That is not the current password for this account.');
  }
  if (checks) viaLink.clear(who);
  // Two-step on: the link did its job, and the code step comes next, exactly as after a password.
  if ('ticket' in r) return void res.json({ step: 'code', ticket: r.ticket });
  res.cookie(COOKIE, r.session, cookieOptions).json({ ok: true });
});

const me = api('/me');
me.get('/', 'rep', async (c) => ({
  user: c.user, tenant: c.tenant, support: c.support,
  members: await listMembers(c.tenant.id),
  dealerships: c.support ? [] : await dealershipsOf(c.user.id),
  stages: (await c.db.query(`SELECT id, name, position, kind FROM stages WHERE archived_at IS NULL ORDER BY position`)).rows,
  cities: CITIES,
}));
export default me.router;
