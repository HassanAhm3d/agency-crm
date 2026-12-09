/*
 * Logins, sessions, single-use links, intake keys. Platform tables have no
 * row-level security, so only files in server/platform/ may query them, and
 * every function takes the dealership explicitly.
 */
import { withPlatform, type Db } from '../db.js';
import { hashPassword, newToken, sha256, verifyPassword } from '../crypto.js';
import { endClaudeKeys } from './claude-keys.js';

export type Role = 'owner' | 'manager' | 'rep';
export type Tenant = { id: string; name: string; timezone: string; city: string | null; mailing_address: string | null; is_demo: boolean };
export type SessionUser = { id: string; name: string; email: string; role: Role };
export type Session = { user: SessionUser; tenant: Tenant; support: string | null };
export type Member = { id: string; name: string; email: string; role: Role; active: boolean };

const DAYS = 14;
const DUMMY = hashPassword('timing-equaliser');
export const PASSWORD_MIN = 10;

export async function openSession(db: Db, userId: string, tenantId: string, support: string | null = null) {
  const token = newToken();
  await db.query(
    `INSERT INTO sessions (token_hash, user_id, tenant_id, support_reason, expires_at)
     VALUES ($1, $2, $3, $4, now() + CASE WHEN $4::text IS NULL THEN make_interval(days => $5) ELSE interval '1 hour' END)`,
    [sha256(token), userId, tenantId, support, DAYS]);
  if (support === null) await db.query(`UPDATE memberships SET last_used_at = now() WHERE tenant_id = $1 AND user_id = $2`, [tenantId, userId]);
  return token;
}
const ACTIVE = `JOIN tenants t ON t.id = m.tenant_id AND t.status = 'active' WHERE m.disabled_at IS NULL`;

/** With two-step sign-in on, the right password gives a ticket for the code step instead of a session. */
export type SignIn = { session: string } | { ticket: string };

export async function login(email: string, password: string): Promise<SignIn | null> {
  const u = await withPlatform((db) => db.one(`SELECT id, password_hash FROM users WHERE lower(email) = lower($1) AND disabled_at IS NULL`, [email]));
  const ok = await verifyPassword(password, u?.password_hash ?? (await DUMMY)); // same cost for unknown emails
  if (!u || !ok) return null;
  return withPlatform(async (db) => {
    // The password may have been changed while we checked it. Holding the row makes a change wait, and then end this session too.
    const now = await db.one(`SELECT totp_enabled_at FROM users WHERE id = $1 AND password_hash = $2 AND disabled_at IS NULL FOR SHARE`, [u.id, u.password_hash]);
    if (!now) return null;
    await db.query(`DELETE FROM sessions WHERE expires_at < now()`);
    const m = await db.one(`SELECT m.tenant_id FROM memberships m ${ACTIVE} AND m.user_id = $1 ORDER BY m.last_used_at DESC NULLS LAST, m.created_at LIMIT 1`, [u.id]);
    if (!m) return null;
    if (now.totp_enabled_at) return { ticket: await makeTicket(db, u.id, m.tenant_id, null) };
    return { session: await openSession(db, u.id, m.tenant_id) };
  });
}

// ── Two-step sign-in: the ticket between the password and the code ───────────
export const TICKET_MINUTES = 5, TICKET_TRIES = 5;
/** Changes whenever the password does, so a ticket from before a password change is dead. */
export const passwordMark = (passwordHash: string) => sha256(`ticket:${passwordHash}`);
export async function makeTicket(db: Db, userId: string, tenantId: string, support: string | null): Promise<string> {
  const token = newToken();
  const u = await db.one(`SELECT password_hash FROM users WHERE id = $1`, [userId]);
  await db.query(`DELETE FROM sign_in_tickets WHERE expires_at < now()`);
  await db.query(
    `INSERT INTO sign_in_tickets (token_hash, user_id, tenant_id, support_reason, password_mark, expires_at)
     VALUES ($1, $2, $3, $4, $5, now() + make_interval(mins => $6))`, [sha256(token), userId, tenantId, support, passwordMark(u!.password_hash), TICKET_MINUTES]);
  return token;
}
const twoStepOn = async (db: Db, userId: string) => !!(await db.one(`SELECT 1 AS yes FROM users WHERE id = $1 AND totp_enabled_at IS NOT NULL`, [userId]));

/** Checked on every request, so disabling someone takes effect immediately. */
export async function getSession(token: string): Promise<Session | null> {
  const r = await withPlatform((db) => db.one(
    `SELECT u.id uid, u.name uname, u.email, m.role, s.support_reason, t.id, t.name, t.timezone, t.city, t.mailing_address, t.is_demo
     FROM sessions s JOIN users u ON u.id = s.user_id AND u.disabled_at IS NULL
     JOIN tenants t ON t.id = s.tenant_id AND t.status = 'active'
     LEFT JOIN memberships m ON m.user_id = u.id AND m.tenant_id = t.id AND m.disabled_at IS NULL
     WHERE s.token_hash = $1 AND s.expires_at > now()
       AND (CASE WHEN s.support_reason IS NULL THEN m.role IS NOT NULL ELSE u.is_staff END)`, [sha256(token)]));
  if (!r) return null;
  return {
    user: { id: r.uid, name: r.uname, email: r.email, role: r.support_reason ? 'manager' : r.role },
    tenant: { id: r.id, name: r.name, timezone: r.timezone, city: r.city, mailing_address: r.mailing_address, is_demo: r.is_demo },
    support: r.support_reason,
  };
}
export const endSession = (token: string) => withPlatform((db) => db.query(`DELETE FROM sessions WHERE token_hash = $1`, [sha256(token)]));

