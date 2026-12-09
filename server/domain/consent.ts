import type { Db } from '../db.js';
import type { Channel } from './leads.js';
import { logActivity } from './records.js';

export const CHANNELS = ['email', 'sms', 'phone'] as const;
export const CHANNEL_WORD: Record<Channel, string> = { email: 'email', sms: 'text messages', phone: 'calls' };
export const words = (l: readonly Channel[]) => l.map((ch) => CHANNEL_WORD[ch]).join(', ');
type Addressed = { email: string | null; phone: string | null };
export const addressFor = (c: Addressed, ch: Channel) => (ch === 'email' ? c.email : c.phone);

/*
 * opt_outs says which addresses and numbers may not be used, for the whole
 * dealership. The database copies that onto every contact's dnc_* columns and
 * back (migration 004), so the two cannot disagree. This file writes the evidence.
 */
const HAS = (c: string, o: string) => `((${o}.channel = 'email' AND ${c}.email = ${o}.address) OR (${o}.channel <> 'email' AND ${c}.phone = ${o}.address))`;

/** Writes the evidence for every opt-out that covers this contact, on each record with that address, unless it is already there. */
async function fileOptOuts(db: Db, contactId: string, source: string, userId: string | null): Promise<Channel[]> {
  const { rows } = await db.query<{ contact_id: string; channel: Channel }>(
    `INSERT INTO consent_events (contact_id, channel, kind, address, source, user_id)
     SELECT c.id, o.channel, 'withdrawn', o.address, $2, $3 FROM contacts me JOIN opt_outs o ON ${HAS('me', 'o')} JOIN contacts c ON ${HAS('c', 'o')}
     WHERE me.id = $1 AND NOT EXISTS (SELECT 1 FROM consent_events e WHERE e.contact_id = c.id AND e.channel = o.channel AND e.address = o.address AND e.kind = 'withdrawn' AND e.created_at >= o.created_at)
     RETURNING contact_id, channel`, [contactId, source, userId]);
  for (const id of new Set(rows.map((r) => r.contact_id).filter((x) => x !== contactId))) {
    await logActivity(db, id, 'consent', `Do not contact: ${words(rows.filter((r) => r.contact_id === id).map((r) => r.channel))} (asked for on another record with the same details)`, userId);
  }
  return CHANNELS.filter((ch) => rows.some((r) => r.contact_id === contactId && r.channel === ch));
}

/** After a contact was added or got another address: an opt-out that covers it is written down on them too. */
export async function carryOptOuts(db: Db, contactId: string, userId: string | null) {
  const on = await fileOptOuts(db, contactId, 'earlier_record', userId);
  if (on.length) await logActivity(db, contactId, 'consent', `Do not contact (asked before): ${words(on)}`, userId);
}

/** Turns do-not-contact on or off for the addresses on this contact. Returns the channels that really changed. The caller holds their locks and checks permission. */
export async function setOptOuts(db: Db, contactId: string, want: Partial<Record<Channel, boolean>>, source: string, userId: string | null): Promise<{ on: Channel[]; off: Channel[] }> {
  const now = (await db.one<Addressed & Record<string, any>>(`SELECT email, phone, dnc_email, dnc_sms, dnc_phone FROM contacts WHERE id = $1 FOR UPDATE`, [contactId]))!;
  const changed = CHANNELS.filter((ch) => want[ch] !== undefined && want[ch] !== now[`dnc_${ch}`]);
  if (!changed.length) return { on: [], off: [] };
  const on = changed.filter((ch) => want[ch]), off = changed.filter((ch) => !want[ch]);
  for (const ch of off) {
    const address = addressFor(now, ch);
    if (!address) continue;
    const others = (await db.query(`SELECT id FROM contacts WHERE id <> $1 AND ${ch === 'email' ? 'email' : 'phone'} = $2`, [contactId, address])).rows;
    await db.query(`DELETE FROM opt_outs WHERE channel = $1 AND address = $2`, [ch, address]);
    for (const o of others) await logActivity(db, o.id, 'consent', `Do not contact turned off: ${CHANNEL_WORD[ch]} (on another record with the same details)`, userId);
  }
  await db.query(`UPDATE contacts SET ${changed.map((ch) => `dnc_${ch} = ${!!want[ch]}`).join(', ')}, updated_at = now() WHERE id = $1`, [contactId]);
  for (const ch of on.filter((x) => !addressFor(now, x))) await db.query(`INSERT INTO consent_events (contact_id, channel, kind, source, user_id) VALUES ($1, $2, 'withdrawn', $3, $4)`, [contactId, ch, source, userId]);
  if (on.length) {
    await fileOptOuts(db, contactId, source, userId);
    await logActivity(db, contactId, 'consent', `Do not contact: ${words(on)}`, userId);
  }
  if (off.length) await logActivity(db, contactId, 'consent', `Do not contact turned off: ${words(off)}`, userId);
  return { on, off };
}

