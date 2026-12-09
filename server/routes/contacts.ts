import { z } from 'zod';
import { expire } from '../agents/jobs.js';
import { findCity } from '../cities.js';
import { link, links, mergeBusiness } from '../domain/clients.js';
import { CHANNELS, CHANNEL_WORD, addressFor, carryOptOuts, currentConsent, optOutAddress, setOptOuts, words } from '../domain/consent.js';
import { LEAD_SOURCES, createLead, normalizeEmail, normalizePhone, type Channel } from '../domain/leads.js';
import { assertCanEdit, audit, contactForEdit, logActivity, moveDeal, recordTouch } from '../domain/records.js';
import { HttpError, api, atLeast, forbidden, invalid, notFound, type Ctx } from '../http.js';
import { SERVICES, inOrder } from '../services.js';
import { assertCanAssign, cents, likeText, lockBulk, lockPeople, looksLikeEmail, nameOf, optional, phoneDigits, required, text, withoutExtension } from './sales-shared.js';

const r = api('/contacts');
const PAGE = 50, LISTED = 200;
const TOUCHES = ['call', 'text', 'email', 'visit'] as const;
const TOUCH_WORD = { call: 'Called', text: 'Sent a text', email: 'Sent an email', visit: 'Met in person' };
const OPEN_INQUIRY = `SELECT min(received_at) FROM lead_submissions l WHERE l.contact_id = c.id AND l.responded_at IS NULL`;

const emailIn = (raw: string | null | undefined) => {
  const e = normalizeEmail(raw);
  if (e && !looksLikeEmail(e)) throw invalid('That email address does not look right.');
  return e;
};
const phoneIn = (raw: string | null | undefined) => {
  const p = normalizePhone(raw);
  if (raw?.trim() && !p) throw invalid('That phone number does not look right. Use 10 digits, or start with + for another country.');
  return p;
};
const cityIn = (raw: string | null | undefined) => {
  const place = findCity(raw);
  if (raw && !place) throw invalid('Pick a city from the list.');
  return place;
};

// ── Lists ───────────────────────────────────────────────────────────────────
r.get('/', 'rep', async (c) => {
  const q = c.query(z.object({ search: text(100).optional(), filter: z.enum(['', 'waiting', 'mine', 'unassigned', 'archived']).optional(), page: z.coerce.number().int().min(1).max(10_000).default(1) }));
  const where = [q.filter === 'archived' ? 'c.archived_at IS NOT NULL' : 'c.archived_at IS NULL'];
  const params: unknown[] = [];
  const p = (v: unknown) => `$${params.push(v)}`;
  if (q.filter === 'waiting') where.push(`EXISTS (SELECT 1 FROM lead_submissions l WHERE l.contact_id = c.id AND l.responded_at IS NULL)`);
  if (q.filter === 'mine') where.push(`c.assigned_to = ${p(c.user.id)}`);
  if (q.filter === 'unassigned') where.push('c.assigned_to IS NULL');
  if (q.search) {
    const digits = phoneDigits(q.search);
    const words = q.search.split(/\s+/).slice(0, 6).map((w) => `concat_ws(' ', c.name, c.company, c.email) ILIKE ${p(likeText(w))}`).join(' AND ');
    where.push(digits ? `((${words}) OR c.phone LIKE ${p(`%${digits}%`)})` : `(${words})`);
  }
  const from = `FROM contacts c WHERE ${where.join(' AND ')}`;
  const total = (await c.db.one(`SELECT count(*)::int AS n ${from}`, params))!.n;
  const rows = await c.db.query(
    `SELECT c.id, c.name, c.company, c.email, c.phone, c.city, c.source, c.interest, c.assigned_to, c.dnc_email, c.dnc_sms, c.dnc_phone, c.last_activity_at, c.archived_at, c.created_at,
       (${OPEN_INQUIRY}) AS waiting_since, d.title AS deal_title, d.value_cents, d.stage_id
     FROM (SELECT * ${from}) c
     LEFT JOIN LATERAL (SELECT title, value_cents, stage_id FROM deals x WHERE x.contact_id = c.id AND x.archived_at IS NULL ORDER BY x.closed_at IS NULL DESC, x.created_at DESC LIMIT 1) d ON true
     ORDER BY ${q.filter === 'waiting' ? 'waiting_since,' : ''} c.last_activity_at DESC, c.id LIMIT ${PAGE} OFFSET ${(q.page - 1) * PAGE}`, params);
  return { contacts: rows.rows, total, page: q.page, page_size: PAGE };
});

