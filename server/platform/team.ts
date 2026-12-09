/*
 * Who works at a dealership, its details and its website keys.
 *
 * Every function names the dealership and the person acting, and does its check
 * and its change in one transaction. `actor` is a user id (re-checked here, so
 * someone demoted a moment ago is refused) or AGENCY, which only the CLI passes.
 *
 * Lock order, always: dealership row, then one email's login lock, then links,
 * then memberships. acceptLink takes links before memberships too, so they
 * cannot deadlock. NO KEY UPDATE because a request's own dealership transaction
 * may already hold foreign-key locks on the same rows.
 */
import { findCity } from '../cities.js';
import { hashPassword, newToken, sha256, verifyPassword } from '../crypto.js';
import { withPlatform, type Db } from '../db.js';
import { HttpError, atLeast, forbidden, invalid, notFound } from '../http.js';
import { PASSWORD_MIN, createLink, createTenant, listMembers, platformAudit, type Role } from './core.js';
import { weakPassword } from '../passwords.js';
import { endClaudeKeys } from './claude-keys.js';

export const AGENCY = 'agency';
export const INVITE_HOURS = 72, RESET_HOURS = 24;
const conflict = (m: string) => new HttpError(409, 'conflict', m);

/** Queues changes to one dealership's team and confirms the actor may make this one now. */
export async function begin(db: Db, tenantId: string, actor: string, need: Role): Promise<Role> {
  if (!(await db.one(`SELECT id FROM tenants WHERE id = $1 FOR NO KEY UPDATE`, [tenantId]))) throw notFound();
  if (actor === AGENCY) return 'owner';
  const me = await db.one<{ role: Role }>(
    `SELECT m.role FROM memberships m JOIN users u ON u.id = m.user_id AND u.disabled_at IS NULL
     WHERE m.tenant_id = $1 AND m.user_id = $2 AND m.disabled_at IS NULL`, [tenantId, actor]);
  if (!me || !atLeast(me.role, need)) throw forbidden();
  return me.role;
}

/**
 * Serialises invites and password resets for one email across ALL dealerships.
 * A reset link made while someone worked only at dealership 1 must not still work
 * once they have joined dealership 2, so an invite ends their reset links, and an
 * owner cannot make a reset link while an invite elsewhere is waiting.
 */
async function lockLogin(db: Db, email: string) {
  await db.query(`SELECT pg_advisory_xact_lock(hashtextextended('login:' || lower($1), 0))`, [email]);
}
const endResets = (db: Db, email: string) => db.query(
  `UPDATE auth_links SET used_at = now() WHERE kind = 'reset' AND used_at IS NULL AND user_id = (SELECT id FROM users WHERE lower(email) = lower($1))`, [email]);

type Person = { id: string; name: string; email: string; role: Role; active: boolean; is_staff: boolean };
/** Finds one member, ends links that could undo the change being made, and locks the whole team. */
async function member(db: Db, tenantId: string, userId: string, o: { resetsToo?: boolean } = {}) {
  const who = await db.one(`SELECT u.email FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.tenant_id = $1 AND m.user_id = $2`, [tenantId, userId]);
  if (!who) throw notFound();
  // Using an old invite would switch access back on, or bring back the role it named.
  await db.query(
    `UPDATE auth_links SET used_at = now() WHERE tenant_id = $1 AND used_at IS NULL
     AND ((kind = 'invite' AND email = lower($2)) OR ($4 AND kind = 'reset' AND user_id = $3))`, [tenantId, who.email, userId, o.resetsToo ?? false]);
  const { rows } = await db.query<Person>(
    `SELECT u.id, u.name, u.email, u.is_staff, m.role, (m.disabled_at IS NULL AND u.disabled_at IS NULL) AS active
     FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.tenant_id = $1 ORDER BY u.id FOR NO KEY UPDATE OF m`, [tenantId]);
  return { person: rows.find((p) => p.id === userId)!, team: rows };
}
/** Links this person made here stop working: used when they lose access or say. */
const endLinksMadeBy = (db: Db, tenantId: string, userId: string) => db.query(
  `UPDATE auth_links SET used_at = now() WHERE tenant_id = $1 AND created_by = $2 AND used_at IS NULL AND kind IN ('invite','reset')`, [tenantId, userId]);
