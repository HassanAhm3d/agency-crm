/*
 * Personal AI keys: each person's own AI assistant works in the CRM as that
 * person (POST /mcp). A key is checked on every call against the person, their
 * place in the account and the account itself, so switching someone off,
 * suspending the account or the key's expiry ends it at once. Only the sha256
 * of a key is stored; the key itself is shown once, when it is made.
 */
import { sha256, newToken } from '../crypto.js';
import { withPlatform, type Db } from '../db.js';
import { HttpError, atLeast, notFound } from '../http.js';
import { platformAudit, type Session } from './core.js';
import { begin } from './team.js';

export const KEY_PREFIX = 'cck_';
export const KEY_DAYS = 365, MAX_PER_PERSON = 5;
const SHAPE = /^cck_[A-Za-z0-9_-]{43}$/;

export type ClaudeKeyRow = { id: string; name: string; hint: string; user_id: string; user_name: string; expires_at: Date; last_used_at: Date | null; revoked_at: Date | null; created_at: Date };
const COLS = `k.id, k.name, k.hint, k.user_id, u.name AS user_name, k.expires_at, k.last_used_at, k.revoked_at, k.created_at`;

/** The person a key acts for, or null when it is not a working key. Marks it used, at most once a minute. */
export async function sessionForClaudeKey(key: string): Promise<(Session & { keyId: string }) | null> {
  if (!SHAPE.test(key)) return null;
  const r = await withPlatform(async (db) => {
    const found = await db.one(
      `SELECT k.id AS key_id, coalesce(k.last_used_at > now() - interval '1 minute', false) AS fresh, u.id AS uid, u.name AS uname, u.email, m.role,
         t.id AS tid, t.name AS tname, t.timezone, t.city, t.mailing_address, t.is_demo
       FROM claude_keys k JOIN users u ON u.id = k.user_id AND u.disabled_at IS NULL
       JOIN memberships m ON m.user_id = k.user_id AND m.tenant_id = k.tenant_id AND m.disabled_at IS NULL
       JOIN tenants t ON t.id = k.tenant_id AND t.status = 'active'
       WHERE k.key_hash = $1 AND k.revoked_at IS NULL AND k.expires_at > now()`, [sha256(key)]);
    // Written at most once a minute, so parallel calls on one key never queue behind a row lock.
    if (found && !found.fresh) await db.query(`UPDATE claude_keys SET last_used_at = now() WHERE id = $1 AND (last_used_at IS NULL OR last_used_at < now() - interval '1 minute')`, [found.key_id]);
    return found;
  });
  if (!r) return null;
  return {
    keyId: r.key_id,
    user: { id: r.uid, name: r.uname, email: r.email, role: r.role },
    tenant: { id: r.tid, name: r.tname, timezone: r.timezone, city: r.city, mailing_address: r.mailing_address, is_demo: r.is_demo },
    support: null,
  };
}

/** Your own keys; an owner also sees everyone else's in the account. */
export const listClaudeKeys = (tenantId: string, userId: string) => withPlatform(async (db) => {
  const role = await begin(db, tenantId, userId, 'rep');
  return (await db.query<ClaudeKeyRow>(
    `SELECT ${COLS} FROM claude_keys k JOIN users u ON u.id = k.user_id
     WHERE k.tenant_id = $1 AND ($3 OR k.user_id = $2) ORDER BY k.revoked_at IS NOT NULL, k.expires_at < now(), k.created_at DESC LIMIT 200`,
    [tenantId, userId, atLeast(role, 'owner')])).rows;
});

export const createClaudeKey = (tenantId: string, userId: string, name: string) => withPlatform(async (db) => {
  await begin(db, tenantId, userId, 'rep');
  await db.query(`SELECT pg_advisory_xact_lock(hashtextextended('claude-keys:' || $1 || $2, 0))`, [tenantId, userId]);
  const live = (await db.one(`SELECT count(*)::int AS n FROM claude_keys WHERE tenant_id = $1 AND user_id = $2 AND revoked_at IS NULL AND expires_at > now()`, [tenantId, userId]))!.n;
  if (live >= MAX_PER_PERSON) throw new HttpError(409, 'conflict', `You already have ${MAX_PER_PERSON} Claude keys. Turn off one you no longer use.`);
  const key = `${KEY_PREFIX}${newToken()}`;
  const row = (await db.one<{ id: string }>(
    `INSERT INTO claude_keys (tenant_id, user_id, name, key_hash, hint, expires_at) VALUES ($1, $2, $3, $4, $5, now() + make_interval(days => $6)) RETURNING id`,
    [tenantId, userId, name, sha256(key), key.slice(-4), KEY_DAYS]))!;
  await platformAudit(db, tenantId, userId, 'claude_key_created', row.id);
  return { key, row: (await db.one<ClaudeKeyRow>(`SELECT ${COLS} FROM claude_keys k JOIN users u ON u.id = k.user_id WHERE k.id = $1`, [row.id]))! };
});

/** Your own key, or anyone's when you are an owner. */
export const revokeClaudeKey = (tenantId: string, userId: string, keyId: string) => withPlatform(async (db) => {
  const role = await begin(db, tenantId, userId, 'rep');
  const k = await db.one(`SELECT user_id, revoked_at FROM claude_keys WHERE id = $1 AND tenant_id = $2 FOR UPDATE`, [keyId, tenantId]);
  if (!k || (k.user_id !== userId && !atLeast(role, 'owner'))) throw notFound();
  if (k.revoked_at) return;
  await db.query(`UPDATE claude_keys SET revoked_at = now() WHERE id = $1`, [keyId]);
  await platformAudit(db, tenantId, userId, 'claude_key_revoked', keyId);
});

/** A changed or reset password, "sign out everywhere", or losing access ends the person's keys too. */
export const endClaudeKeys = (db: Db, userId: string, tenantId?: string) => db.query(
  `UPDATE claude_keys SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL AND ($2::uuid IS NULL OR tenant_id = $2)`, [userId, tenantId ?? null]);