/** Who already has this phone or email. Asked before adding someone, so archived people count too. */
r.get('/match', 'rep', async (c) => {
  const q = c.query(z.object({ email: text(200).optional(), phone: text(60).optional(), except: z.uuid().optional() }));
  const email = normalizeEmail(q.email), phone = normalizePhone(q.phone);
  if (!email && !phone) return { matches: [] };
  const m = await c.db.query(
    `SELECT id, name, email, phone, assigned_to, archived_at, (phone IS NOT NULL AND phone = $2) AS same_phone, (email IS NOT NULL AND email = $1) AS same_email
     FROM contacts WHERE (email = $1 OR phone = $2) AND id IS DISTINCT FROM $3 ORDER BY archived_at IS NOT NULL, (phone IS NOT DISTINCT FROM $2) DESC, last_activity_at DESC LIMIT 5`, [email, phone, q.except ?? null]);
  return { matches: m.rows };
});

/** People sharing a phone or email, in groups. */
r.get('/duplicates', 'manager', async (c) => {
  const shared = (col: string) => `c.${col} IN (SELECT ${col} FROM contacts WHERE archived_at IS NULL AND ${col} IS NOT NULL GROUP BY ${col} HAVING count(*) > 1)`;
  const { rows } = await c.db.query(
    `SELECT c.id, c.name, c.company, c.email, c.phone, c.city, c.source, c.interest, c.assigned_to, c.created_at, c.last_activity_at,
       (SELECT count(*)::int FROM deals d WHERE d.contact_id = c.id) AS deals, (SELECT count(*)::int FROM activities a WHERE a.contact_id = c.id) AS activities
     FROM contacts c WHERE c.archived_at IS NULL AND (${shared('phone')} OR ${shared('email')}) ORDER BY c.created_at, c.id LIMIT 1000`);
  const groups: (typeof rows)[] = [];
  for (const p of rows) {
    const same = groups.filter((g) => g.some((x) => (p.phone && x.phone === p.phone) || (p.email && x.email === p.email)));
    const joined = [...same.flat(), p];
    for (const g of same) groups.splice(groups.indexOf(g), 1);
    groups.push(joined);
  }
  return { groups: groups.filter((g) => g.length > 1) };
});

// ── Adding ──────────────────────────────────────────────────────────────────
const askedUsToStop = (ch: Channel) => invalid(`They asked for no ${CHANNEL_WORD[ch]}. A manager has to turn that off first.`);
const Express = z.object({ channels: z.array(z.enum(CHANNELS)).min(1).max(3), wording: required(1000) });