function keepAnOwner(team: Person[], losing: string) {
  if (!team.some((p) => p.role === 'owner' && p.active && p.id !== losing)) throw conflict('An account needs at least one owner with access. Make someone else an owner first.');
}

// ── Team ────────────────────────────────────────────────────────────────────
export type Invite = { id: string; email: string; role: Role; expires_at: Date; created_at: Date };
export const pendingInvites = (tenantId: string) => withPlatform(async (db) => (await db.query<Invite>(
  `SELECT id, email, role, expires_at, created_at FROM auth_links
   WHERE tenant_id = $1 AND kind = 'invite' AND used_at IS NULL AND expires_at > now() ORDER BY created_at DESC`, [tenantId])).rows);

/** A new invite replaces an unused one to the same address. Managers may invite members only. */
export const invite = (tenantId: string, actor: string, email: string, role: Role) => withPlatform(async (db) => {
  const mine = await begin(db, tenantId, actor, 'manager');
  if (mine !== 'owner' && role !== 'rep') throw forbidden('Managers can invite members only. Ask an owner.');
  await lockLogin(db, email);
  const old = await db.query<{ role: Role; live: boolean }>(
    `UPDATE auth_links SET used_at = now() WHERE tenant_id = $1 AND kind = 'invite' AND email = lower($2) AND used_at IS NULL RETURNING role, expires_at > now() AS live`, [tenantId, email]);
  if (mine !== 'owner' && old.rows.some((l) => l.live && l.role !== 'rep')) throw forbidden('An owner has already invited this person with a different role.');
  // Checked after the update above, which waits for an invite that is being accepted right now.
  const known = await db.one(`SELECT m.disabled_at FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.tenant_id = $1 AND lower(u.email) = lower($2)`, [tenantId, email]);
  if (known) throw conflict(known.disabled_at ? 'This person was on your team before. An owner can switch their access back on in the list.' : 'This person is already on your team.');
  await endResets(db, email);
  const link = await createLink(db, { kind: 'invite', tenantId, email, role, hours: INVITE_HOURS, createdBy: actor });
  await platformAudit(db, tenantId, actor, 'invite_created', link.id, { role });
  return link;
});

export const cancelInvite = (tenantId: string, actor: string, linkId: string) => withPlatform(async (db) => {
  const mine = await begin(db, tenantId, actor, 'manager');
  const l = await db.one(`SELECT role, used_at FROM auth_links WHERE id = $1 AND tenant_id = $2 AND kind = 'invite' FOR UPDATE`, [linkId, tenantId]);
  if (!l) throw notFound();
  if (mine !== 'owner' && l.role !== 'rep') throw forbidden('Only an owner can cancel this invite.');
  if (l.used_at) throw conflict('This invite was already used or cancelled.');
  await db.query(`UPDATE auth_links SET used_at = now() WHERE id = $1`, [linkId]);
  await platformAudit(db, tenantId, actor, 'invite_cancelled', linkId);
});

/** The invite email could not be sent: the link must not live on, since nobody will ever see it. */
export const inviteNotSent = (tenantId: string, actor: string, linkId: string) => withPlatform(async (db) => {
  const r = await db.query(`UPDATE auth_links SET used_at = now() WHERE id = $1 AND tenant_id = $2 AND kind = 'invite' AND used_at IS NULL`, [linkId, tenantId]);
  if (r.rowCount) await platformAudit(db, tenantId, actor, 'invite_not_sent', linkId);
});

