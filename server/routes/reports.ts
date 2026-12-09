import { z } from 'zod';
import type { Db } from '../db.js';
import { api, atLeast, invalid } from '../http.js';
import { listMembers } from '../platform/core.js';

const r = api('/reports');
export const STALE_DAYS = 5;

/* ── periods: plain calendar days ('2026-03-08'); the database turns them into moments in the dealership's timezone ── */
const DAY = 86400_000;
const shift = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
const span = (from: string, to: string) => (Date.parse(to) - Date.parse(from)) / DAY + 1;
export type PeriodKey = 'this_month' | 'last_month' | 'last_30' | 'last_90' | 'custom';
/** First and last day, both included, plus the same number of days right before. */
export function period(key: PeriodKey, today: string, custom: { from?: string; to?: string } = {}) {
  let from: string, to = today;
  if (key === 'this_month') from = `${today.slice(0, 8)}01`;
  else if (key === 'last_month') { to = shift(`${today.slice(0, 8)}01`, -1); from = `${to.slice(0, 8)}01`; }
  else if (key === 'last_30') from = shift(today, -29);
  else if (key === 'last_90') from = shift(today, -89);
  else {
    if (!custom.from || !custom.to) throw invalid('Pick a first and a last day.');
    from = custom.from;
    to = custom.to > today ? today : custom.to;
    if (custom.from > custom.to) throw invalid('The first day has to come before the last day.');
    if (from > today) throw invalid('Pick days up to today.');
    if (from < '2000-01-01' || span(from, to) > 731) throw invalid('Pick two years or less.');
  }
  const days = span(from, to);
  return { from, to, days, previous_from: shift(from, -days), previous_to: shift(from, -1) };
}

type Span = [start: Date, end: Date]; // start included, end not
/** A won deal: sits in a won stage right now and is not archived. One that was reopened has left that stage, so it is out. */
const WON = `SELECT d.* FROM deals d JOIN stages s ON s.id = d.stage_id AND s.kind = 'won' WHERE d.archived_at IS NULL AND d.closed_at IS NOT NULL`;

/** Inquiries received in the period. A deal that was won counts once, for the first inquiry ever made about it. */
const sources = async (db: Db, [start, end]: Span) => (await db.query(
  `WITH won AS (${WON}),
   first AS (SELECT DISTINCT ON (deal_id) id, deal_id FROM lead_submissions WHERE deal_id IN (SELECT id FROM won) ORDER BY deal_id, received_at, id)
   SELECT i.source, count(*)::int AS inquiries, count(DISTINCT i.contact_id)::int AS customers,
     count(won.id)::int AS won, coalesce(sum(won.value_cents), 0)::bigint AS won_value_cents
   FROM lead_submissions i LEFT JOIN first ON first.id = i.id LEFT JOIN won ON won.id = first.deal_id
   WHERE i.received_at >= $1 AND i.received_at < $2 GROUP BY i.source ORDER BY inquiries DESC, i.source`, [start, end])).rows;
const customers = async (db: Db, [start, end]: Span) => (await db.one(
  `SELECT count(DISTINCT contact_id)::int AS n FROM lead_submissions WHERE received_at >= $1 AND received_at < $2`, [start, end]))!.n as number;

/**
 * Minutes from inquiry to first reply, around the clock. The "within" shares
 * only use inquiries old enough to have had that long. Unanswered inquiries of
 * archived customers are counted apart: nobody is meant to answer them.
 */
const reply = (db: Db, [start, end]: Span) => db.one(
  `WITH i AS (
     SELECT l.received_at, l.responded_at, extract(epoch FROM l.responded_at - l.received_at) / 60 AS mins,
       extract(epoch FROM now() - l.received_at) / 60 AS age, c.archived_at IS NOT NULL AS archived
     FROM lead_submissions l JOIN contacts c ON c.id = l.contact_id WHERE l.received_at >= $1 AND l.received_at < $2)
   SELECT count(*)::int AS inquiries, count(mins)::int AS answered,
     percentile_cont(0.5) WITHIN GROUP (ORDER BY mins)::float8 AS median_minutes,
     count(*) FILTER (WHERE age >= 15)::int AS had_15, count(*) FILTER (WHERE age >= 15 AND mins <= 15)::int AS within_15,
     count(*) FILTER (WHERE age >= 60)::int AS had_60, count(*) FILTER (WHERE age >= 60 AND mins <= 60)::int AS within_60,
     count(*) FILTER (WHERE mins <= 15)::int AS took_15, count(*) FILTER (WHERE mins > 15 AND mins <= 60)::int AS took_60,
     count(*) FILTER (WHERE mins > 60 AND mins <= 1440)::int AS took_day, count(*) FILTER (WHERE mins > 1440)::int AS took_longer,
     count(*) FILTER (WHERE mins IS NULL AND NOT archived)::int AS waiting,
     count(*) FILTER (WHERE mins IS NULL AND archived)::int AS archived_unanswered,
     count(*) FILTER (WHERE mins IS NULL AND NOT archived AND age < 60)::int AS waiting_hour,
     count(*) FILTER (WHERE mins IS NULL AND NOT archived AND age >= 60 AND age < 1440)::int AS waiting_day,
     count(*) FILTER (WHERE mins IS NULL AND NOT archived AND age >= 1440)::int AS waiting_longer,
     min(received_at) FILTER (WHERE mins IS NULL AND NOT archived) AS oldest_waiting_at
   FROM i`, [start, end]);