r.post('/', 'rep', async (c) => {
  const b = c.body(z.object({
    name: required(120), company: optional(120), email: optional(200), phone: optional(60), city: optional(80), interest: optional(200), message: optional(4000),
    source: z.enum(LEAD_SOURCES).exclude(['import']).default('manual'),
    contacted_us: z.boolean(), replied: z.enum(TOUCHES).nullish(),
    express: Express.optional(),
    open_deal: z.boolean().default(false), value_cents: cents.default(0), stage_id: z.uuid().optional(),
    assigned_to: z.uuid().nullable().optional(),
    /** The person was shown the existing client and chose to add this to them. */
    use_existing: z.boolean().default(false),
  }));
  const email = emailIn(b.email), phone = phoneIn(b.phone), place = cityIn(b.city);
  const owner = b.assigned_to === undefined ? (c.user.role === 'rep' ? c.user.id : null) : b.assigned_to;
  await assertCanAssign(c, null, owner);
  for (const ch of b.express?.channels ?? []) if (!(ch === 'email' ? email : phone)) throw invalid(`Add ${ch === 'email' ? 'an email address' : 'a phone number'} to record permission for ${CHANNEL_WORD[ch]}.`);
  if (b.stage_id && !(await c.db.one(`SELECT 1 AS x FROM stages WHERE id = $1 AND kind = 'open' AND archived_at IS NULL`, [b.stage_id]))) throw invalid('Pick an open stage for a new deal.');
  await lockPeople(c.db, [{ email, phone }]);

  const lead = await createLead(c.db, {
    name: b.name, email, phone, city: place?.city, source: b.source, interest: b.interest, message: b.message,
    valueCents: b.value_cents, assignedTo: owner, express: b.express, inquiry: b.contacted_us, openDeal: b.open_deal,
  }, c.user.id);
  const contact = (await c.db.one(`SELECT * FROM contacts WHERE id = $1`, [lead.contactId]))!;
  // Throwing undoes everything createLead just did.
  if (!lead.isNew) {
    if (!b.use_existing) throw new HttpError(409, 'duplicate', `${contact.name} already has this phone or email.`);
    assertCanEdit(c, contact.assigned_to);
  }
  for (const ch of b.express?.channels ?? []) if (contact[`dnc_${ch}`]) throw askedUsToStop(ch);
  if (lead.isNew) {
    if (b.company) await c.db.query(`UPDATE contacts SET company = $2 WHERE id = $1`, [lead.contactId, b.company]);
    if (b.stage_id && lead.dealId) await moveDeal(c.db, lead.dealId, b.stage_id, c.user.id);
    if (!b.contacted_us && b.message) await logActivity(c.db, lead.contactId, 'note', b.message, c.user.id);
  }
  if (b.replied) {
    await logActivity(c.db, lead.contactId, b.replied, TOUCH_WORD[b.replied], c.user.id);
    await recordTouch(c.db, lead.contactId, c.user.id);
  }
  return { contact: await c.db.one(`SELECT * FROM contacts WHERE id = $1`, [lead.contactId]), deal_id: lead.dealId, is_new: lead.isNew };
});

const cell = z.string().max(200_000).transform((s) => s.replaceAll('\0', '').trim()).optional(); // length is judged per row, below
const ImportRow = z.object({ row: z.number().int(), name: cell, company: cell, email: cell, phone: cell, city: cell, address: cell, interest: cell, notes: cell, opted_out: cell, value: cell });
type Result = { row: number; status: 'added' | 'matched' | 'skipped'; name: string; contact_id?: string; reason?: string; notes: string[] };

/**
 * One batch of a spreadsheet. Existing people are never changed, except that an
 * opt-out in the file is respected. Nothing here grants consent, and running
 * the same file again adds nothing.
 */