export const setRole = (tenantId: string, actor: string, userId: string, role: Role) => withPlatform(async (db) => {
  await begin(db, tenantId, actor, 'owner');
  if (actor === userId) throw forbidden('You cannot change your own role. Ask another owner.');
  const { person, team } = await member(db, tenantId, userId);
  if (person.role === role) return;
  if (person.role === 'owner') keepAnOwner(team, userId);
  await db.query(`UPDATE memberships SET role = $3 WHERE tenant_id = $1 AND user_id = $2`, [tenantId, userId, role]);
  if (role !== 'owner') await endLinksMadeBy(db, tenantId, userId); // demoted: what they could hand out before, they cannot now
  await platformAudit(db, tenantId, actor, 'role_changed', userId, { from: person.role, to: role });
});

/**
 * Ends someone's access here (not at other dealerships) and checks who takes over
 * their work; the caller moves the work itself. Safe to repeat for someone already
 * off, to hand over what is left.
 */
export const switchOff = (tenantId: string, actor: string, userId: string, handTo: string | null) => withPlatform(async (db) => {
  await begin(db, tenantId, actor, 'owner');
  if (actor === userId) throw forbidden('You cannot switch off your own access. Ask another owner.');
  const { person, team } = await member(db, tenantId, userId, { resetsToo: true });
  const to = handTo ? team.find((p) => p.id === handTo && p.active && p.id !== userId) : null;
  if (to === undefined) throw invalid('Choose a colleague who has access.');
  if (person.role === 'owner') keepAnOwner(team, userId);
  const r = await db.query(`UPDATE memberships SET disabled_at = now() WHERE tenant_id = $1 AND user_id = $2 AND disabled_at IS NULL`, [tenantId, userId]);
  await db.query(`DELETE FROM sessions WHERE tenant_id = $1 AND user_id = $2`, [tenantId, userId]);
  await endLinksMadeBy(db, tenantId, userId);
  await endClaudeKeys(db, userId, tenantId);
  if (r.rowCount) await platformAudit(db, tenantId, actor, 'access_off', userId);
  return { from: person.name, to: to?.name ?? null };
});

export const switchOn = (tenantId: string, actor: string, userId: string) => withPlatform(async (db) => {
  await begin(db, tenantId, actor, 'owner');
  await member(db, tenantId, userId);
  const r = await db.query(`UPDATE memberships SET disabled_at = NULL WHERE tenant_id = $1 AND user_id = $2 AND disabled_at IS NOT NULL`, [tenantId, userId]);
  if (!r.rowCount) return;
  await db.query(`DELETE FROM sessions WHERE tenant_id = $1 AND user_id = $2`, [tenantId, userId]); // nothing from before comes back to life
  await platformAudit(db, tenantId, actor, 'access_on', userId);
});

/** A person has one login for every dealership, so an owner may reset it only when theirs is the only one it opens. */
export const ownerResetLink = (tenantId: string, actor: string, userId: string) => withPlatform(async (db) => {
  await begin(db, tenantId, actor, 'owner');
  if (actor === userId) throw forbidden('To change your own password, use My account.');
  const who = await db.one(`SELECT u.email FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.tenant_id = $1 AND m.user_id = $2`, [tenantId, userId]);
  if (!who) throw notFound();
  await lockLogin(db, who.email);
  const { person } = await member(db, tenantId, userId, { resetsToo: true });
  if (!person.active) throw conflict('Switch their access back on first.');
  const elsewhere = await db.one(
    `SELECT EXISTS (SELECT 1 FROM memberships WHERE user_id = $2 AND tenant_id <> $1)
         OR EXISTS (SELECT 1 FROM auth_links WHERE kind = 'invite' AND tenant_id <> $1 AND email = lower($3) AND used_at IS NULL
                    AND expires_at > now() - interval '1 minute') AS yes`, [tenantId, userId, person.email]);
  if (person.is_staff || elsewhere!.yes) {
    throw new HttpError(403, 'ask_agency', 'This login is also used in another account, so you cannot reset it. Ask AI Advanced Gen: we check with the person by phone and send them a link.');
  }
  const link = await createLink(db, { kind: 'reset', tenantId, userId, hours: RESET_HOURS, createdBy: actor });
  await platformAudit(db, tenantId, actor, 'reset_link_created', userId);
  return link;
});

