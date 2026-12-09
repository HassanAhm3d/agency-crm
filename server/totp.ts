/*
 * Two-step sign-in codes (RFC 6238: SHA-1, 6 digits, 30 seconds), the same as
 * Google Authenticator, Microsoft Authenticator, 1Password and the rest. Only node:crypto.
 *
 * The shared secret is stored encrypted (AES-256-GCM). Recovery codes are stored
 * as a keyed hash.
 */
import { createCipheriv, createDecipheriv, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { config } from './config.js';

export const STEP_SECONDS = 30, DIGITS = 6;
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32(bytes: Buffer): string {
  let bits = 0, value = 0, out = '';
  for (const b of bytes) {
    value = (value << 8) | b; bits += 8;
    while (bits >= 5) { out += ALPHABET[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out;
}
export function fromBase32(text: string): Buffer {
  let bits = 0, value = 0;
  const out: number[] = [];
  for (const ch of text.toUpperCase().replace(/[\s=-]/g, '')) {
    const i = ALPHABET.indexOf(ch);
    if (i < 0) throw new Error('not base32');
    value = (value << 5) | i; bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}

/** 160 random bits, as RFC 4226 recommends. */
export const newSecret = () => randomBytes(20);
export const stepAt = (ms = Date.now()) => Math.floor(ms / 1000 / STEP_SECONDS);

/** The code for one 30-second step (RFC 4226 HOTP with the step as the counter). */
export function codeFor(secret: Buffer, step: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const h = createHmac('sha1', secret).update(counter).digest();
  const o = h[h.length - 1]! & 15;
  const n = ((h[o]! & 0x7f) << 24) | (h[o + 1]! << 16) | (h[o + 2]! << 8) | h[o + 3]!;
  return String(n % 10 ** DIGITS).padStart(DIGITS, '0');
}

/**
 * The step a typed code belongs to, if it matches now or one step either side
 * (clocks on phones drift). Never a step at or before `after`, so a code that
 * was already used, or an older one, is refused.
 */
export function matchStep(secret: Buffer, typed: string, after: number | null, now = stepAt()): number | null {
  const code = typed.replace(/\s/g, '');
  if (!/^\d{6}$/.test(code)) return null;
  let found: number | null = null;
  for (const step of [now - 1, now, now + 1]) {
    const want = Buffer.from(codeFor(secret, step)), got = Buffer.from(code);
    if (timingSafeEqual(want, got) && (after === null || step > after) && found === null) found = step;
  }
  return found;
}

export function otpauthUri(secret: Buffer, account: string, issuer = 'AI Advanced Gen CRM'): string {
  const label = encodeURIComponent(`${issuer}:${account}`);
  // %20, not "+", for spaces: some authenticator apps show a "+" literally.
  return `otpauth://totp/${label}?secret=${base32(secret)}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=${DIGITS}&period=${STEP_SECONDS}`;
}

// ── Keys ───────────────────────────────
let keys: { seal: Buffer; mac: Buffer } | null = null;
function key() {
  if (!keys) {
    const root = createHmac('sha256', 'crm two-step').update(config.platformDbUrl).digest();
    keys = { seal: createHmac('sha256', root).update('seal').digest(), mac: createHmac('sha256', root).update('recovery').digest() };
  }
  return keys;
}

/** Encrypts a secret for one user: a sealed secret moved to another user's row does not open. */
export function seal(secret: Buffer, userId: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key().seal, iv);
  c.setAAD(Buffer.from(userId));
  const body = Buffer.concat([c.update(secret), c.final()]);
  return `v1.${Buffer.concat([iv, c.getAuthTag(), body]).toString('base64url')}`;
}
/** Null when it cannot be opened (wrong user, changed key, damaged). */
export function unseal(sealed: string, userId: string): Buffer | null {
  try {
    const [v, data] = sealed.split('.');
    if (v !== 'v1' || !data) return null;
    const raw = Buffer.from(data, 'base64url');
    const d = createDecipheriv('aes-256-gcm', key().seal, raw.subarray(0, 12));
    d.setAAD(Buffer.from(userId));
    d.setAuthTag(raw.subarray(12, 28));
    return Buffer.concat([d.update(raw.subarray(28)), d.final()]);
  } catch { return null; }
}

// ── Recovery codes ──────────────────────────────────────────────────────────
const RECOVERY_LETTERS = 'abcdefghjkmnpqrstuvwxyz23456789'; // no 0/o, 1/l/i
/** "abcde-fghjk": 10 letters, about 49 bits each. */
export function newRecoveryCode(): string {
  const bytes = randomBytes(10);
  let s = '';
  for (const b of bytes) s += RECOVERY_LETTERS[b % RECOVERY_LETTERS.length]; // 248 of 256 split evenly; the slight bias costs under a bit
  if (/^\d+$/.test(s)) return newRecoveryCode(); // would look like a phone code
  return `${s.slice(0, 5)}-${s.slice(5)}`;
}
export const normaliseRecovery = (typed: string) => typed.toLowerCase().replace(/[^a-z0-9]/g, '');
/** Keyed, so a copy of the database cannot be searched for the codes. */
export const recoveryHash = (typed: string, userId: string) => createHmac('sha256', key().mac).update(`${userId}:${normaliseRecovery(typed)}`).digest('hex');
export const looksLikeRecovery = (typed: string) => normaliseRecovery(typed).length === 10 && !/^\d+$/.test(normaliseRecovery(typed));