r.post('/import', 'manager', async (c) => {
  const b = c.body(z.object({ rows: z.array(ImportRow).min(1).max(500), open_deals: z.boolean().default(false), assigned_to: z.uuid().nullable().default(null) }));
  await assertCanAssign(c, null, b.assigned_to);
  const rows = b.rows.map((x) => ({ ...x, mail: normalizeEmail(x.email), tel: x.phone && x.phone.length <= 60 ? normalizePhone(withoutExtension(x.phone)) : null }));
  for (const x of rows) if (x.mail && !looksLikeEmail(x.mail)) x.mail = null;
  await lockBulk(c.db);
  await lockPeople(c.db, rows.map((x) => ({ email: x.mail, phone: x.tel })));

  const results: Result[] = [];
  for (const x of rows) {
    const name = x.name ?? '', notes: string[] = [];
    const done = (status: Result['status'], more: Partial<Result> = {}) => void results.push({ row: x.row, status, name: name.slice(0, 120), notes, ...more });
    if (!name) { done('skipped', { reason: 'No name' }); continue; }
    if (name.length > 120) { done('skipped', { reason: 'The name is too long' }); continue; }
    if (!x.mail && !x.tel) { done('skipped', { reason: x.email || x.phone ? 'The phone or email is not usable' : 'No phone or email' }); continue; }
    if (x.email && !x.mail) notes.push('Email was not usable, left out');
    if (x.phone && !x.tel) notes.push('Phone was not usable, left out');
    const optOut = !!x.opted_out && !/^(no?|false|0|-|n\/a|none)$/i.test(x.opted_out);

    let contact = await c.db.one(
      `SELECT id, name, archived_at FROM contacts WHERE phone = $1 OR email = $2 ORDER BY archived_at IS NOT NULL, (phone IS NOT DISTINCT FROM $1) DESC, last_activity_at DESC LIMIT 1`, [x.tel, x.mail]);
    if (contact) done('matched', { contact_id: contact.id, reason: `Already here as ${contact.name}${contact.archived_at ? ' (archived)' : ''}` });
    else {
      const value = Math.round(Number((x.value ?? '').slice(0, 60).replace(/[$,\s]/g, '')) * 100);
      const valueOk = Number.isFinite(value) && value >= 0 && value <= 100_000_000_000;
      if (b.open_deals && x.value && !valueOk) notes.push('Price was not a number, left at $0');
      const city = x.city?.split(',')[0];
      if (city && !findCity(city)) notes.push('City is not on our list, left blank');
      if ((x.interest?.length ?? 0) > 200) notes.push('What they need was shortened');
      if ((x.address?.length ?? 0) > 200) notes.push('Address was shortened');
      if ((x.company?.length ?? 0) > 120) notes.push('Company was shortened');
      if ((x.notes?.length ?? 0) > 4000) notes.push('Notes were shortened');
      const lead = await createLead(c.db, { name, email: x.mail, phone: x.tel, city, source: 'import', interest: x.interest?.slice(0, 200) || null, assignedTo: b.assigned_to, valueCents: valueOk ? value : 0, inquiry: false, openDeal: b.open_deals }, c.user.id);
      if (x.address || x.company) await c.db.query(`UPDATE contacts SET address = $2, company = $3 WHERE id = $1`, [lead.contactId, x.address?.slice(0, 200) || null, x.company?.slice(0, 120) || null]);
      if (x.notes) await logActivity(c.db, lead.contactId, 'note', x.notes, c.user.id);
      contact = { id: lead.contactId };
      done('added', { contact_id: lead.contactId });
    }
    if (optOut) {
      let fresh = await changeOptOuts(c, contact!.id, { email: true, sms: true, phone: true }, 'import');
      // The file may have another address for them than we do. That one is off limits too.
      for (const ch of CHANNELS) {
        const address = addressFor({ email: x.mail, phone: x.tel }, ch);
        if (address && (await optOutAddress(c.db, contact!.id, ch, address, 'import', c.user.id))) fresh = true;
      }
      if (fresh) notes.push('Marked do not contact');
    }
  }
  const n = (s: Result['status']) => results.filter((x) => x.status === s).length;
  const counts = { added: n('added'), matched: n('matched'), skipped: n('skipped') };
  await audit(c.db, c.user.id, 'contacts_imported', null, counts);
  return { ...counts, results };
});