// ── Dealership ──────────────────────────────────────────────────────────────
const ZONES = new Set(Intl.supportedValuesOf('timeZone'));
export type DealershipPatch = { name?: string; city?: string | null; timezone?: string; mailing_address?: string | null };
export const updateDealership = (tenantId: string, actor: string, p: DealershipPatch) => withPlatform(async (db) => {
  await begin(db, tenantId, actor, 'owner');
  const set: Record<string, string | null> = {};
  if (p.name !== undefined) set.name = p.name;
  if (p.mailing_address !== undefined) set.mailing_address = p.mailing_address || null;
  if (p.city !== undefined) {
    const city = p.city ? findCity(p.city)?.city : null;
    if (city === undefined) throw invalid('Choose a city from the list.');
    set.city = city;
  }
  if (p.timezone !== undefined) {
    // Both the browser side and the database do date maths with it, so both must know it.
    if (!ZONES.has(p.timezone) || !(await db.one(`SELECT 1 AS ok FROM pg_timezone_names WHERE name = $1`, [p.timezone]))) throw invalid('Choose a timezone from the list.');
    set.timezone = p.timezone;
  }
  const now = (await db.one(`SELECT name, city, timezone, mailing_address FROM tenants WHERE id = $1`, [tenantId]))!;
  for (const k of Object.keys(set)) if (set[k] === now[k]) delete set[k]; // the log names only what really changed
  const cols = Object.keys(set); // only the four names above
  if (!cols.length) return;
  await db.query(`UPDATE tenants SET ${cols.map((c, i) => `${c} = $${i + 2}`).join(', ')} WHERE id = $1`, [tenantId, ...Object.values(set)]);
  await platformAudit(db, tenantId, actor, 'dealership_updated', tenantId, { fields: cols });
});

// ── Website lead keys ───────────────────────────────────────────────────────
export const listKeys = (tenantId: string) => withPlatform(async (db) => (await db.query(
  `SELECT id, name, hint, last_used_at, revoked_at, created_at FROM api_keys WHERE tenant_id = $1 ORDER BY revoked_at IS NOT NULL, created_at DESC`, [tenantId])).rows);

export const createKey = (tenantId: string, actor: string, name: string) => withPlatform(async (db) => {
  await begin(db, tenantId, actor, 'owner');
  if ((await db.one(`SELECT count(*)::int AS n FROM api_keys WHERE tenant_id = $1 AND revoked_at IS NULL`, [tenantId]))!.n >= 20) throw conflict('You already have 20 keys. Turn off one you no longer use.');
  const key = `crm_${newToken()}`;
  const row = await db.one(
    `INSERT INTO api_keys (tenant_id, name, key_hash, hint) VALUES ($1, $2, $3, $4) RETURNING id, name, hint, last_used_at, revoked_at, created_at`, [tenantId, name, sha256(key), key.slice(-4)]);
  await platformAudit(db, tenantId, actor, 'key_created', row!.id);
  return { key, row: row! };
});

export const revokeKey = (tenantId: string, actor: string, keyId: string) => withPlatform(async (db) => {
  await begin(db, tenantId, actor, 'owner');
  const k = await db.one(`SELECT revoked_at FROM api_keys WHERE id = $1 AND tenant_id = $2`, [keyId, tenantId]);
  if (!k) throw notFound();
  if (k.revoked_at) return;
  await db.query(`UPDATE api_keys SET revoked_at = now() WHERE id = $1 AND tenant_id = $2`, [keyId, tenantId]);
  await platformAudit(db, tenantId, actor, 'key_revoked', keyId);
});

/** Names for the ids in this dealership's activity log: teammates, invites, keys. */
export async function namesFor(tenantId: string, ids: string[]): Promise<Record<string, string>> {
  const names: Record<string, string> = {};
  for (const m of await listMembers(tenantId)) names[m.id] = m.name;
  const { rows } = await withPlatform((db) => db.query(
    `SELECT id, name FROM api_keys WHERE tenant_id = $1 AND id::text = ANY ($2)
     UNION ALL SELECT id, email FROM auth_links WHERE tenant_id = $1 AND kind = 'invite' AND id::text = ANY ($2)`, [tenantId, ids]));
  for (const r of rows) names[r.id] = r.name;
  return names;
}

