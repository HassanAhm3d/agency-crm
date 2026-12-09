/*
 * Reporting keys for the agents we run for clients. A key names its account
 * after the dot, so it is looked up inside that account under row-level
 * security: no lookup ever crosses accounts. Only its sha256 is stored.
 */
import { randomBytes } from 'node:crypto';
import { sha256 } from '../crypto.js';

const SHAPE = /^car_([A-Za-z0-9_-]{43})\.([0-9a-f]{32})$/;
export const PREFIX_LENGTH = 12;

export function newReportKey(tenantId: string) {
  const key = `car_${randomBytes(32).toString('base64url')}.${tenantId.replace(/-/g, '')}`;
  return { key, hash: sha256(key), prefix: key.slice(0, PREFIX_LENGTH) };
}

/** The account a key claims to belong to, or null when it is not a key of ours at all. Proves nothing by itself. */
export function readReportKey(key: string): { tenantId: string; hash: string } | null {
  const m = SHAPE.exec(key);
  if (!m) return null;
  const h = m[2]!;
  return { tenantId: `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`, hash: sha256(key) };
}