// ── One person ──────────────────────────────────────────────────────────────
r.get('/:contactId', 'rep', async (c) => {
  const id = [c.params.contactId];
  const contact = await c.db.one(`SELECT * FROM contacts WHERE id = $1`, id);
  if (!contact) throw notFound();
  // At most this many of each, so one overfilled client cannot exhaust the server. `totals` says how many there really are.
  const list = async (sql: string) => (await c.db.query(`${sql} LIMIT ${LISTED}`, id)).rows;
  const deals = await list(
    `SELECT d.*, s.name AS stage, s.kind AS stage_kind, s.position AS stage_position FROM deals d JOIN stages s ON s.id = d.stage_id WHERE d.contact_id = $1
     ORDER BY d.archived_at IS NOT NULL, d.closed_at IS NOT NULL, d.created_at DESC`);
  const tasks = await list(`SELECT * FROM tasks WHERE contact_id = $1 ORDER BY done_at IS NOT NULL, done_at DESC, due_at NULLS LAST, created_at`);
  const activities = await list(`SELECT id, kind, body, user_id, created_at FROM activities WHERE contact_id = $1 ORDER BY created_at DESC, (kind = 'created'), id`);
  const submissions = await list(`SELECT id, deal_id, source, page, interest, message, received_at, responded_at, responded_by FROM lead_submissions WHERE contact_id = $1 ORDER BY responded_at IS NOT NULL, received_at DESC`);
  const consent_events = await list(`SELECT id, channel, kind, address, wording, source, expires_at, user_id, created_at FROM consent_events WHERE contact_id = $1 ORDER BY created_at DESC, (kind = 'withdrawn') DESC`);
  const { waiting_since, ...totals } = (await c.db.one(
    `SELECT (SELECT count(*)::int FROM deals WHERE contact_id = c.id) AS deals, (SELECT count(*)::int FROM tasks WHERE contact_id = c.id) AS tasks,
       (SELECT count(*)::int FROM activities WHERE contact_id = c.id) AS activities, (SELECT count(*)::int FROM lead_submissions WHERE contact_id = c.id) AS submissions,
       (SELECT count(*)::int FROM consent_events WHERE contact_id = c.id) AS consent_events,
       (SELECT count(*)::int FROM lead_submissions WHERE contact_id = c.id AND responded_at IS NULL) AS waiting, (${OPEN_INQUIRY}) AS waiting_since
     FROM contacts c WHERE c.id = $1`, id))!;
  return { contact, deals, tasks, activities, submissions, consent: await currentConsent(c.db, contact), consent_events, totals, waiting_since };
});

/** Anyone who may change the client can turn one on; only a manager turns it off. */
async function changeOptOuts(c: Ctx, contactId: string, want: Partial<Record<Channel, boolean>>, source: string) {
  const { on, off } = await setOptOuts(c.db, contactId, want, source, c.user.id);
  if (off.length && !atLeast(c.user.role, 'manager')) throw forbidden('Only a manager can turn do not contact off.');
  if (on.length || off.length) await audit(c.db, c.user.id, 'do_not_contact_changed', contactId, { on, off });
  return on.length + off.length > 0;
}