/** Right now, whatever the period. "Stale" = nobody has reached out for five days or more. */
const pipeline = async (db: Db) => (await db.query(
  `SELECT s.id AS stage_id, s.name, s.kind, s.position, count(d.id)::int AS deals, coalesce(sum(d.value_cents), 0)::bigint AS value_cents,
     count(d.id) FILTER (WHERE d.last_touch_at <= now() - make_interval(days => ${STALE_DAYS}))::int AS stale
   FROM stages s LEFT JOIN deals d ON d.stage_id = s.id AND d.closed_at IS NULL AND d.archived_at IS NULL
   WHERE s.kind = 'open' GROUP BY s.id HAVING s.archived_at IS NULL OR count(d.id) > 0 ORDER BY s.position, s.name`)).rows;

/** Deals whose latest closing falls in the period, by where they stand now. Days to close runs from the day a deal was opened, for won deals. */
const closed = async (db: Db, [start, end]: Span) => ({
  ...(await db.one(
    `SELECT count(*) FILTER (WHERE s.kind = 'won')::int AS won, count(*) FILTER (WHERE s.kind = 'lost')::int AS lost,
       coalesce(sum(d.value_cents) FILTER (WHERE s.kind = 'won'), 0)::bigint AS won_value_cents,
       (avg(extract(epoch FROM d.closed_at - d.created_at)) FILTER (WHERE s.kind = 'won') / 86400)::float8 AS days_to_close
     FROM deals d JOIN stages s ON s.id = d.stage_id AND s.kind IN ('won', 'lost')
     WHERE d.archived_at IS NULL AND d.closed_at >= $1 AND d.closed_at < $2`, [start, end]))!,
  lost_reasons: (await db.query(
    `SELECT max(nullif(btrim(d.lost_reason), '')) AS reason, count(*)::int AS deals
     FROM deals d JOIN stages s ON s.id = d.stage_id AND s.kind = 'lost'
     WHERE d.archived_at IS NULL AND d.closed_at >= $1 AND d.closed_at < $2
     GROUP BY lower(coalesce(btrim(d.lost_reason), '')) ORDER BY deals DESC, reason NULLS LAST`, [start, end])).rows,
});

/** One row per person (null = nobody named). Replies belong to whoever answered; deals to whoever they are assigned to. */
const people = async (db: Db, [start, end]: Span, only: string | null) => (await db.query(
  `WITH a AS (SELECT responded_by AS who, count(*)::int AS answered,
       percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM responded_at - received_at) / 60)::float8 AS median_minutes
     FROM lead_submissions WHERE received_at >= $1 AND received_at < $2 AND responded_at IS NOT NULL GROUP BY 1),
   w AS (SELECT assigned_to AS who, count(*)::int AS won, sum(value_cents)::bigint AS won_value_cents FROM (${WON}) x WHERE closed_at >= $1 AND closed_at < $2 GROUP BY 1),
   o AS (SELECT assigned_to AS who, count(*)::int AS open_deals FROM deals WHERE closed_at IS NULL AND archived_at IS NULL GROUP BY 1),
   who AS (SELECT who FROM a UNION SELECT who FROM w UNION SELECT who FROM o)
   SELECT who.who AS user_id, coalesce(a.answered, 0) AS answered, a.median_minutes, coalesce(w.won, 0) AS won,
     coalesce(w.won_value_cents, 0) AS won_value_cents, coalesce(o.open_deals, 0) AS open_deals
   FROM who LEFT JOIN a ON a.who IS NOT DISTINCT FROM who.who LEFT JOIN w ON w.who IS NOT DISTINCT FROM who.who LEFT JOIN o ON o.who IS NOT DISTINCT FROM who.who
   WHERE $3::uuid IS NULL OR who.who = $3 ORDER BY who.who IS NULL, won DESC, won_value_cents DESC, answered DESC, user_id`, [start, end, only])).rows;

const day = z.iso.date();
r.get('/', 'rep', async (c) => {
  const q = c.query(z.object({ period: z.enum(['this_month', 'last_month', 'last_30', 'last_90', 'custom']).default('this_month'), from: day.optional(), to: day.optional() }));
  const tz = c.tenant.timezone, db = c.db;
  const today = (await db.one(`SELECT to_char(now() AT TIME ZONE $1, 'YYYY-MM-DD') AS d`, [tz]))!.d as string;
  const p = period(q.period, today, q);
  // While the last day is still running, the earlier period stops at the same time of day, so both are equally long.
  const e = (await db.one(
    `SELECT $1::date::timestamp AT TIME ZONE $4 AS start, ($2::date + 1)::timestamp AT TIME ZONE $4 AS "end",
       ($1::date - $3::int)::timestamp AT TIME ZONE $4 AS previous_start,
       (least(($2::date + 1)::timestamp, now() AT TIME ZONE $4) - make_interval(days => $3::int)) AT TIME ZONE $4 AS previous_end`, [p.from, p.to, p.days, tz]))!;
  const now: Span = [e.start, e.end], before: Span = [e.previous_start, e.previous_end];
  const everyone = atLeast(c.user.role, 'manager');
  const rows = await people(db, now, everyone ? null : c.user.id);
  // Everyone who sells shows up, even with nothing yet.
  const expected = everyone ? (await listMembers(c.tenant.id)).filter((m) => m.active && m.role === 'rep').map((m) => m.id) : [c.user.id];
  for (const id of expected) if (!rows.some((x) => x.user_id === id)) rows.push({ user_id: id, answered: 0, median_minutes: null, won: 0, won_value_cents: 0, open_deals: 0 });
  return {
    period: { key: q.period, ...p, so_far: p.to === today },
    current: { sources: await sources(db, now), customers: await customers(db, now), reply: await reply(db, now), closed: await closed(db, now) },
    previous: { sources: await sources(db, before), customers: await customers(db, before), reply: await reply(db, before), closed: await closed(db, before) },
    pipeline: await pipeline(db),
    people: rows, everyone,
  };
});
export default r.router;
