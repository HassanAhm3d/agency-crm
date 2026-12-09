import { z } from 'zod';
import { decide, listApprovals, markSent } from '../agents/approvals.js';
import { NO_PERMISSION, permittedChannel, withNames } from '../agents/jobs.js';
import { AGENTS, addStep, modeOf, resting } from '../agents/worker.js';
import { config } from '../config.js';
import type { Db } from '../db.js';
import { audit, contactForEdit } from '../domain/records.js';
import { HttpError, api, atLeast, invalid, notFound, type Ctx } from '../http.js';
import { newReportKey } from '../domain/report-keys.js';
import { capReached, spending } from '../platform/agents.js';
import { optional, text } from './sales-shared.js';

const r = api('/agents');
const KEYS = ['lead', 'reply', 'followup', 'manager'] as const;
const PAGE = 30;
const seesMoney = (c: Ctx) => atLeast(c.user.role, 'manager');

const RUN = `SELECT r.id, r.agent, r.status, r.trigger, r.practice, r.contact_id, c.name AS contact_name, r.deal_id, r.parent_run_id, r.summary, r.reason, r.error, r.model, r.cost_micros, r.created_at, r.started_at, r.finished_at
  FROM agent_runs r LEFT JOIN contacts c ON c.id = r.contact_id`;
async function runs(c: Ctx, where: string, params: unknown[], limit: number): Promise<Record<string, any>[]> {
  const { rows } = await c.db.query(`${RUN} WHERE ${where} LIMIT ${limit}`, params);
  const names = await withNames(c.db, rows.map((x) => x.summary));
  return rows.map((x, i) => ({ ...x, summary: names[i], cost_micros: seesMoney(c) ? x.cost_micros : null }));
}
const isOn = async (db: Db, agent: string) => (await db.one(`SELECT enabled FROM agent_settings WHERE agent = $1`, [agent]))?.enabled !== false;
/** Why nothing may start now, or null. */
async function stopped(c: Ctx): Promise<string | null> {
  if (modeOf(c.tenant) !== 'live') return null;
  const { spent, total } = await spending(c.tenant.id);
  return capReached(spent, total) ?? resting();
}

r.get('/', 'rep', async (c) => {
  const mode = modeOf(c.tenant), money = seesMoney(c), DAY = `date_trunc('day', now() AT TIME ZONE $1) AT TIME ZONE $1`;
  const { spent } = await spending(c.tenant.id), paused = await stopped(c);
  const counts = (await c.db.query(
    `SELECT agent, count(*) FILTER (WHERE status = 'running')::int AS running, count(*) FILTER (WHERE status = 'queued')::int AS queued, count(*) FILTER (WHERE status = 'waiting')::int AS waiting,
       count(*) FILTER (WHERE status = 'failed' AND finished_at >= ${DAY})::int AS failed_today, count(*) FILTER (WHERE status IN ('done','waiting') AND finished_at >= ${DAY})::int AS done_today,
       coalesce(sum(cost_micros) FILTER (WHERE coalesce(finished_at, started_at) >= ${DAY}), 0)::bigint AS cost_today_micros
     FROM agent_runs WHERE status IN ('queued','running','waiting') OR finished_at >= ${DAY} GROUP BY agent`, [c.tenant.timezone])).rows;
  const last = (await c.db.query(
    `SELECT l.* FROM unnest($1::text[]) a (agent), LATERAL (SELECT r.agent, r.id, r.status, r.summary, r.finished_at FROM agent_runs r WHERE r.agent = a.agent AND r.finished_at IS NOT NULL ORDER BY r.finished_at DESC LIMIT 1) l`, [KEYS])).rows;
  const names = await withNames(c.db, last.map((l) => l.summary));
  const off = new Set((await c.db.query(`SELECT agent FROM agent_settings WHERE NOT enabled`)).rows.map((s) => s.agent));
  const agents = AGENTS.map(({ key, name }) => {
    const n = counts.find((x) => x.agent === key), i = last.findIndex((x) => x.agent === key), l = last[i], enabled = !off.has(key);
    return {
      key, name, enabled,
      state: !enabled || mode === 'off' || paused ? 'paused' : n?.running ? 'working' : l?.status === 'failed' ? 'stuck' : n?.waiting ? 'waiting' : 'idle',
      running: n?.running ?? 0, queued: n?.queued ?? 0, waiting: n?.waiting ?? 0, failed_today: n?.failed_today ?? 0, done_today: n?.done_today ?? 0,
      cost_today_micros: money ? n?.cost_today_micros ?? 0 : null,
      last_run: l ? { id: l.id, status: l.status, summary: names[i], finished_at: l.finished_at } : null,
    };
  });
  // Counted in jobs. Things read flow into the agent; things it wrote, handed over or put up for approval flow out of it.
  const links = (await c.db.query(
    `SELECT CASE WHEN s.kind = 'read' THEN s.node ELSE r.agent END AS "from", CASE WHEN s.kind = 'read' THEN r.agent ELSE s.node END AS "to", count(DISTINCT s.run_id)::int AS count_today, max(s.at) AS last_at
     FROM agent_steps s JOIN agent_runs r ON r.id = s.run_id WHERE s.at >= ${DAY} AND s.kind IN ('read','write','handoff','approval') AND s.node <> r.agent GROUP BY 1, 2 ORDER BY 1, 2`, [c.tenant.timezone])).rows;
  const live = (await c.db.query(
    `SELECT s.run_id, r.agent, s.node, s.kind, s.body, s.at, r.contact_id, k.name AS contact_name FROM agent_steps s JOIN agent_runs r ON r.id = s.run_id LEFT JOIN contacts k ON k.id = r.contact_id
     WHERE s.at > now() - interval '60 seconds' ORDER BY s.at DESC LIMIT 50`)).rows;
  return { mode, agents, spend: { month_micros: money ? spent : null, cap_micros: money ? config.ai.capPerDealership : null, paused }, links, live };
});

