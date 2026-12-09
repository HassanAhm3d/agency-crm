/*
 * Google Drive through a service account: the account's key (JSON) is stored
 * sealed; we sign a short JWT with it (RS256, node:crypto) to get an access
 * token for read-only Drive, kept until five minutes before it expires.
 * Clients share a folder with the service account's email as Viewer.
 */
import { createHash, createPrivateKey, createSign } from 'node:crypto';
import { general, json, line, ProviderError, request, safeUrl, when, type Entry, type Fetch, type Preview } from './net.js';

const NAME = 'Google Drive', UNREACHABLE = 'Could not reach Google Drive. It will be tried again later.';
export const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.readonly';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
export const DRIVE_KEY_BROKEN = 'The Google Drive key no longer works. Ask AI Advanced Gen to connect Drive again.';

export type ServiceAccount = { client_email: string; private_key: string };
/** The parts of a service-account key file we use; null when it is not one. Never echoes the file. */
export function readServiceAccount(text: string): ServiceAccount | null {
  let j: any;
  try { j = JSON.parse(text); } catch { return null; }
  if (!j || j.type !== 'service_account' || typeof j.client_email !== 'string' || typeof j.private_key !== 'string') return null;
  if (!/^[A-Za-z0-9._%+-]{1,100}@[A-Za-z0-9.-]{1,150}\.iam\.gserviceaccount\.com$/.test(j.client_email)) return null;
  try { createPrivateKey(j.private_key); } catch { return null; }
  return { client_email: j.client_email, private_key: j.private_key };
}

const tokens = new Map<string, { token: string; until: number }>();
const b64 = (v: object | Buffer) => (Buffer.isBuffer(v) ? v : Buffer.from(JSON.stringify(v))).toString('base64url');

/** An access token for this service account (cached per key). */
export async function driveToken(f: Fetch, sa: ServiceAccount, now = Date.now()): Promise<string> {
  const id = createHash('sha256').update(sa.client_email).update('\0').update(sa.private_key).digest('hex');
  const hit = tokens.get(id);
  if (hit && hit.until > now) return hit.token;
  const iat = Math.floor(now / 1000);
  const unsigned = `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64({ iss: sa.client_email, scope: DRIVE_SCOPE, aud: TOKEN_URL, iat, exp: iat + 3600 })}`;
  let jwt: string;
  try { jwt = `${unsigned}.${b64(createSign('RSA-SHA256').update(unsigned).sign(sa.private_key))}`; } catch { throw new ProviderError(0, DRIVE_KEY_BROKEN, true); }
  const r = await request(f, TOKEN_URL, {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: jwt }).toString(),
  }, 100_000, UNREACHABLE);
  const body = json(r.body);
  if (r.status === 400 || r.status === 401 || r.status === 403) throw new ProviderError(r.status, DRIVE_KEY_BROKEN, true); // invalid_grant: the key was deleted or disabled
  if (r.status !== 200 || typeof body?.access_token !== 'string') throw general(r.status === 200 ? 502 : r.status, NAME);
  const life = Number(body.expires_in) || 3600;
  tokens.set(id, { token: body.access_token, until: now + Math.max(0, life - 300) * 1000 });
  return body.access_token;
}
/** Tests only. */
export const forgetDriveTokens = () => tokens.clear();

async function get(f: Fetch, sa: ServiceAccount, path: string, params: Record<string, string>) {
  const token = await driveToken(f, sa);
  const qs = new URLSearchParams({ ...params, supportsAllDrives: 'true' }).toString();
  return request(f, `https://www.googleapis.com/drive/v3/${path}?${qs}`, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' } }, 2_000_000, UNREACHABLE);
}
function problem(r: { status: number; body: Buffer }, sa: ServiceAccount, what: 'folder' | 'file'): ProviderError {
  const reason = json(r.body)?.error?.errors?.[0]?.reason;
  if (r.status === 403 && (reason === 'accessNotConfigured' || reason === 'SERVICE_DISABLED')) return new ProviderError(403, 'The Google Drive API is switched off for this service account. Turn it on in Google Cloud, then press Refresh.');
  if (r.status === 403 && /rateLimit/i.test(String(reason))) return new ProviderError(429, 'Google Drive asked us to slow down. It will be tried again later.');
  if (r.status === 401) { tokens.clear(); return new ProviderError(401, DRIVE_KEY_BROKEN, true); }
  if (r.status === 403 || r.status === 404) return new ProviderError(r.status, `Share this ${what} with ${sa.client_email} as Viewer, then press Refresh.`);
  return general(r.status, NAME);
}

/** Proves the key works: a token, then a list of one file. Returns the email to share folders with. */
export async function driveWhoami(f: Fetch, sa: ServiceAccount): Promise<string> {
  const r = await get(f, sa, 'files', { pageSize: '1', fields: 'files(id)', includeItemsFromAllDrives: 'true' });
  if (r.status !== 200) throw problem(r, sa, 'folder');
  return sa.client_email;
}

const KINDS: Record<string, string> = {
  'application/vnd.google-apps.folder': 'folder', 'application/vnd.google-apps.document': 'doc', 'application/vnd.google-apps.spreadsheet': 'sheet',
  'application/vnd.google-apps.presentation': 'slides', 'application/pdf': 'pdf',
};
const kindOf = (mime: unknown) => (typeof mime === 'string' ? KINDS[mime] ?? (mime.startsWith('image/') ? 'image' : mime.startsWith('video/') ? 'video' : 'file') : 'file');
const LINK_HOSTS = ['drive.google.com', 'docs.google.com'];

export async function drivePreview(f: Fetch, sa: ServiceAccount, id: string, folder: boolean): Promise<Preview> {
  const what = folder ? 'folder' : 'file';
  if (!/^[A-Za-z0-9_-]{1,200}$/.test(id)) throw new ProviderError(0, 'This link is not a Google Drive folder or file.');
  const meta = await get(f, sa, `files/${encodeURIComponent(id)}`, { fields: 'name,mimeType,modifiedTime,webViewLink' });
  if (meta.status !== 200) throw problem(meta, sa, what);
  const m = json(meta.body);
  if (!m || typeof m !== 'object') throw general(502, NAME);
  let entries: Entry[] = [];
  if (folder) {
    const list = await get(f, sa, 'files', {
      q: `'${id}' in parents and trashed=false`, orderBy: 'modifiedTime desc', pageSize: '20', includeItemsFromAllDrives: 'true',
      fields: 'files(id,name,mimeType,modifiedTime,webViewLink),nextPageToken',
    });
    if (list.status !== 200) throw problem(list, sa, what);
    const files = json(list.body)?.files;
    entries = (Array.isArray(files) ? files : []).slice(0, 20).map((x: any) => ({
      name: line(x?.name, 200) ?? '(no name)', url: safeUrl(x?.webViewLink, LINK_HOSTS), updated_at: when(x?.modifiedTime), kind: kindOf(x?.mimeType),
    }));
  }
  return { title: line(m.name, 300), updated_at: when(m.modifiedTime), summary: folder ? null : kindOf(m.mimeType), entries, image: null };
}
