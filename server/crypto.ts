import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';

const N = 1 << 15;
const derive = (pw: string, salt: Buffer, n: number) => new Promise<Buffer>((ok, bad) =>
  scrypt(pw, salt, 32, { N: n, r: 8, p: 1, maxmem: 256 * n * 8 }, (e, k) => (e ? bad(e) : ok(k))));

export async function hashPassword(pw: string): Promise<string> {
  const salt = randomBytes(16);
  return `scrypt$${N}$${salt.toString('hex')}$${(await derive(pw, salt, N)).toString('hex')}`;
}
export async function verifyPassword(pw: string, stored: string): Promise<boolean> {
  const [, n, salt, key] = stored.split('$');
  if (!n || !salt || !key) return false;
  return timingSafeEqual(await derive(pw, Buffer.from(salt, 'hex'), Number(n)), Buffer.from(key, 'hex'));
}
export const newToken = () => randomBytes(32).toString('base64url');
export const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
