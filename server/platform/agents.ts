/* What the agents may spend, and which dealerships they may work for. Money is platform data: dealerships and erasure never touch it. */
import { config } from '../config.js';
import { withPlatform } from '../db.js';

export type Workplace = { id: string; name: string; timezone: string; is_demo: boolean; mailing_address: string | null; spent: number; total: number };
const MONTH = `date_trunc('month', now() AT TIME ZONE 'UTC')::date`;
/** Closer to a limit than this counts as reached, so "paused" on the page and what really happens are the same thing. No call costs more. */
export const MARGIN = 100_000;

export const workplaces = () => withPlatform(async (db) => (await db.query<Workplace>(
  `SELECT t.id, t.name, t.timezone, t.is_demo, t.mailing_address, coalesce(s.micros, 0) AS spent, coalesce((SELECT micros FROM agent_spend_total WHERE month = ${MONTH}), 0) AS total
   FROM tenants t LEFT JOIN agent_spend s ON s.tenant_id = t.id AND s.month = ${MONTH} WHERE t.status = 'active' ORDER BY t.id`)).rows);

const dollars = (micros: number) => `$${(micros / 1_000_000).toFixed(micros % 1_000_000 ? 2 : 0)}`;
/** Why the money stops them, or null. */
export function capReached(spent: number, total: number): string | null {
  const tail = 'The agents start again next month, or when the limit is raised. Everything else keeps working.';
  if (spent + MARGIN > config.ai.capPerDealership) return `This month's AI limit of ${dollars(config.ai.capPerDealership)} is reached. ${tail}`;
  if (total + MARGIN > config.ai.capTotal) return `The shared AI limit is reached for this month. ${tail}`;
  return null;
}
export const spending = (tenantId: string) => withPlatform(async (db) => {
  const r = (await db.one(`SELECT coalesce((SELECT micros FROM agent_spend WHERE tenant_id = $1 AND month = ${MONTH}), 0) AS spent, coalesce((SELECT micros FROM agent_spend_total WHERE month = ${MONTH}), 0) AS total`, [tenantId]))!;
  return { spent: Number(r.spent), total: Number(r.total) };
});

export type Reserved = { month: string; micros: number };
/**
 * Books the most a call can cost, before it is made. The row for everybody is
 * locked first, so calls made at the same moment are added up one by one and
 * together can never pass a limit. A string is why not.
 */
export const reserve = (tenantId: string, micros: number) => withPlatform(async (db): Promise<Reserved | string> => {
  if (micros > MARGIN) throw new Error('a single AI call may not cost this much');
  const month = (await db.one(`SELECT ${MONTH}::text AS m`))!.m as string;
  await db.query(`INSERT INTO agent_spend_total (month) VALUES ($1) ON CONFLICT DO NOTHING`, [month]);
  const total = (await db.one(`SELECT micros FROM agent_spend_total WHERE month = $1 FOR UPDATE`, [month]))!.micros as number;
  await db.query(`INSERT INTO agent_spend (tenant_id, month) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [tenantId, month]);
  const spent = (await db.one(`SELECT micros FROM agent_spend WHERE tenant_id = $1 AND month = $2 FOR UPDATE`, [tenantId, month]))!.micros as number;
  const why = capReached(spent, total);
  if (why) return why;
  await add(db, tenantId, month, micros);
  return { month, micros };
});
/** After the call: what it really cost. If this never runs, the full booking stays counted. */
export const settle = (tenantId: string, r: Reserved, actual: number) => withPlatform(async (db) => {
  await db.query(`SELECT 1 FROM agent_spend_total WHERE month = $1 FOR UPDATE`, [r.month]);
  await add(db, tenantId, r.month, actual - r.micros);
});
async function add(db: Parameters<Parameters<typeof withPlatform>[0]>[0], tenantId: string, month: string, micros: number) {
  await db.query(`UPDATE agent_spend_total SET micros = micros + $2 WHERE month = $1`, [month, micros]);
  await db.query(`UPDATE agent_spend SET micros = micros + $3 WHERE tenant_id = $1 AND month = $2`, [tenantId, month, micros]);
}
