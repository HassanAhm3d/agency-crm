/* Figma: who a key belongs to, and a file's name, last change and thumbnail. https://www.figma.com/developers/api */
import { general, json, KEY_BROKEN, line, ProviderError, request, when, type Fetch, type Preview } from './net.js';

const NAME = 'Figma', UNREACHABLE = 'Could not reach Figma. It will be tried again later.';
const MAX_IMAGE = 1_000_000;
/** Figma answers 403 both for a file of another team and for a dead key; the second says so in its body. */
const badToken = (body: Buffer) => /token/i.test(String(json(body)?.err ?? ''));
const headers = (token: string) => ({ 'X-Figma-Token': token, Accept: 'application/json' });

export async function figmaWhoami(f: Fetch, token: string): Promise<string | null> {
  const r = await request(f, 'https://api.figma.com/v1/me', { headers: headers(token) }, 200_000, UNREACHABLE);
  if (r.status === 403) throw new ProviderError(403, 'Figma did not accept this key.', true);
  if (r.status !== 200) throw general(r.status, NAME);
  const me = json(r.body);
  return line(me?.handle, 100) ?? line(me?.email, 200);
}

export async function figmaPreview(f: Fetch, token: string, key: string): Promise<Preview> {
  if (!/^[A-Za-z0-9_-]{1,200}$/.test(key)) throw new ProviderError(0, 'This link is not a Figma file.');
  const r = await request(f, `https://api.figma.com/v1/files/${encodeURIComponent(key)}?depth=1`, { headers: headers(token) }, 2_000_000, UNREACHABLE);
  if (r.status === 401 || (r.status === 403 && badToken(r.body))) throw new ProviderError(r.status, KEY_BROKEN, true);
  if (r.status === 403 || r.status === 404) throw new ProviderError(r.status, 'Figma says this file is private to another team, or it was deleted.');
  if (r.status !== 200) throw general(r.status, NAME);
  const file = json(r.body);
  if (!file || typeof file !== 'object') throw general(502, NAME);
  return { title: line(file.name, 300), updated_at: when(file.lastModified), summary: null, entries: [], image: await thumbnail(f, file.thumbnailUrl) };
}

/** Figma's own picture hosts, and Amazon S3 where Figma keeps thumbnails. */
export function thumbnailHost(host: string): boolean {
  return host.endsWith('.figma.com')
    || /^[a-z0-9.-]+\.s3\.amazonaws\.com$/.test(host)
    || /^s3-[a-z0-9-]+\.amazonaws\.com$/.test(host)
    || /^[a-z0-9.-]+\.s3\.[a-z0-9-]+\.amazonaws\.com$/.test(host);
}
/** The thumbnail, only from those hosts, no key sent, at most 1 MB, and only a real PNG or JPEG. Anything else: no picture. */
async function thumbnail(f: Fetch, url: unknown): Promise<Preview['image']> {
  if (typeof url !== 'string' || url.length > 2000) return null;
  try {
    const r = await request(f, url, {}, MAX_IMAGE, UNREACHABLE, thumbnailHost);
    if (r.status !== 200 || r.body.length < 8 || r.body.length > MAX_IMAGE) return null;
    const b = r.body;
    if (b[0] === 0x89 && b.subarray(1, 8).equals(Buffer.from([0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { bytes: b, type: 'image/png' };
    if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { bytes: b, type: 'image/jpeg' };
    return null;
  } catch { return null; }
}
