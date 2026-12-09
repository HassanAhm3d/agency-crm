/* Pictures of a client's websites: the list for a client page, one picture, and "take them again". */
import { config } from '../config.js';
import { addressesOf, wantAgain } from '../domain/pictures.js';
import { api, HttpError, limiter, notFound } from '../http.js';

const r = api('/pictures');
const refreshes = limiter(20, 60 * 60_000);

r.get('/contacts/:contactId', 'rep', async (c) => {
  if (!(await c.db.one(`SELECT 1 AS x FROM contacts WHERE id = $1`, [c.params.contactId]))) throw notFound();
  const urls = await addressesOf(c.db, c.params.contactId!);
  const { rows } = await c.db.query(
    `SELECT id, url, view, taken_at, error, tries, wanted_at IS NOT NULL AS waiting, image IS NOT NULL AS has_image
     FROM site_pictures WHERE url = ANY ($1) ORDER BY url, view`, [urls]);
  return { on: !!config.pictures, urls, pictures: rows };
});

r.get('/:pictureId/image', 'rep', async (c) => {
  const p = await c.db.one(`SELECT image FROM site_pictures WHERE id = $1 AND image IS NOT NULL`, [c.params.pictureId]);
  if (!p) throw notFound();
  c.image(p.image as Buffer);
});

r.post('/contacts/:contactId/refresh', 'rep', async (c) => {
  if (!(await c.db.one(`SELECT 1 AS x FROM contacts WHERE id = $1`, [c.params.contactId]))) throw notFound();
  if (!config.pictures) throw new HttpError(409, 'pictures_off', 'Website pictures are not switched on for this CRM.');
  refreshes.hit(c.tenant.id);
  return { addresses: await wantAgain(c.db, c.params.contactId!) };
});

export default r.router;