/** `before`: the id of the last run shown, or its created_at. */
r.get('/runs', 'rep', async (c) => {
  const q = c.query(z.object({
    agent: z.enum(KEYS).optional(), status: z.enum(['queued', 'running', 'waiting', 'done', 'failed', 'skipped']).optional(), contact: z.uuid().optional(),
    before: z.union([z.uuid(), z.iso.datetime({ offset: true })]).optional(),
  }));
  const where = ['true'], params: unknown[] = [], p = (v: unknown) => `$${params.push(v)}`;
  if (q.agent) where.push(`r.agent = ${p(q.agent)}`);
  if (q.status) where.push(`r.status = ${p(q.status)}`);
  if (q.contact) where.push(`r.contact_id = ${p(q.contact)}`);
  if (q.before?.includes(':')) where.push(`r.created_at < ${p(q.before)}::timestamptz`);
  else if (q.before) where.push(`(r.created_at, r.id) < (SELECT b.created_at, b.id FROM agent_runs b WHERE b.id = ${p(q.before)})`);
  const list = await runs(c, `${where.join(' AND ')} ORDER BY r.created_at DESC, r.id DESC`, params, PAGE + 1);
  return { runs: list.slice(0, PAGE), more: list.length > PAGE };
});
r.get('/runs/:runId', 'rep', async (c) => {
  const [run] = await runs(c, 'r.id = $1', [c.params.runId], 1);
  if (!run) throw notFound();
  return {
    run,
    steps: (await c.db.query(`SELECT id, at, kind, node, body FROM agent_steps WHERE run_id = $1 ORDER BY at, id LIMIT 500`, [run.id])).rows,
    approvals: await listApprovals(c.db, 'a.run_id = $1 ORDER BY a.created_at', [run.id]),
    children: await runs(c, 'r.parent_run_id = $1 ORDER BY r.created_at', [run.id], 50),
  };
});
r.post('/runs/:runId/retry', 'manager', async (c) => {
  const run = await c.db.one(`SELECT id, agent, status, contact_id FROM agent_runs WHERE id = $1 FOR UPDATE`, [c.params.runId]);
  if (!run) throw notFound();
  if (run.status !== 'failed') throw invalid('Only something that failed can be tried again.');
  if (modeOf(c.tenant) === 'off') throw new HttpError(409, 'agents_off', 'The agents are not switched on yet.');
  await c.db.query(`UPDATE agent_runs SET status = 'queued', attempts = 0, run_after = now(), error = NULL, reason = NULL, finished_at = NULL WHERE id = $1`, [run.id]);
  await addStep(c.db, run.id, 'note', run.agent, 'A person asked for another try');
  await audit(c.db, c.user.id, 'agent_run_retried', run.id, { agent: run.agent, ...(run.contact_id && { contact_id: run.contact_id }) });
});

