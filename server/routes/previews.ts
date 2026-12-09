/* Tool previews on a client page (Figma, Google Drive, GitHub): the list, a thumbnail, and "read them again". */
import { forClient, wantAgain } from '../domain/previews.js';
import { SOURCES } from '../connectors/links.js';
import { api, limiter, notFound, type ImageType } from '../http.js';

const r = api('/previews');
const refreshes = limiter(20, 60 * 60_000);

r.get('/contacts/:contactId', 'rep', async (c) => {
  if (!(await c.db.one(`SELECT 1 AS x FROM contacts WHERE id = $1`, [c.params.contactId]))) throw notFound();
  const urls = await forClient(c.db, c.params.contactId!);
  const have = new Set((await c.db.query<{ kind: string }>(`SELECT kind FROM connections`)).rows.map((x) => x.kind));
  const { rows } = await c.db.query(
    `SELECT id, source, url, title, updated_at_remote AS updated_at, summary, coalesce(entries, '[]'::jsonb) AS entries, image IS NOT NULL AS has_image,
       fetched_at, error, wanted_at IS NOT NULL AS waiting
     FROM tool_previews WHERE url = ANY ($1) ORDER BY source, url`, [urls]);
  return { connected: Object.fromEntries(SOURCES.map((s) => [s, have.has(s)])), items: rows };
});

r.get('/:previewId/image', 'rep', async (c) => {
  const p = await c.db.one(`SELECT image, image_type FROM tool_previews WHERE id = $1 AND image IS NOT NULL`, [c.params.previewId]);
  if (!p) throw notFound();
  c.image(p.image as Buffer, p.image_type as ImageType);
});

r.post('/contacts/:contactId/refresh', 'rep', async (c) => {
  if (!(await c.db.one(`SELECT 1 AS x FROM contacts WHERE id = $1`, [c.params.contactId]))) throw notFound();
  refreshes.hit(c.tenant.id);
  return { items: await wantAgain(c.db, c.params.contactId!) };
});

export default r.router;