export const dealershipsOf = (userId: string) => withPlatform(async (db) =>
  (await db.query<{ id: string; name: string }>(`SELECT t.id, t.name FROM memberships m ${ACTIVE} AND m.user_id = $1 ORDER BY t.name`, [userId])).rows);
export const switchDealership = (userId: string, tenantId: string) => withPlatform(async (db) =>
  (await db.one(`SELECT 1 AS ok FROM memberships m ${ACTIVE} AND m.user_id = $1 AND m.tenant_id = $2`, [userId, tenantId])) ? openSession(db, userId, tenantId) : null);
export const listMembers = (tenantId: string) => withPlatform(async (db) =>
  (await db.query<Member>(
    `SELECT u.id, u.name, u.email, m.role, (m.disabled_at IS NULL AND u.disabled_at IS NULL) AS active
     FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.tenant_id = $1 ORDER BY u.name`, [tenantId])).rows);

// ── Single-use links ────────────────────────────────────────────────────────
export type LinkKind = 'invite' | 'reset' | 'support';
export type LinkInfo = { kind: LinkKind; dealership: string; email: string; existingAccount: boolean; reason: string | null };
const LIVE = `l.token_hash = $1 AND l.used_at IS NULL AND l.expires_at > now() AND t.status = 'active'`;

export const readLink = (token: string): Promise<LinkInfo | null> => withPlatform(async (db) => {
  const l = await db.one(
    `SELECT l.*, t.name AS dealership, coalesce(u.email, l.email) AS who,
       EXISTS (SELECT 1 FROM users x WHERE lower(x.email) = lower(l.email)) AS known
     FROM auth_links l JOIN tenants t ON t.id = l.tenant_id LEFT JOIN users u ON u.id = l.user_id WHERE ${LIVE}`, [sha256(token)]);
  return l && { kind: l.kind, dealership: l.dealership, email: l.who, existingAccount: l.kind === 'invite' && l.known, reason: l.reason };
});

/**
 * Uses a link and returns a session token. An invite to an address that already
 * has an account needs that account's CURRENT password: otherwise one
 * dealership could take over a person's login at another.
 */
export async function acceptLink(token: string, input: { name?: string; password: string }): Promise<SignIn | { error: 'gone' | 'bad_password' | 'too_short' }> {
  const hash = sha256(token);
  const fresh = await hashPassword(input.password); // slow work outside the transaction
  return withPlatform(async (db) => {
    const l = await db.one(`SELECT l.* FROM auth_links l JOIN tenants t ON t.id = l.tenant_id WHERE ${LIVE} FOR UPDATE OF l`, [hash]);
    if (!l) return { error: 'gone' as const };
    if (l.created_by) {
      // The person who made the link must still be here, with enough say to have made it now.
      const need = l.kind === 'invite' && l.role === 'rep' ? ['owner', 'manager'] : ['owner'];
      const maker = await db.one(
        `SELECT 1 AS ok FROM memberships m JOIN users u ON u.id = m.user_id
         WHERE m.tenant_id = $1 AND m.user_id = $2 AND m.disabled_at IS NULL AND u.disabled_at IS NULL AND m.role = ANY ($3)`, [l.tenant_id, l.created_by, need]);
      if (!maker) return { error: 'gone' as const };
    }
    let userId: string = l.user_id;
    if (l.kind === 'invite') {
      const known = await db.one(`SELECT id, password_hash, disabled_at FROM users WHERE lower(email) = lower($1) FOR SHARE`, [l.email]);
      if (known) {
        if (known.disabled_at || !(await verifyPassword(input.password, known.password_hash))) return { error: 'bad_password' as const };
        userId = known.id;
      } else {
        if (input.password.length < PASSWORD_MIN) return { error: 'too_short' as const };
        userId = (await db.one(`INSERT INTO users (email, name, password_hash) VALUES (lower($1), $2, $3) RETURNING id`, [l.email, input.name?.trim() || l.email, fresh]))!.id;
      }
      await db.query(
        `INSERT INTO memberships (tenant_id, user_id, role) VALUES ($1, $2, $3)
         ON CONFLICT (tenant_id, user_id) DO UPDATE SET role = excluded.role, disabled_at = NULL`, [l.tenant_id, userId, l.role]);
    } else if (l.kind === 'reset') {
      if (input.password.length < PASSWORD_MIN) return { error: 'too_short' as const };
      if (!(await db.one(`SELECT 1 AS ok FROM memberships WHERE tenant_id = $1 AND user_id = $2 AND disabled_at IS NULL`, [l.tenant_id, userId]))) return { error: 'gone' as const };
      await db.query(`UPDATE users SET password_hash = $2 WHERE id = $1`, [userId, fresh]);
      await db.query(`DELETE FROM sessions WHERE user_id = $1`, [userId]);
      await endClaudeKeys(db, userId);
      await db.query(`UPDATE auth_links SET used_at = now() WHERE user_id = $1 AND kind = 'reset' AND used_at IS NULL`, [userId]);
    } else {
      const staff = await db.one(`SELECT password_hash FROM users WHERE id = $1 AND is_staff AND disabled_at IS NULL FOR SHARE`, [userId]);
      if (!staff || !(await verifyPassword(input.password, staff.password_hash))) return { error: 'bad_password' as const };
    }
    await db.query(`UPDATE auth_links SET used_at = now() WHERE id = $1`, [l.id]);
    if (l.kind !== 'support') {
      const member = await db.one(`SELECT 1 AS ok FROM memberships WHERE tenant_id = $1 AND user_id = $2 AND disabled_at IS NULL`, [l.tenant_id, userId]);
      if (!member) return { error: 'gone' as const };
    }
    await platformAudit(db, l.tenant_id, l.kind === 'support' ? 'agency' : userId, `link_used_${l.kind}`, userId, l.kind === 'support' ? { reason: l.reason } : undefined);
    // Two-step on: the link did its job (joined, or changed the password), but signing in still needs the code.
    if (await twoStepOn(db, userId)) return { ticket: await makeTicket(db, userId, l.tenant_id, l.kind === 'support' ? l.reason : null) };
    return { session: await openSession(db, userId, l.tenant_id, l.kind === 'support' ? l.reason : null) };
  });
}