r.patch('/:contactId', 'rep', async (c) => {
  const b = c.body(z.object({
    name: required(120).optional(), email: optional(200), phone: optional(60), city: optional(80), address: optional(200), interest: optional(200),
    assigned_to: z.uuid().nullable().optional(), dnc_email: z.boolean().optional(), dnc_sms: z.boolean().optional(), dnc_phone: z.boolean().optional(),
    company: optional(120), website: link.optional(), socials: links.optional(), budget: optional(200), billing_note: optional(1000), services: z.array(z.enum(SERVICES)).max(SERVICES.length).transform(inOrder).optional(),
  }));
  const email = emailIn(b.email), phone = phoneIn(b.phone);
  // Addresses are locked before the record, in the same order as a new lead, so an opt-out cannot slip past a change of address.
  const seen = await c.db.one<{ email: string | null; phone: string | null }>(`SELECT email, phone FROM contacts WHERE id = $1`, [c.params.contactId]);
  if (!seen) throw notFound();
  await lockPeople(c.db, [seen, { email, phone }]);
  const now = await contactForEdit(c, c.params.contactId!);
  if (now.email !== seen.email || now.phone !== seen.phone) throw new HttpError(409, 'changed', 'Someone just changed this client. Refresh and try again.');
  const next = {
    name: b.name ?? now.name,
    email: b.email === undefined ? now.email : email,
    phone: b.phone === undefined ? now.phone : phone,
    interest: b.interest === undefined ? now.interest : b.interest,
    address: b.address === undefined ? now.address : b.address, // the pin on the map is only ever moved by hand
    company: b.company === undefined ? now.company : b.company,
    website: b.website === undefined ? now.website : b.website,
    socials: b.socials ?? now.socials,
    services: b.services ?? now.services,
    budget: b.budget === undefined ? now.budget : b.budget,
    billing_note: b.billing_note === undefined ? now.billing_note : b.billing_note,
  };
  const place = b.city === undefined || b.city === now.city ? { city: now.city, lat: now.lat, lng: now.lng } : cityIn(b.city) ?? { city: null, lat: null, lng: null };
  const owner = b.assigned_to === undefined ? now.assigned_to : b.assigned_to;
  await assertCanAssign(c, now.assigned_to, owner);

  const edits = ([['Name', now.name, next.name], ['Email', now.email, next.email], ['Phone', now.phone, next.phone], ['City', now.city, place.city], ['Address', now.address, next.address], ['Looking for', now.interest, next.interest],
    ['Company', now.company, next.company], ['Website', now.website, next.website], ['Social links', now.socials.join(', '), next.socials.join(', ')], ['Services', inOrder(now.services).join(', '), next.services.join(', ')],
    ['Budget', now.budget, next.budget], ['Billing note', now.billing_note, next.billing_note]] as const)
    .filter(([, a, z]) => a !== z).map(([label, a, z]) => `${label}: ${a || 'blank'} → ${z || 'blank'}`);
  if (edits.length) {
    await c.db.query(`UPDATE contacts SET name = $2, email = $3, phone = $4, interest = $5, city = $6, lat = $7, lng = $8, address = $9, company = $10, website = $11, socials = $12, services = $13, budget = $14, billing_note = $15, updated_at = now() WHERE id = $1`,
      [now.id, next.name, next.email, next.phone, next.interest, place.city, place.lat, place.lng, next.address, next.company, next.website, next.socials, next.services, next.budget, next.billing_note]);
    await logActivity(c.db, now.id, 'edited', edits.join('\n'), c.user.id);
    await carryOptOuts(c.db, now.id, c.user.id);
  }
  if (owner !== now.assigned_to) {
    await c.db.query(`UPDATE contacts SET assigned_to = $2, updated_at = now() WHERE id = $1`, [now.id, owner]);
    // Their open deals go with them, unless somebody else is working one.
    await c.db.query(`UPDATE deals SET assigned_to = $2, updated_at = now() WHERE contact_id = $1 AND closed_at IS NULL AND assigned_to IS NOT DISTINCT FROM $3`, [now.id, owner, now.assigned_to]);
    await logActivity(c.db, now.id, 'assigned', `Given to ${await nameOf(c, owner)}`, c.user.id);
  }
  await changeOptOuts(c, now.id, { email: b.dnc_email, sms: b.dnc_sms, phone: b.dnc_phone }, 'staff');
  return { contact: await c.db.one(`SELECT * FROM contacts WHERE id = $1`, [now.id]) };
});

/** Something that happened. Calls, texts, emails and visits answer the client; a note does not. */
r.post('/:contactId/log', 'rep', async (c) => {
  const b = c.body(z.object({ kind: z.enum(['note', ...TOUCHES]), body: text(4000).default('') }));
  const contact = await contactForEdit(c, c.params.contactId!);
  if (b.kind === 'note') {
    if (!b.body) throw invalid('Write the note first.');
    await logActivity(c.db, contact.id, 'note', b.body, c.user.id);
    await c.db.query(`UPDATE contacts SET last_activity_at = now() WHERE id = $1`, [contact.id]);
  } else {
    await logActivity(c.db, contact.id, b.kind, b.body || TOUCH_WORD[b.kind], c.user.id);
    await recordTouch(c.db, contact.id, c.user.id);
  }
  return { ok: true };
});

