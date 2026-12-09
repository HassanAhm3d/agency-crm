/*
 * The keys an account gives us for Figma, GitHub and Google Drive. Stored
 * encrypted (AES-256-GCM) with the account and the tool as associated
 * data, so a sealed key copied to another account or tool does not open.
 *
 * Keys are never returned by a route, written to a log, put in an error or in a download.
 */
import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';
import { config } from '../config.js';
import type { Db } from '../db.js';
import type { Source } from './links.js';

let key: Buffer | null = null;
const sealKey = () => (key ??= createHmac('sha256', config.appDbUrl).update('crm connections v1').digest());
const aad = (tenantId: string, kind: Source) => Buffer.from(`${tenantId}:${kind}`);

export function sealSecret(secret: string, tenantId: string, kind: Source): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', sealKey(), iv);
  c.setAAD(aad(tenantId, kind));
  const body = Buffer.concat([c.update(secret, 'utf8'), c.final()]);
  return `v1.${Buffer.concat([iv, c.getAuthTag(), body]).toString('base64url')}`;
}
/** Null when it cannot be opened (another account or tool, a changed key, damaged). */
export function unsealSecret(sealed: string, tenantId: string, kind: Source): string | null {
  try {
    const [v, data] = sealed.split('.');
    if (v !== 'v1' || !data) return null;
    const raw = Buffer.from(data, 'base64url');
    const d = createDecipheriv('aes-256-gcm', sealKey(), raw.subarray(0, 12));
    d.setAAD(aad(tenantId, kind));
    d.setAuthTag(raw.subarray(12, 28));
    return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString('utf8');
  } catch { return null; }
}

export type ConnectionInfo = { kind: Source; label: string | null; created_at: Date; last_ok_at: Date | null; last_error: string | null };
/** What may be shown about the account's connections: never the key. */
export const listConnections = async (db: Db) =>
  (await db.query<ConnectionInfo>(`SELECT kind, label, created_at, last_ok_at, last_error FROM connections ORDER BY kind`)).rows;

/** The opened key for each tool that has one; `broken` tools carry the reason instead. */
export async function openConnections(db: Db, tenantId: string) {
  const rows = (await db.query<{ kind: Source; secret_sealed: string; last_error: string | null }>(`SELECT kind, secret_sealed, last_error FROM connections`)).rows;
  const keys = new Map<Source, string>(), broken = new Map<Source, string>();
  for (const r of rows) {
    const secret = r.last_error ? null : unsealSecret(r.secret_sealed, tenantId, r.kind);
    if (secret) keys.set(r.kind, secret);
    else broken.set(r.kind, r.last_error ?? 'The key can no longer be read. Paste a new one in Settings → Connections.');
  }
  return { keys, broken };
}

/** Saves (or replaces) a key that was just tested, and asks for every preview of that tool again. */
export async function saveConnection(db: Db, tenantId: string, o: { kind: Source; secret: string; label: string | null; createdBy: string | null }) {
  await db.query(
    `INSERT INTO connections (kind, secret_sealed, label, created_by, last_ok_at) VALUES ($1, $2, $3, $4, now())
     ON CONFLICT (tenant_id, kind) DO UPDATE SET secret_sealed = EXCLUDED.secret_sealed, label = EXCLUDED.label, created_by = EXCLUDED.created_by,
       created_at = now(), last_ok_at = now(), last_error = NULL`,
    [o.kind, sealSecret(o.secret, tenantId, o.kind), o.label?.slice(0, 200) ?? null, o.createdBy]);
  await db.query(`UPDATE tool_previews SET wanted_at = now(), tries = 0, error = NULL WHERE source = $1`, [o.kind]);
}
export const removeConnection = async (db: Db, kind: Source) => (await db.query(`DELETE FROM connections WHERE kind = $1`, [kind])).rowCount > 0;
