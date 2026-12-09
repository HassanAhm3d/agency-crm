import type { Db } from '../db.js';
import { findCity } from '../cities.js';
import { addressFor, carryOptOuts } from './consent.js';
import { logActivity } from './records.js';

export function normalizePhone(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const digits = raw.replace(/\D/g, '');
  if (raw.trim().startsWith('+')) return digits.length >= 8 && digits.length <= 15 ? `+${digits}` : null;
  if (digits.length === 10) return `+1${digits}`;
  return digits.length === 11 && digits.startsWith('1') ? `+${digits}` : null;
}
export const normalizeEmail = (raw: string | null | undefined) => raw?.trim().toLowerCase() || null;

export const LEAD_SOURCES = ['website', 'phone', 'facebook', 'instagram', 'walk_in', 'referral', 'import', 'manual'] as const;
export type LeadSource = (typeof LEAD_SOURCES)[number];
export type Channel = 'email' | 'sms' | 'phone';
export type LeadInput = {
  name: string;
  email?: string | null;
  phone?: string | null;
  city?: string | null;
  source: LeadSource;
  interest?: string | null;
  message?: string | null;
  page?: string | null;
  raw?: unknown;
  idempotencyKey?: string | null;
  valueCents?: number;
  assignedTo?: string | null;
  /** Express consent the person gave, with the exact words they agreed to. */
  express?: { channels: Channel[]; wording: string };
  /** They contacted us: starts the reply clock and six months of implied consent (CASL). False for import or cold entry. */
  inquiry: boolean;
  /** False = contact only (e.g. importing an old customer list). */
  openDeal?: boolean;
};

const fingerprint = (p: string) => `encode(sha256(convert_to(app_tenant()::text || ':' || ${p}::text, 'UTF8')), 'hex')`;

/**
 * The one way a lead enters: matches an existing contact by phone or email
 * (never changing their details or opt-outs), opens a deal if none is open,
 * and records the inquiry and consent. Safe to repeat with the same
 * idempotency key, of which only a fingerprint is kept. An address that was
 * opted out, on any record, is opted out on a new one too (migration 004).
 */
export async function createLead(db: Db, l: LeadInput, userId: string | null): Promise<{ contactId: string; dealId: string | null; isNew: boolean; duplicate: boolean }> {
  const email = normalizeEmail(l.email), phone = normalizePhone(l.phone);
  // Two simultaneous submissions for the same person must not both create them.
  const keys = [l.idempotencyKey && `i:${l.idempotencyKey}`, email && `e:${email}`, phone && `p:${phone}`].filter((k): k is string => !!k).sort();
  for (const key of keys) await db.query(`SELECT pg_advisory_xact_lock(hashtextextended(app_tenant()::text || $1, 0))`, [key]);
  if (l.idempotencyKey) {
    const seen = await db.one(`SELECT contact_id, deal_id FROM lead_submissions WHERE idempotency_key = ${fingerprint('$1')}`, [l.idempotencyKey]);
    if (seen) return { contactId: seen.contact_id, dealId: seen.deal_id, isNew: false, duplicate: true };
  }

  let contact = email || phone
    ? await db.one(
      `SELECT id, assigned_to, email, phone FROM contacts WHERE archived_at IS NULL AND (phone = $1 OR email = $2)
       ORDER BY (phone IS NOT DISTINCT FROM $1) DESC, last_activity_at DESC LIMIT 1`, [phone, email])
    : null;
  const isNew = !contact;
  if (!contact) {
    const place = findCity(l.city);
    contact = (await db.one(
      `INSERT INTO contacts (name, email, phone, city, lat, lng, source, interest, assigned_to) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id, assigned_to, email, phone`,
      [l.name.trim(), email, phone, place?.city ?? null, place?.lat ?? null, place?.lng ?? null, l.source, l.interest ?? null, l.assignedTo ?? null]))!;
    await logActivity(db, contact.id, 'created', `Added (${l.source.replace('_', ' ')})`, userId);
  } else {
    await db.query(`UPDATE contacts SET last_activity_at = now() WHERE id = $1`, [contact.id]);
  }
  const contactId = contact.id as string;

  let dealId: string | null = null;
  if (l.openDeal !== false) {
    const open = await db.one(`SELECT id FROM deals WHERE contact_id = $1 AND closed_at IS NULL AND archived_at IS NULL ORDER BY created_at DESC LIMIT 1`, [contactId]);
    dealId = open?.id ?? (await openDeal(db, { contactId, title: l.interest?.trim() || l.name.trim(), valueCents: l.valueCents, assignedTo: contact.assigned_to }, userId));
  }

  // Consent covers the address or number they gave, so it counts only where that is the one on file.
  const gave = (ch: Channel) => (ch === 'email' ? !!email && contact.email === email : !!phone && contact.phone === phone);
  if (l.inquiry) {
    await db.query(
      `INSERT INTO lead_submissions (contact_id, deal_id, source, page, interest, message, raw, idempotency_key) VALUES ($1,$2,$3,$4,$5,$6,$7,${fingerprint('$8')})`,
      [contactId, dealId, l.source, l.page ?? null, l.interest ?? null, l.message ?? null, l.raw ? JSON.stringify(l.raw) : null, l.idempotencyKey ?? null]);
    await logActivity(db, contactId, 'inquiry', l.message?.trim() || l.interest?.trim() || 'New inquiry', null);
    for (const ch of (['email', 'sms', 'phone'] as const).filter(gave)) {
      await db.query(`INSERT INTO consent_events (contact_id, channel, kind, address, source, expires_at) VALUES ($1, $2, 'implied_inquiry', $3, $4, now() + interval '6 months')`, [contactId, ch, addressFor({ email, phone }, ch), l.source]);
    }
  }
  for (const ch of (l.express?.channels ?? []).filter(gave)) {
    await db.query(`INSERT INTO consent_events (contact_id, channel, kind, address, wording, source, user_id) VALUES ($1, $2, 'express', $3, $4, $5, $6)`, [contactId, ch, addressFor({ email, phone }, ch), l.express!.wording, l.source, userId]);
  }
  if (isNew) await carryOptOuts(db, contactId, userId);
  return { contactId, dealId, isNew, duplicate: false };
}

/** Opens a deal at the top of a stage (the first open stage by default) and records its first history row. */
export async function openDeal(db: Db, d: { contactId: string; title: string; valueCents?: number; assignedTo?: string | null; stageId?: string }, userId: string | null): Promise<string> {
  const insert = () => db.one(
    `INSERT INTO deals (contact_id, stage_id, title, value_cents, assigned_to, position)
     SELECT $1, s.id, $2, $3, $4, coalesce((SELECT min(position) FROM deals WHERE stage_id = s.id), 0) - 1
     FROM stages s WHERE s.kind = 'open' AND s.archived_at IS NULL AND ($5::uuid IS NULL OR s.id = $5) ORDER BY s.position LIMIT 1 FOR SHARE OF s
     RETURNING id, stage_id`, [d.contactId, d.title.slice(0, 200), d.valueCents ?? 0, d.assignedTo ?? null, d.stageId ?? null]);
  const row = (await insert()) ?? (await insert()); // the stage may have been archived while we waited for it
  if (!row) throw new Error('no open stage to put the deal in');
  await db.query(`INSERT INTO deal_events (deal_id, to_stage_id, user_id) VALUES ($1, $2, $3)`, [row.id, row.stage_id, userId]);
  return row.id;
}