/** Permission the client really gave, in the exact words they agreed to. */
r.post('/:contactId/consent', 'rep', async (c) => {
  const b = c.body(Express);
  const contact = await contactForEdit(c, c.params.contactId!);
  for (const ch of new Set(b.channels)) {
    if (contact[`dnc_${ch}`]) throw askedUsToStop(ch);
    if (!(ch === 'email' ? contact.email : contact.phone)) throw invalid(`Add ${ch === 'email' ? 'an email address' : 'a phone number'} first.`);
    await c.db.query(`INSERT INTO consent_events (contact_id, channel, kind, address, wording, source, user_id) VALUES ($1, $2, 'express', $3, $4, 'staff', $5)`, [contact.id, ch, ch === 'email' ? contact.email : contact.phone, b.wording, c.user.id]);
  }
  await logActivity(c.db, contact.id, 'consent', `Gave permission for ${words([...new Set(b.channels)])}: “${b.wording}”`, c.user.id);
  return { ok: true };
});

/** Archiving takes deals off the board and restoring puts them back, so a rep must be allowed to change those deals too. */
async function assertTheirDeals(c: Ctx, contactId: string, which: string) {
  if (atLeast(c.user.role, 'manager')) return;
  const other = (await c.db.query(`SELECT assigned_to FROM deals WHERE contact_id = $1 AND ${which} FOR UPDATE`, [contactId])).rows.find((d) => d.assigned_to && d.assigned_to !== c.user.id);
  if (other) throw forbidden(`${await nameOf(c, other.assigned_to)} has a deal with this client. Ask a manager.`);
}
// Open deals leave the board with the person and come back with them; the shared timestamp marks which ones.
r.post('/:contactId/archive', 'rep', async (c) => {
  const contact = await contactForEdit(c, c.params.contactId!);
  if (contact.archived_at) return { ok: true };
  await assertTheirDeals(c, contact.id, 'closed_at IS NULL AND archived_at IS NULL');
  await c.db.query(`UPDATE contacts SET archived_at = now(), updated_at = now() WHERE id = $1`, [contact.id]);
  const deals = await c.db.query(`UPDATE deals SET archived_at = now() WHERE contact_id = $1 AND closed_at IS NULL AND archived_at IS NULL`, [contact.id]);
  await logActivity(c.db, contact.id, 'edited', 'Archived', c.user.id);
  await audit(c.db, c.user.id, 'contact_archived', contact.id, { deals: deals.rowCount });
  return { ok: true };
});
r.post('/:contactId/restore', 'rep', async (c) => {
  const contact = await contactForEdit(c, c.params.contactId!);
  if (!contact.archived_at) return { ok: true };
  await assertTheirDeals(c, contact.id, 'archived_at = (SELECT archived_at FROM contacts WHERE id = $1)');
  const deals = await c.db.query(`UPDATE deals d SET archived_at = NULL FROM contacts c WHERE c.id = $1 AND d.contact_id = c.id AND d.archived_at = c.archived_at`, [contact.id]);
  await c.db.query(`UPDATE contacts SET archived_at = NULL, last_activity_at = now(), updated_at = now() WHERE id = $1`, [contact.id]);
  await logActivity(c.db, contact.id, 'edited', 'Restored', c.user.id);
  await audit(c.db, c.user.id, 'contact_restored', contact.id, { deals: deals.rowCount });
  return { ok: true };
});

