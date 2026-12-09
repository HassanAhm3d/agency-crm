import { HttpError, api, forbidden, limiter, notFound, type Ctx } from '../http.js';
import { listMembers } from '../platform/core.js';
import { erasePerson } from '../domain/erase.js';
import { contactsCsv, exportDealership, exportPerson } from '../domain/export.js';
import { audit } from '../domain/records.js';

const r = api('/data');
export const BACKUP_DAYS = 35;

const big = limiter(12, 3600_000); // each one reads the whole dealership
/**
 * Big downloads hold their file in memory until it has left, so: one at a time
 * per account, and only a few across the server. A client that stops reading
 * loses its place after `stallMs`; the place is always given back once the file
 * is built AND the connection has closed (finished, dropped or cut off).
 */
export const downloads = {
  perServer: 2, stallMs: 60_000, checkMs: 5_000, longestMs: 30 * 60_000,
  running: () => busy.size,
  /** Tests only: runs once the place is taken, before the file is built. */
  beforeBuild: null as null | ((tenantId: string) => Promise<void>),
};
const busy = new Set<string>();
async function alone<T>(c: Ctx, make: () => Promise<T>): Promise<T> {
  const id = c.tenant.id, res = c.req.res!;
  if (busy.has(id)) throw new HttpError(429, 'busy', 'Your last download is still being prepared or sent. Please wait for it to finish.');
  if (busy.size >= downloads.perServer) throw new HttpError(429, 'busy', 'Other downloads are being prepared. Please try again in a minute.');
  if (res.closed || res.destroyed || c.req.socket.destroyed) throw new HttpError(400, 'gone', 'The connection was closed.'); // no 'close' would come to free the place
  busy.add(id);
  let built = false, closed = false, seen = -1, since = Date.now();
  // Progress = bytes the client has taken. The file goes out in small pieces (http.ts), so this only moves as they read.
  const watch = setInterval(() => {
    if (!res.headersSent) return void (since = Date.now()); // still building: that is our time, not theirs
    const n = res.socket?.bytesWritten ?? 0;
    if (n !== seen) { seen = n; since = Date.now(); } else if (Date.now() - since >= downloads.stallMs) res.destroy();
  }, downloads.checkMs).unref();
  const longest = setTimeout(() => res.destroy(), downloads.longestMs).unref();
  const free = () => { if (built && closed) { busy.delete(id); clearInterval(watch); clearTimeout(longest); } };
  res.once('close', () => { closed = true; free(); });
  try {
    await downloads.beforeBuild?.(id);
    return await make();
  } finally { built = true; free(); }
}
const send = (c: Ctx, name: string, file: Buffer) => c.file(name, 'application/json', file);
const today = (c: Ctx) => new Intl.DateTimeFormat('en-CA', { timeZone: c.tenant.timezone, dateStyle: 'short' }).format(new Date());
const people = async (c: Ctx) => (await listMembers(c.tenant.id)).map(({ id, name, email, role, active }) => ({ id, name, email, role, active }));
const about = (c: Ctx, what: string) => ({
  what, dealership: c.tenant.name, made_at: new Date().toISOString(),
  notes: 'Times are in UTC unless they say otherwise. Money is in cents. "assigned_to", "user_id" and similar are ids of people in "team".',
});

r.get('/contacts.csv', 'owner', async (c) => {
  const out = await alone(c, async () => {
    big.hit(c.tenant.id);
    const names = new Map((await listMembers(c.tenant.id)).map((m) => [m.id, m.name]));
    return contactsCsv(c.db, c.tenant.timezone, (id) => (id ? names.get(id) ?? 'Former teammate' : ''));
  });
  await audit(c.db, c.user.id, 'contacts_exported', null, { contacts: out.count });
  c.file(`contacts-${today(c)}.csv`, 'text/csv', out.file);
});

r.get('/everything.json', 'owner', async (c) => {
  const out = await alone(c, async () => {
    big.hit(c.tenant.id);
    return exportDealership(c.db, { about: about(c, 'Everything this account has in the CRM'), dealership: c.tenant, team: await people(c) });
  });
  await audit(c.db, c.user.id, 'dealership_exported', null, out.counts);
  send(c, `everything-${today(c)}.json`, out.file);
});

/** For when a client asks what we hold about them. */
r.get('/contacts/:contactId', 'manager', async (c) => {
  if (c.support) throw forbidden('Support access can look, but not download client records.');
  const id = c.params.contactId!;
  const team = (await people(c)).map(({ id, name }) => ({ id, name }));
  const out = await exportPerson(c.db, id, { about: about(c, 'Everything held about one person'), team });
  if (!out) throw notFound();
  await audit(c.db, c.user.id, 'person_exported', id, out.counts);
  send(c, `person-${id.slice(0, 8)}-${today(c)}.json`, out.file);
});

r.post('/contacts/:contactId/erase', 'owner', async (c) => {
  const id = c.params.contactId!;
  const out = await erasePerson(c.db, id);
  // The old id stays in the log on purpose.
  await audit(c.db, c.user.id, 'person_erased', id, { deleted: out.deleted, kept: out.kept, mentions: out.elsewhere?.length ?? null });
  const some = !!(out.kept.deals || out.kept.lead_submissions);
  return {
    ok: true, ...out,
    message: [
      'Erased for good.',
      some ? 'Dates, sources and deal values stay in your reports, without anything that says who it was. Any open deal came off the board.' : '',
      `Backups keep the old record for up to ${BACKUP_DAYS} days.`,
      'Their do-not-contact choice is gone too, so take them off any list you might import again.',
      !out.elsewhere ? 'There was too much history to check whether other records mention them, so search for their name.'
        : out.elsewhere.length ? `${out.elsewhere.length === 1 ? 'One other record still mentions' : `${out.elsewhere.length === 50 ? '50 or more' : out.elsewhere.length} other records still mention`} their name, email or number. Search for them to check.` : '',
    ].filter(Boolean).join(' '),
  };
});
export default r.router;
