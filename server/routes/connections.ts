/*
 * Settings → Connections (owners only): the keys the account gives us for
 * Figma and GitHub. A key is tested before it is saved and is never sent back.
 * Google Drive is connected by the agency, because it needs a service-account
 * file, not a pasted key.
 * Look-only support sessions see none of this.
 */
import { z } from 'zod';
import { figmaWhoami } from '../connectors/figma.js';
import { githubWhoami } from '../connectors/github.js';
import { SOURCE_NAME, SOURCES, type Source } from '../connectors/links.js';
import { providerFetch, ProviderError } from '../connectors/net.js';
import { listConnections, removeConnection, saveConnection } from '../connectors/store.js';
import { audit } from '../domain/records.js';
import { api, forbidden, invalid, limiter, notFound, type Ctx } from '../http.js';

const r = api('/settings/connections');
const tries = limiter(10, 60 * 60_000);
const NoSupport = 'Support access cannot see connections.';
/** Printable ASCII, no spaces: what Figma and GitHub keys look like, and nothing that could bend a header. */
const Token = z.object({ token: z.string().trim().min(20, 'is too short').max(300, 'is too long').regex(/^[\x21-\x7e]+$/, 'is not a key') });

r.get('/', 'owner', async (c) => {
  if (c.support) throw forbidden(NoSupport);
  const rows = await listConnections(c.db);
  const by = new Map(rows.map((x) => [x.kind, x]));
  return {
    items: SOURCES.map((kind) => {
      const x = by.get(kind);
      return { kind, connected: !!x, label: x?.label ?? null, last_ok_at: x?.last_ok_at ?? null, last_error: x?.last_error ?? null, created_at: x?.created_at ?? null };
    }),
    drive_share_with: by.get('drive')?.label ?? null,
  };
});

/** Tested outside the database transaction: the call to Figma or GitHub can take a while. */
const test = (kind: 'figma' | 'github') => async (c: { tenant: { id: string }; support: string | null; body<T>(s: z.ZodType<T>): T }) => {
  if (c.support) throw forbidden(NoSupport);
  const { token } = c.body(Token);
  tries.hit(c.tenant.id); // counts the keys tried on Figma or GitHub, not typing mistakes
  try {
    const label = kind === 'figma' ? await figmaWhoami(providerFetch, token) : await githubWhoami(providerFetch, token);
    return { token, label };
  } catch (e) {
    const why = e instanceof ProviderError ? (e.auth ? `${SOURCE_NAME[kind]} did not accept it.` : e.message) : `${SOURCE_NAME[kind]} could not be reached.`;
    throw invalid(`That key did not work: ${why} Nothing was saved.`);
  }
};
for (const kind of ['figma', 'github'] as const) {
  r.put(`/${kind}`, 'owner', async (c) => {
    const { token, label } = c.prepared as { token: string; label: string | null };
    await saveConnection(c.db, c.tenant.id, { kind, secret: token, label, createdBy: c.user.id });
    await audit(c.db, c.user.id, 'connection_added', null, { kind });
    return { kind, label };
  }, test(kind));
}

async function remove(c: Ctx, kind: Source) {
  if (c.support) throw forbidden(NoSupport);
  if (!(await removeConnection(c.db, kind))) throw notFound();
  await audit(c.db, c.user.id, 'connection_removed', null, { kind });
  return { ok: true };
}
for (const kind of SOURCES) r.delete(`/${kind}`, 'owner', (c) => remove(c, kind));

export default r.router;
