/* Which accounts get the end-of-day email, who it goes to, and whether an account may still report. Platform tables only. */
import { withPlatform } from '../db.js';

export type ReviewTenant = { id: string; name: string; timezone: string; is_demo: boolean };

/** Active, real accounts. Sample accounts and suspended ones never get the email. */
export const reviewTenants = () => withPlatform(async (db) => (await db.query<ReviewTenant>(
  `SELECT id, name, timezone, is_demo FROM tenants WHERE status = 'active' AND NOT is_demo ORDER BY id`)).rows);

export const tenantById = (id: string) => withPlatform((db) => db.one<ReviewTenant & { status: string }>(
  `SELECT id, name, timezone, is_demo, status FROM tenants WHERE id = $1`, [id]));

/** The login emails of the account's active owners. Nobody else. */
export const ownerEmails = (tenantId: string) => withPlatform(async (db) => (await db.query<{ email: string }>(
  `SELECT u.email FROM memberships m JOIN users u ON u.id = m.user_id
   WHERE m.tenant_id = $1 AND m.role = 'owner' AND m.disabled_at IS NULL AND u.disabled_at IS NULL ORDER BY u.email`, [tenantId])).rows.map((r) => r.email));

export const isActiveTenant = (id: string) => withPlatform(async (db) => !!(await db.one(`SELECT 1 AS ok FROM tenants WHERE id = $1 AND status = 'active'`, [id])));

/** Active accounts, for jobs that run for every account. Sample accounts only when `withSamples`. */
export const activeTenantIds = (withSamples = false) => withPlatform(async (db) => (await db.query<{ id: string }>(
  `SELECT id FROM tenants WHERE status = 'active' AND ($1 OR NOT is_demo) ORDER BY id`, [withSamples])).rows.map((r) => r.id));