// ── One person's own login ──────────────────────────────────────────────────
export async function changePassword(tenantId: string, userId: string, o: { current: string; next: string; keepSession: string }) {
  if (o.next.length < PASSWORD_MIN) throw invalid(`Use at least ${PASSWORD_MIN} characters.`);
  const u = await withPlatform((db) => db.one(`SELECT password_hash, email FROM users WHERE id = $1`, [userId]));
  if (!u || !(await verifyPassword(o.current, u.password_hash))) throw new HttpError(400, 'bad_password', 'That is not your current password.');
  const weak = weakPassword(o.next, u.email);
  if (weak) throw invalid(weak);
  const fresh = await hashPassword(o.next); // slow work outside the transaction
  await withPlatform(async (db) => {
    await db.query(`UPDATE auth_links SET used_at = now() WHERE user_id = $1 AND kind = 'reset' AND used_at IS NULL`, [userId]);
    const r = await db.query(`UPDATE users SET password_hash = $3 WHERE id = $1 AND password_hash = $2`, [userId, u.password_hash, fresh]);
    if (!r.rowCount) throw conflict('Your password was just changed somewhere else. Sign in again.');
    await db.query(`DELETE FROM sessions WHERE user_id = $1 AND token_hash <> $2`, [userId, sha256(o.keepSession)]);
    await endClaudeKeys(db, userId);
    await platformAudit(db, tenantId, userId, 'password_changed', userId);
  });
}
export const signOutEverywhere = (tenantId: string, userId: string) => withPlatform(async (db) => {
  await db.query(`DELETE FROM sessions WHERE user_id = $1`, [userId]);
  await endClaudeKeys(db, userId);
  await platformAudit(db, tenantId, userId, 'signed_out_everywhere', userId);
});

// ── Agency admin only, never called by a route ──────────────────────────────
export type Dealership = { id: string; name: string; status: 'active' | 'suspended'; city: string | null; people: number; owners: string | null; created_at: Date };
export const listDealerships = () => withPlatform(async (db) => (await db.query<Dealership>(
  `SELECT t.id, t.name, t.status, t.city, t.created_at, count(m.user_id) FILTER (WHERE m.disabled_at IS NULL)::int AS people,
     string_agg(u.email, ', ' ORDER BY u.email) FILTER (WHERE m.role = 'owner' AND m.disabled_at IS NULL) AS owners
   FROM tenants t LEFT JOIN memberships m ON m.tenant_id = t.id LEFT JOIN users u ON u.id = m.user_id GROUP BY t.id ORDER BY t.name, t.created_at`)).rows);

export async function createDealership(o: { name: string; city: string | null; ownerEmail: string; timezone?: string }) {
  if (o.timezone && !ZONES.has(o.timezone)) throw invalid('Unknown timezone. Use a name like America/Vancouver.');
  const made = await createTenant(o);
  // createTenant makes its own invite, so end the owner's reset links here as `invite` does. The link has not been shown to anyone yet.
  await withPlatform(async (db) => { await lockLogin(db, o.ownerEmail); await endResets(db, o.ownerEmail); });
  if (o.timezone) await updateDealership(made.tenantId, AGENCY, { timezone: o.timezone });
  return made;
}

export const setSuspended = (tenantId: string, suspended: boolean) => withPlatform(async (db) => {
  await begin(db, tenantId, AGENCY, 'owner');
  const r = await db.query(`UPDATE tenants SET status = $2 WHERE id = $1 AND status <> $2`, [tenantId, suspended ? 'suspended' : 'active']);
  if (suspended) {
    await db.query(`DELETE FROM sessions WHERE tenant_id = $1`, [tenantId]);
    await db.query(`UPDATE claude_keys SET revoked_at = now() WHERE tenant_id = $1 AND revoked_at IS NULL`, [tenantId]); // resuming must not bring them back
  }
  if (r.rowCount) await platformAudit(db, tenantId, AGENCY, suspended ? 'dealership_suspended' : 'dealership_resumed', tenantId);
  return r.rowCount > 0;
});