/** Folds `other_id` into this contact and removes the emptied record. */
r.post('/:contactId/merge', 'manager', async (c) => {
  const b = c.body(z.object({ other_id: z.uuid() }));
  const ids = [c.params.contactId!, b.other_id];
  if (ids[0] === ids[1]) throw invalid('Pick two different clients.');
  // Same order as imports and new leads: otherwise a lead arriving mid-merge could be lost.
  await lockBulk(c.db);
  await lockPeople(c.db, (await c.db.query<{ email: string | null; phone: string | null }>(`SELECT email, phone FROM contacts WHERE id = ANY ($1::uuid[])`, [ids])).rows);
  const both = (await c.db.query(`SELECT * FROM contacts WHERE id = ANY ($1::uuid[]) ORDER BY id FOR UPDATE`, [ids])).rows;
  const keep = both.find((x) => x.id === ids[0]), gone = both.find((x) => x.id === ids[1]);
  if (!keep || !gone) throw notFound();
  if (keep.archived_at || gone.archived_at) throw invalid('One of these is archived. Restore it before merging.');

  const moved: Record<string, number> = {};
  for (const table of ['deals', 'tasks', 'work_items', 'meetings', 'contracts', 'client_agents', 'client_links', 'activities', 'lead_submissions', 'agent_runs', 'approvals']) moved[table] = (await c.db.query(`UPDATE ${table} SET contact_id = $1 WHERE contact_id = $2`, [keep.id, gone.id])).rowCount;
  // One draft per client waits at a time: the newest stays.
  await expire(c.db, `contact_id = $1 AND status = 'waiting' AND id <> (SELECT id FROM approvals WHERE contact_id = $1 AND status = 'waiting' ORDER BY created_at DESC, id LIMIT 1)`, [keep.id]);
  await c.db.query(`UPDATE agent_runs SET summary = replace(summary, $1, $2) WHERE strpos(summary, $1) > 0`, [`[[${gone.id}]]`, `[[${keep.id}]]`]);
  // Consent evidence cannot be edited, so each row is re-filed with its own id, date and wording.
  const cols = 'id, channel, kind, address, wording, source, expires_at, user_id, created_at';
  moved.consent_events = (await c.db.query(`WITH old AS (DELETE FROM consent_events WHERE contact_id = $2 RETURNING ${cols}) INSERT INTO consent_events (contact_id, ${cols}) SELECT $1, ${cols} FROM old`, [keep.id, gone.id])).rowCount;

  const place = keep.city ? keep : gone;
  // An address and its pin belong together, so both come from one record: the one with a pin, the kept one first.
  const spot = [keep, gone].find((x) => x.pin_lat !== null) ?? (keep.address ? keep : gone), otherAddress = spot === keep ? gone.address : keep.address;
  await c.db.query(
    `UPDATE contacts SET email = $2, phone = $3, city = $4, lat = $5, lng = $6, interest = $7, assigned_to = $8, dnc_email = $9, dnc_sms = $10, dnc_phone = $11,
       created_at = least(created_at, $12), last_activity_at = greatest(last_activity_at, $13),
       address = $14, pin_lat = $15, pin_lng = $16, updated_at = now() WHERE id = $1`,
    [keep.id, keep.email ?? gone.email, keep.phone ?? gone.phone, place.city, place.lat, place.lng, keep.interest ?? gone.interest, keep.assigned_to ?? gone.assigned_to,
      keep.dnc_email || gone.dnc_email, keep.dnc_sms || gone.dnc_sms, keep.dnc_phone || gone.dnc_phone, gone.created_at, gone.last_activity_at,
      spot.address, spot.pin_lat, spot.pin_lng]);
  // Details that did not fit stay readable on the timeline.
  const business = await mergeBusiness(c.db, keep as any, gone as any);
  const rest = ([['Email', keep.email, gone.email], ['Phone', keep.phone, gone.phone], ['City', keep.city, gone.city], ['Address', spot.address ?? 'none', otherAddress], ['What they need', keep.interest, gone.interest]] as const)
    .filter(([, a, z]) => z && a && a !== z).map(([label, , z]) => `${label}: ${z}`).concat(business);
  await logActivity(c.db, keep.id, 'merged', [`Merged with ${gone.name}`, ...(rest.length ? ['Also on record before:', ...rest] : [])].join('\n'), c.user.id);
  await c.db.query(`DELETE FROM contacts WHERE id = $1`, [gone.id]);
  // Permission stays with the address it was given for. A "stop" covers the address we keep too.
  await carryOptOuts(c.db, keep.id, c.user.id);
  await audit(c.db, c.user.id, 'contacts_merged', keep.id, { removed: gone.id, ...moved });
  return { contact: await c.db.one(`SELECT * FROM contacts WHERE id = $1`, [keep.id]) };
});
export default r.router;
