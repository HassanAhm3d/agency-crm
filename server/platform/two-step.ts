/*
 * Optional two-step sign-in: after the password, a 6-digit code from an
 * authenticator app (or a one-time recovery code). Off until the person turns it on.
 * Platform tables only, so it lives here.
 */
import { sha256, verifyPassword } from '../crypto.js';
import { withPlatform, type Db } from '../db.js';
import { HttpError, notFound } from '../http.js';
import { base32, looksLikeRecovery, matchStep, newRecoveryCode, newSecret, otpauthUri, recoveryHash, seal, unseal } from '../totp.js';
import { TICKET_TRIES, openSession, passwordMark, platformAudit } from './core.js';
import { endClaudeKeys } from './claude-keys.js';

export const RECOVERY_CODES = 10;
const badCode = () => new HttpError(400, 'bad_code', 'That code is not right. Use the newest code in your app, or a recovery code.');
const conflict = (m: string) => new HttpError(409, 'conflict', m);

export const status = (userId: string) => withPlatform(async (db) => {
  const u = await db.one(
    `SELECT totp_enabled_at, (SELECT count(*)::int FROM recovery_codes WHERE user_id = u.id AND used_at IS NULL) AS left FROM users u WHERE id = $1`, [userId]);
  return { enabled: !!u?.totp_enabled_at, since: (u?.totp_enabled_at ?? null) as Date | null, recovery_left: u?.totp_enabled_at ? (u.left as number) : 0 };
});

/** Makes a new secret, not yet in use: it counts only once a code from it is typed back (confirm). */
export const start = (userId: string) => withPlatform(async (db) => {
  const u = await db.one(`SELECT email, totp_enabled_at FROM users WHERE id = $1 FOR UPDATE`, [userId]);
  if (!u) throw notFound();
  if (u.totp_enabled_at) throw conflict('Two-step sign-in is already on.');
  const secret = newSecret();
  await db.query(`UPDATE users SET totp_secret = $2, totp_last_step = NULL WHERE id = $1`, [userId, seal(secret, userId)]);
  return { secret: base32(secret), uri: otpauthUri(secret, u.email) };
});

async function freshRecoveryCodes(db: Db, userId: string) {
  await db.query(`DELETE FROM recovery_codes WHERE user_id = $1`, [userId]);
  const codes = Array.from({ length: RECOVERY_CODES }, newRecoveryCode);
  await db.query(`INSERT INTO recovery_codes (user_id, code_hash) SELECT $1, unnest($2::text[])`, [userId, codes.map((c) => recoveryHash(c, userId))]);
  return codes;
}

/** The first code from the app turns it on. Other sessions end: they were opened without a code. */
export const confirm = (tenantId: string, userId: string, code: string, keepSession: string) => withPlatform(async (db) => {
  const u = await db.one(`SELECT totp_secret, totp_enabled_at FROM users WHERE id = $1 FOR UPDATE`, [userId]);
  if (!u) throw notFound();
  if (u.totp_enabled_at) throw conflict('Two-step sign-in is already on.');
  const secret = u.totp_secret ? unseal(u.totp_secret, userId) : null;
  if (!secret) throw conflict('Start again: press "Turn on two-step sign-in".');
  const step = matchStep(secret, code, null);
  if (step === null) throw badCode();
  await db.query(`UPDATE users SET totp_enabled_at = now(), totp_last_step = $2 WHERE id = $1`, [userId, step]);
  const codes = await freshRecoveryCodes(db, userId);
  await db.query(`DELETE FROM sessions WHERE user_id = $1 AND token_hash <> $2`, [userId, sha256(keepSession)]);
  await db.query(`DELETE FROM sign_in_tickets WHERE user_id = $1`, [userId]);
  await endClaudeKeys(db, userId); // made before the code was asked for
  await platformAudit(db, tenantId, userId, 'two_step_on', userId);
  return { codes };
});

/**
 * Checks a code from the app, or a recovery code, and uses it up. Holds the
 * person's row, so the same code cannot be used twice at the same moment.
 */
export async function useCode(db: Db, userId: string, typed: string): Promise<'app' | 'recovery' | null> {
  const u = await db.one(`SELECT totp_secret, totp_enabled_at, totp_last_step FROM users WHERE id = $1 FOR UPDATE`, [userId]);
  if (!u?.totp_enabled_at) return null;
  if (looksLikeRecovery(typed)) {
    const r = await db.query(`UPDATE recovery_codes SET used_at = now() WHERE user_id = $1 AND code_hash = $2 AND used_at IS NULL`, [userId, recoveryHash(typed, userId)]);
    return r.rowCount ? 'recovery' : null;
  }
  const secret = unseal(u.totp_secret, userId);
  if (!secret) return null; // no usable secret: only a recovery code works
  const step = matchStep(secret, typed, u.totp_last_step === null ? null : Number(u.totp_last_step));
  if (step === null) return null;
  await db.query(`UPDATE users SET totp_last_step = $2 WHERE id = $1`, [userId, step]);
  return 'app';
}