export const findLogin = (email: string) => withPlatform(async (db) => {
  const u = await db.one(`SELECT id, name, email, is_staff FROM users WHERE lower(email) = lower($1) AND disabled_at IS NULL`, [email]);
  if (!u) return null;
  const { rows } = await db.query<{ id: string; name: string; status: string }>(
    `SELECT t.id, t.name, t.status FROM memberships m JOIN tenants t ON t.id = m.tenant_id WHERE m.user_id = $1 AND m.disabled_at IS NULL ORDER BY m.last_used_at DESC NULLS LAST, m.created_at`, [u.id]);
  return { id: u.id as string, name: u.name as string, email: u.email as string, is_staff: u.is_staff as boolean, dealerships: rows };
});

/** Works for people at several dealerships; every one of them sees it in its log. */
export async function agencyResetLink(email: string) {
  const who = await findLogin(email);
  if (!who) throw notFound();
  const at = who.dealerships.find((d) => d.status === 'active');
  if (!at) throw conflict('They have no active account to sign in to.');
  return withPlatform(async (db) => {
    await lockLogin(db, who.email);
    await endResets(db, who.email);
    const link = await createLink(db, { kind: 'reset', tenantId: at.id, userId: who.id, hours: RESET_HOURS });
    for (const d of who.dealerships) await platformAudit(db, d.id, AGENCY, 'reset_link_created', who.id);
    return link;
  });
}

/** `password` is the new one for a new account, the CURRENT one for an existing account (proof it is really them). */
export async function createStaff(o: { email: string; name: string; password: string }) {
  const known = await withPlatform((db) => db.one(`SELECT id, password_hash, disabled_at FROM users WHERE lower(email) = lower($1)`, [o.email]));
  if (known ? known.disabled_at || !(await verifyPassword(o.password, known.password_hash)) : o.password.length < PASSWORD_MIN) {
    throw known ? forbidden('That is not the current password for this account.') : invalid(`Use at least ${PASSWORD_MIN} characters.`);
  }
  const weak = known ? null : weakPassword(o.password, o.email); // a new login's password is being chosen here
  if (weak) throw invalid(weak);
  const fresh = known ? null : await hashPassword(o.password);
  await withPlatform(async (db) => {
    await lockLogin(db, o.email);
    await endResets(db, o.email); // an owner's reset link must not open a staff login
    if (known) await db.query(`UPDATE users SET is_staff = true WHERE id = $1`, [known.id]);
    else await db.query(`INSERT INTO users (email, name, password_hash, is_staff) VALUES (lower($1), $2, $3, true)`, [o.email, o.name, fresh]);
  });
}
/** For staff who belong to no dealership, so no link can sign them in. */
export async function setStaffPassword(email: string, password: string) {
  const weak = weakPassword(password, email);
  if (weak) throw invalid(weak);
  const fresh = await hashPassword(password);
  await withPlatform(async (db) => {
    const u = await db.one(`UPDATE users SET password_hash = $2 WHERE lower(email) = lower($1) AND is_staff AND disabled_at IS NULL RETURNING id`, [email, fresh]);
    if (!u) throw notFound();
    await db.query(`DELETE FROM sessions WHERE user_id = $1`, [u.id]);
  });
}

export const supportLink = (tenantId: string, staffEmail: string, reason: string) => withPlatform(async (db) => {
  await begin(db, tenantId, AGENCY, 'owner');
  const s = await db.one(`SELECT id FROM users WHERE lower(email) = lower($1) AND is_staff AND disabled_at IS NULL`, [staffEmail]);
  if (!s) throw forbidden('That address is not an AI Advanced Gen staff login.');
  const link = await createLink(db, { kind: 'support', tenantId, userId: s.id, reason, hours: 1 });
  await platformAudit(db, tenantId, AGENCY, 'support_link_created', s.id, { reason });
  return link;
});
