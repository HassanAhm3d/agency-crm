/*
 * The only way the tool previews reach the internet. Only four API hosts (and,
 * for Figma thumbnails, Figma's own picture hosts), https only, no redirects,
 * 15 seconds, and a size cap read as the bytes arrive. Errors carry plain words
 * for the page and the status code for the log: never an address or a key.
 */
export type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

let current: Fetch = (input, init) => fetch(input, init);
/** Tests swap in a fake, so nothing goes over the network. */
export const setProviderFetch = (f: Fetch | null) => void (current = f ?? ((input, init) => fetch(input, init)));
export const providerFetch: Fetch = (input, init) => current(input, init);

export const API_HOSTS = new Set(['api.figma.com', 'api.github.com', 'oauth2.googleapis.com', 'www.googleapis.com']);
export const TIMEOUT_MS = 15_000;
export const MAX_JSON = 2_000_000;

/** A problem with plain words for the page. `auth`: the key itself no longer works. */
export class ProviderError extends Error {
  constructor(public status: number, message: string, public auth = false) { super(message.slice(0, 300)); }
}

/** True when `url` is an https address on one of the allowed hosts, with no port or user name. */
export function onHost(url: string, ok: (host: string) => boolean): boolean {
  let u: URL;
  try { u = new URL(url); } catch { return false; }
  return u.protocol === 'https:' && !u.port && !u.username && !u.password && ok(u.hostname);
}

/** One request. Throws ProviderError(0, …) when the other side could not be reached. */
export async function request(f: Fetch, url: string, init: RequestInit, max: number, unreachable: string,
  allowed: (host: string) => boolean = (h) => API_HOSTS.has(h)): Promise<{ status: number; headers: Headers; body: Buffer }> {
  if (!onHost(url, allowed)) throw new ProviderError(0, unreachable);
  let res: Response;
  try {
    res = await f(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch { throw new ProviderError(0, unreachable); }
  const declared = Number(res.headers.get('content-length') ?? NaN);
  if (declared > max) { await res.body?.cancel().catch(() => {}); return { status: res.status, headers: res.headers, body: TOO_BIG }; }
  const parts: Buffer[] = [];
  let size = 0;
  if (res.body) {
    const reader = res.body.getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > max) { await reader.cancel().catch(() => {}); return { status: res.status, headers: res.headers, body: TOO_BIG }; }
        parts.push(Buffer.from(value));
      }
    } catch { throw new ProviderError(0, unreachable); }
  }
  return { status: res.status, headers: res.headers, body: Buffer.concat(parts) };
}
/** Marks an answer that was cut off for being too big (compared by identity). */
export const TOO_BIG = Buffer.alloc(0);

export function json(body: Buffer): any {
  if (body === TOO_BIG) return null;
  try { return JSON.parse(body.toString('utf8')); } catch { return null; }
}

/** A short single line, or null. */
export function line(v: unknown, max: number): string | null {
  if (typeof v !== 'string') return null;
  const s = v.replace(/\p{Cc}+/gu, ' ').replace(/\s+/g, ' ').trim();
  return s ? s.slice(0, max) : null;
}
/** An ISO time, or null. */
export function when(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const t = Date.parse(v);
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}
/** A link we are happy to show: https on one of the expected hosts, nothing else (no javascript:, no lookalikes). */
export function safeUrl(v: unknown, hosts: string[]): string | null {
  return typeof v === 'string' && v.length <= 500 && !/\s/.test(v) && onHost(v, (h) => hosts.includes(h)) ? v : null;
}

export type Entry = { name: string; url: string | null; updated_at: string | null; kind: string };
export type Preview = { title: string | null; updated_at: string | null; summary: string | null; entries: Entry[]; image: { bytes: Buffer; type: 'image/png' | 'image/jpeg' } | null };

/** The plain sentence for a status that is not the provider's own business. */
export function general(status: number, name: string): ProviderError {
  if (status === 401) return new ProviderError(401, KEY_BROKEN, true);
  if (status === 429) return new ProviderError(429, `${name} asked us to slow down. It will be tried again later.`);
  return new ProviderError(status, `${name} did not answer properly. It will be tried again later.`);
}
export const KEY_BROKEN = 'The key no longer works. Paste a new one in Settings → Connections.';