r.patch('/settings', 'manager', async (c) => {
  const b = c.body(z.object({ agent: z.enum([...KEYS, 'all']), enabled: z.boolean() }));
  // One at a time and in this order, the order a working agent holds them in. Waits for whatever is being written right now; after that nothing more is.
  for (const agent of b.agent === 'all' ? KEYS : [b.agent]) await c.db.query(
    `INSERT INTO agent_settings (agent, enabled, updated_by) VALUES ($1, $2, $3) ON CONFLICT (tenant_id, agent) DO UPDATE SET enabled = excluded.enabled, updated_by = excluded.updated_by, updated_at = now()`, [agent, b.enabled, c.user.id]);
  await audit(c.db, c.user.id, b.enabled ? 'agents_resumed' : 'agents_paused', null, { agent: b.agent });
});

r.get('/approvals', 'rep', async (c) => {
  const { status } = c.query(z.object({ status: z.enum(['waiting', 'decided']).default('waiting') }));
  return { approvals: await listApprovals(c.db, status === 'waiting' ? `a.status = 'waiting' ORDER BY a.created_at, a.id` : `a.status <> 'waiting' ORDER BY a.decided_at DESC, a.id`) };
});
r.post('/approvals/:approvalId/decide', 'rep', async (c) => {
  const b = c.body(z.object({ decision: z.enum(['approve', 'reject']), text: text(4000).refine((s) => s.length > 0, 'the message is empty').nullish(), note: optional(1000) }));
  await decide(c, c.params.approvalId!, b);
});
r.post('/approvals/:approvalId/sent', 'rep', async (c) => { await markSent(c, c.params.approvalId!); });

r.post('/contacts/:contactId/draft', 'rep', async (c) => {
  const contact = await contactForEdit(c, c.params.contactId!);
  if (contact.archived_at) throw invalid('This client is archived. Restore them first.');
  const mode = modeOf(c.tenant);
  if (mode === 'off') throw new HttpError(409, 'agents_off', 'The agents are not switched on yet.');
  if (!(await isOn(c.db, 'reply'))) throw new HttpError(409, 'paused', 'The reply agent is paused. A manager can turn it on again.');
  const why = await stopped(c);
  if (why) throw new HttpError(409, 'paused', why);
  if (!(await permittedChannel(c.db, contact))) throw new HttpError(409, 'no_permission', NO_PERMISSION);
  // The customer is locked, so pressing twice gives the same job.
  const busy = await c.db.one(`SELECT id FROM agent_runs WHERE contact_id = $1 AND agent = 'reply' AND status IN ('queued','running')`, [contact.id]);
  if (busy) return { run_id: busy.id };
  const deal = await c.db.one(`SELECT id FROM deals WHERE contact_id = $1 AND closed_at IS NULL AND archived_at IS NULL ORDER BY created_at DESC LIMIT 1`, [contact.id]);
  const run = await c.db.one(`INSERT INTO agent_runs (agent, trigger, practice, contact_id, deal_id, started_by) VALUES ('reply', 'person', $1, $2, $3, $4) RETURNING id`, [mode === 'practice', contact.id, deal?.id ?? null, c.user.id]);
  return { run_id: run!.id };
});