/** An address somebody opted out with that is not the one on their contact. Returns whether it was new. */
export async function optOutAddress(db: Db, contactId: string, channel: Channel, address: string, source: string, userId: string | null) {
  if (!(await db.query(`INSERT INTO opt_outs (channel, address) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [channel, address])).rowCount) return false;
  await db.query(`INSERT INTO consent_events (contact_id, channel, kind, address, source, user_id) VALUES ($1, $2, 'withdrawn', $3, $4, $5)`, [contactId, channel, address, source, userId]);
  return true;
}

type Evidence = { channel: Channel; type: 'withdrawn' | 'express' | 'implied'; kind: string; wording: string | null; source: string; expires_at: Date | null; created_at: Date; user_id: string | null };
/**
 * What we may do today, per channel. An opt-out beats everything. Otherwise only
 * permission given for the address now on file counts, and only since anyone
 * last asked us to stop using that address. A sale that was undone (dragged to
 * Sold by mistake) is not a purchase.
 */
export async function currentConsent(db: Db, contact: Record<string, any>) {
  const { rows } = await db.query<Evidence>(
    `WITH mine AS (
       SELECT e.*, CASE WHEN kind IN ('withdrawn','express') THEN kind ELSE 'implied' END AS type FROM consent_events e
       WHERE (contact_id = $1 AND (address = CASE channel WHEN 'email' THEN $2::text ELSE $3::text END OR (address IS NULL AND kind = 'withdrawn')))
          OR (kind = 'withdrawn' AND address IN ($2, $3) AND address = CASE channel WHEN 'email' THEN $2 ELSE $3 END)),
     stop AS (SELECT channel, max(created_at) AS at FROM mine WHERE kind = 'withdrawn' GROUP BY channel)
     SELECT DISTINCT ON (m.channel, m.type) m.channel, m.type, m.kind, m.wording, m.source, m.expires_at, m.created_at, m.user_id FROM mine m LEFT JOIN stop s ON s.channel = m.channel
     WHERE m.kind = 'withdrawn' OR ((s.at IS NULL OR m.created_at > s.at) AND (m.kind <> 'implied_purchase' OR EXISTS (
       SELECT 1 FROM deals d JOIN stages g ON g.id = d.stage_id WHERE d.contact_id = $1 AND d.archived_at IS NULL AND g.kind = 'won')))
     ORDER BY m.channel, m.type, CASE WHEN m.type = 'implied' THEN m.expires_at END DESC, m.created_at DESC`, [contact.id, contact.email, contact.phone]);
  return CHANNELS.map((channel) => {
    const of = (type: Evidence['type']) => rows.find((r) => r.channel === channel && r.type === type);
    const blocked = contact[`dnc_${channel}`] as boolean, express = of('express'), implied = of('implied'), stop = of('withdrawn');
    const e = blocked ? stop : express ?? implied ?? stop;
    const status = blocked ? 'blocked' : express ? 'express' : implied ? (+implied.expires_at! > Date.now() ? 'implied' : 'expired') : stop ? 'withdrawn' : 'none';
    return { channel, status, kind: e?.kind ?? null, since: e?.created_at ?? null, expires_at: express ? null : e?.expires_at ?? null, wording: e?.wording ?? null, source: e?.source ?? null, user_id: e?.user_id ?? null };
  });
}