async function clear(db: Db, userId: string) {
  await db.query(`UPDATE users SET totp_secret = NULL, totp_enabled_at = NULL, totp_last_step = NULL WHERE id = $1`, [userId]);
  await db.query(`DELETE FROM recovery_codes WHERE user_id = $1`, [userId]);
  await db.query(`DELETE FROM sign_in_tickets WHERE user_id = $1`, [userId]);
}

/** Needs the password AND a code (or a recovery code), so a borrowed signed-in laptop is not enough. */
export async function turnOff(tenantId: string, userId: string, password: string, code: string) {
  const u = await withPlatform((db) => db.one(`SELECT password_hash, totp_enabled_at FROM users WHERE id = $1`, [userId]));
  if (!u) throw notFound();
  if (!u.totp_enabled_at) return;
  if (!(await verifyPassword(password, u.password_hash))) throw new HttpError(400, 'bad_password', 'That is not your current password.');
  // A wrong code is answered after the transaction ends, so nothing it did needs undoing.
  const ok = await withPlatform(async (db) => {
    if (!(await useCode(db, userId, code))) return false;
    await clear(db, userId);
    await platformAudit(db, tenantId, userId, 'two_step_off', userId);
    return true;
  });
  if (!ok) throw badCode();
}

/** New recovery codes replace the old ones. Needs a current code. */
export async function replaceRecoveryCodes(tenantId: string, userId: string, code: string) {
  const codes = await withPlatform(async (db) => {
    if (!(await useCode(db, userId, code))) return null;
    const fresh = await freshRecoveryCodes(db, userId);
    await platformAudit(db, tenantId, userId, 'recovery_codes_replaced', userId);
    return fresh;
  });
  if (!codes) throw badCode();
  return { codes };
}

/** Whose ticket this is (lower-case email), for the per-person limit. Null if it is not live. */
export const ticketEmail = (ticket: string) => withPlatform(async (db) =>
  ((await db.one(`SELECT lower(u.email) AS email FROM sign_in_tickets k JOIN users u ON u.id = k.user_id WHERE k.token_hash = $1 AND k.expires_at > now()`, [sha256(ticket)]))?.email as string | undefined) ?? null);

/**
 * The second step of signing in. A wrong code counts against the ticket,
 * and the try is saved even though the answer is "no".
 */
export async function useTicket(ticket: string, code: string): Promise<{ session: string; email: string } | { error: 'gone' | 'bad_code' }> {
  return withPlatform(async (db) => {
    const t = await db.one(
      `SELECT k.id, k.user_id, k.tenant_id, k.support_reason, k.password_mark, k.tries, u.email, u.password_hash, u.is_staff, u.disabled_at, u.totp_enabled_at
       FROM sign_in_tickets k JOIN users u ON u.id = k.user_id WHERE k.token_hash = $1 AND k.expires_at > now() FOR UPDATE OF k`, [sha256(ticket)]);
    if (!t) return { error: 'gone' as const };
    if (t.disabled_at || !t.totp_enabled_at || t.password_mark !== passwordMark(t.password_hash) || t.tries >= TICKET_TRIES) {
      await db.query(`DELETE FROM sign_in_tickets WHERE id = $1`, [t.id]);
      return { error: 'gone' as const };
    }
    if (!(await useCode(db, t.user_id, code))) {
      const r = await db.one(`UPDATE sign_in_tickets SET tries = tries + 1 WHERE id = $1 RETURNING tries`, [t.id]);
      if (r!.tries >= TICKET_TRIES) await db.query(`DELETE FROM sign_in_tickets WHERE id = $1`, [t.id]);
      return { error: 'bad_code' as const };
    }
    await db.query(`DELETE FROM sign_in_tickets WHERE id = $1`, [t.id]);
    // Access is checked again now: it may have ended in the minutes since the password.
    const allowed = await db.one(
      t.support_reason
        ? `SELECT 1 AS ok FROM tenants WHERE id = $1 AND status = 'active' AND $2::boolean`
        : `SELECT 1 AS ok FROM memberships m JOIN tenants t ON t.id = m.tenant_id AND t.status = 'active' WHERE m.tenant_id = $1 AND m.user_id = $2 AND m.disabled_at IS NULL`,
      t.support_reason ? [t.tenant_id, t.is_staff] : [t.tenant_id, t.user_id]);
    if (!allowed) return { error: 'gone' as const };
    return { session: await openSession(db, t.user_id, t.tenant_id, t.support_reason), email: t.email as string };
  });
}

/** Agency admin only: for someone who lost their phone and their recovery codes. */
export const agencyTurnOff = (userId: string) => withPlatform(async (db) => {
  const u = await db.one(`SELECT totp_enabled_at, totp_secret FROM users WHERE id = $1 FOR UPDATE`, [userId]);
  if (!u) throw notFound();
  if (!u.totp_enabled_at && !u.totp_secret) return false;
  await clear(db, userId);
  const { rows } = await db.query<{ tenant_id: string }>(`SELECT tenant_id FROM memberships WHERE user_id = $1`, [userId]);
  for (const m of rows) await platformAudit(db, m.tenant_id, 'agency', 'two_step_off', userId);
  return !!u.totp_enabled_at;
});