// ── The agents we run for clients, as they report through /api/agent-report ──
r.get('/client-agents', 'rep', async (c) => {
  const DAY = `date_trunc('day', now() AT TIME ZONE $1) AT TIME ZONE $1`;
  const { rows } = await c.db.query(
    `SELECT a.id, a.name, a.task, a.stage, a.state, a.report_key_hash IS NOT NULL AS reporting, k.id AS client_id, k.name AS client_name, a.last_run_at, a.last_error,
       coalesce(n.running, 0) AS running, coalesce(n.done_today, 0) AS done_today, coalesce(n.failed_today, 0) AS failed_today,
       l.id AS l_id, l.status AS l_status, l.title AS l_title, l.started_at AS l_started_at, l.finished_at AS l_finished_at
     FROM client_agents a JOIN contacts k ON k.id = a.contact_id AND k.archived_at IS NULL
     LEFT JOIN LATERAL (SELECT count(*) FILTER (WHERE r.status = 'running')::int AS running, count(*) FILTER (WHERE r.status = 'done' AND r.finished_at >= ${DAY})::int AS done_today,
         count(*) FILTER (WHERE r.status = 'failed' AND r.finished_at >= ${DAY})::int AS failed_today
       FROM client_agent_runs r WHERE r.client_agent_id = a.id AND (r.status = 'running' OR r.finished_at >= ${DAY})) n ON true
     LEFT JOIN LATERAL (SELECT r.id, r.status, r.title, r.started_at, r.finished_at FROM client_agent_runs r WHERE r.client_agent_id = a.id ORDER BY r.started_at DESC, r.id DESC LIMIT 1) l ON true
     ORDER BY k.name, a.name, a.id LIMIT 500`, [c.tenant.timezone]);
  return {
    agents: rows.map((x) => ({
      id: x.id, name: x.name, task: x.task, stage: x.stage, state: x.state, reporting: x.reporting, client: { id: x.client_id, name: x.client_name },
      last_run_at: x.last_run_at, last_error: x.last_error, running: x.running, done_today: x.done_today, failed_today: x.failed_today,
      latest: x.l_id ? { id: x.l_id, status: x.l_status, title: x.l_title, started_at: x.l_started_at, finished_at: x.l_finished_at } : null,
    })),
  };
});
/** `before`: the id of the last run shown, or its started_at. */
r.get('/client-agents/:clientAgentId/runs', 'rep', async (c) => {
  const q = c.query(z.object({ before: z.union([z.uuid(), z.iso.datetime({ offset: true })]).optional() }));
  if (!(await c.db.one(`SELECT 1 AS x FROM client_agents WHERE id = $1`, [c.params.clientAgentId]))) throw notFound();
  const where = ['r.client_agent_id = $1'], params: unknown[] = [c.params.clientAgentId], p = (v: unknown) => `$${params.push(v)}`;
  if (q.before?.includes(':')) where.push(`r.started_at < ${p(q.before)}::timestamptz`);
  else if (q.before) where.push(`(r.started_at, r.id) < (SELECT b.started_at, b.id FROM client_agent_runs b WHERE b.id = ${p(q.before)} AND b.client_agent_id = $1)`);
  const { rows } = await c.db.query(
    `SELECT r.id, r.status, r.title, r.detail, r.error, r.started_at, r.finished_at FROM client_agent_runs r WHERE ${where.join(' AND ')} ORDER BY r.started_at DESC, r.id DESC LIMIT ${PAGE + 1}`, params);
  return { runs: rows.slice(0, PAGE), more: rows.length > PAGE };
});
/** A new key replaces the old one at once. The key is shown here and never again. */
r.post('/client-agents/:clientAgentId/key', 'owner', async (c) => {
  const made = newReportKey(c.tenant.id);
  const a = await c.db.one(`UPDATE client_agents SET report_key_hash = $2, report_key_prefix = $3, report_key_created_at = now() WHERE id = $1 RETURNING id, contact_id`, [c.params.clientAgentId, made.hash, made.prefix]);
  if (!a) throw notFound();
  await audit(c.db, c.user.id, 'client_agent_key_created', a.id, { contact_id: a.contact_id });
  return { key: made.key, prefix: made.prefix, url: `${config.publicUrl}/api/agent-report` };
});
r.delete('/client-agents/:clientAgentId/key', 'owner', async (c) => {
  const a = await c.db.one(`UPDATE client_agents SET report_key_hash = NULL, report_key_prefix = NULL, report_key_created_at = NULL WHERE id = $1 RETURNING id, contact_id`, [c.params.clientAgentId]);
  if (!a) throw notFound();
  await audit(c.db, c.user.id, 'client_agent_key_revoked', a.id, { contact_id: a.contact_id });
});
export default r.router;