export async function createLink(db: Db, o: { kind: LinkKind; tenantId: string; userId?: string; email?: string; role?: Role; reason?: string; hours: number; createdBy?: string }) {
  const token = newToken();
  const l = await db.one(
    `INSERT INTO auth_links (token_hash, kind, tenant_id, user_id, email, role, reason, expires_at, created_by)
     VALUES ($1, $2, $3, $4, lower($5), $6, $7, now() + make_interval(hours => $8), $9) RETURNING id, expires_at`,
    [sha256(token), o.kind, o.tenantId, o.userId ?? null, o.email ?? null, o.role ?? null, o.reason ?? null, o.hours, o.createdBy && /^[0-9a-f-]{36}$/i.test(o.createdBy) ? o.createdBy : null]); // 'agency' made it: no maker to check
  return { id: l!.id as string, token, expires_at: l!.expires_at as Date };
}

/** Platform actions land in the dealership's own audit log. Never put client details in `detail`. */
export async function platformAudit(db: Db, tenantId: string, actor: string, action: string, target?: string | null, detail?: object) {
  await db.query(`SELECT set_config('app.tenant_id', $1, true)`, [tenantId]);
  await db.query(`INSERT INTO audit_log (actor, action, target, detail) VALUES ($1, $2, $3, $4)`, [actor, action, target ?? null, detail ? JSON.stringify(detail) : null]);
}

export const DEFAULT_STAGES: [string, 'open' | 'won' | 'lost'][] = [
  ['New', 'open'], ['Contacted', 'open'], ['Call booked', 'open'], ['Proposal sent', 'open'], ['Won', 'won'], ['Lost', 'lost'],
];
/** New dealership with its pipeline and an invite link for the first owner. No password passes through us. */
export const createTenant = (o: { name: string; city?: string | null; ownerEmail: string; isDemo?: boolean }) => withPlatform(async (db) => {
  const t = await db.one(`INSERT INTO tenants (name, city, is_demo) VALUES ($1, $2, $3) RETURNING id`, [o.name, o.city ?? null, o.isDemo ?? false]);
  const tenantId = t!.id as string;
  await platformAudit(db, tenantId, 'agency', 'dealership_created', tenantId);
  for (const [i, [name, kind]] of DEFAULT_STAGES.entries()) await db.query(`INSERT INTO stages (name, position, kind) VALUES ($1, $2, $3)`, [name, i, kind]);
  // Adding the AI key must not start agents on a real account: someone there switches them on.
  await db.query(`INSERT INTO agent_settings (agent, enabled) SELECT unnest(ARRAY['lead','reply','followup','manager']), $1`, [o.isDemo ?? false]);
  const link = await createLink(db, { kind: 'invite', tenantId, email: o.ownerEmail, role: 'owner', hours: 72 });
  return { tenantId, inviteToken: link.token };
});

export const tenantForApiKey = (key: string) => withPlatform(async (db) =>
  (await db.one(
    `UPDATE api_keys k SET last_used_at = now() FROM tenants t WHERE k.key_hash = $1 AND k.revoked_at IS NULL
     AND t.id = k.tenant_id AND t.status = 'active' RETURNING k.tenant_id, k.id`, [sha256(key)])) as { tenant_id: string; id: string } | null);
