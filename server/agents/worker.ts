/*
 * Runs the agents' jobs. The queue is agent_runs itself, so nothing is lost
 * when the server stops: a job is held with a lease, its result and the fact
 * that it is finished are saved together, and a lease that ran out puts the job
 * back. Every database step is one short transaction for one dealership, and
 * the AI is only ever called between them.
 */
import { randomUUID } from 'node:crypto';
import { config } from '../config.js';
import { withTenant, type Db } from '../db.js';
import { capReached, workplaces, type Workplace } from '../platform/agents.js';
import { JOBS, NO_TASK, QUIET, expire } from './jobs.js';
import { AgentError, CapReached, ask, type AgentKey, type Answer, type Ask, type Usage } from './model.js';

export const AGENTS: { key: AgentKey; name: string }[] = [{ key: 'lead', name: 'Lead' }, { key: 'reply', name: 'Reply' }, { key: 'followup', name: 'Follow-up' }, { key: 'manager', name: 'Manager' }];
export type Mode = 'off' | 'practice' | 'live';
/** Practice exists only on sample accounts, whatever else is set. */
export const modeOf = (t: { is_demo: boolean }): Mode => (config.ai.key ? 'live' : t.is_demo ? 'practice' : 'off');

const AT_ONCE = 4, PER_DEALERSHIP = 2, MAX_TRIES = 3, LEASE = `interval '3 minutes'`;
const TOO_OLD = `interval '3 days'`, DRAFT_DAYS = 7, PER_DAY = 20;
const BACKOFF_MS = [30_000, 180_000];

export type Outcome = { status: 'done' | 'waiting' | 'skipped'; summary: string; reason: string };
export type Run = { id: string; agent: AgentKey; trigger: string; contact_id: string | null; deal_id: string | null; attempts: number };
type Step = 'read' | 'think' | 'write' | 'handoff' | 'approval' | 'note';
type Node = AgentKey | 'inquiries' | 'customers' | 'deals' | 'tasks' | 'reports' | 'approvals' | 'team';
/** What a job can do, and nothing else. */
export interface Job {
  run: Run; workplace: Workplace; practice: boolean;
  /** A short transaction to read in. Fails when the agent was paused or the job is no longer ours. */
  look<T>(fn: (db: Db) => Promise<T>): Promise<T>;
  /** Written as it happens, inside the same transaction as what it describes. */
  step(db: Db, kind: Step, node: Node, body: string): Promise<void>;
  think<T>(a: Ask<T>, practice: () => T): Promise<T>;
  pause(): Promise<void>;
  /** The result: everything it writes and the end of the job, in one transaction. The customer is locked first. */
  finish(fn: (db: Db, contact: Record<string, any> | null) => Promise<Outcome>): Promise<void>;
}
class Stopped extends Error { constructor(public why: 'paused' | 'lost') { super(why); } }

export const addStep = async (db: Db, runId: string, kind: Step, node: Node, body: string) =>
  void (await db.query(`INSERT INTO agent_steps (run_id, kind, node, body) VALUES ($1, $2, $3, $4)`, [runId, kind, node, body]));

/** The AI service is unwell or our account is: everything rests until then. */
let rest = { until: 0, why: '' }, troubles = 0;
export const resting = () => (rest.until > Date.now() ? rest.why : null);

export type WorkerOptions = {
  /** Multiplies the practice pauses; 0 = none. */ pace?: number;
  /** Do the once-a-day checks whatever the time. */ anytime?: boolean;
  /** Replaces the model or the practice stand-in. For tests and sample data only. */
  think?: <T>(a: Ask<T>, usual: () => Promise<Answer<T>>, run: Run) => Promise<Answer<T>>;
  onlyTenant?: string;
};

export function createWorker(o: WorkerOptions = {}) {
  const pace = o.pace ?? 1, me = randomUUID(), jobs = new Map<Promise<void>, string>(), stopping = new AbortController();
  const housekept = new Map<string, number>();
  let turn = 0, timer: NodeJS.Timeout | null = null, ticking: Promise<unknown> = Promise.resolve();

  const sleep = (ms: number) => new Promise<void>((ok) => {
    if (ms <= 0 || stopping.signal.aborted) return ok();
    const done = () => { clearTimeout(t); stopping.signal.removeEventListener('abort', done); ok(); };
    const t = setTimeout(done, ms);
    stopping.signal.addEventListener('abort', done);
  });

  /** One go at the queue: tidy up, notice new work, start what fits. Returns how many jobs it started. */
  async function tick(): Promise<number> {
    const all = (await workplaces()).filter((w) => !o.onlyTenant || w.id === o.onlyTenant);
    if (!all.length) return 0;
    turn = (turn + 1) % all.length; // whoever was first last time is not first now
    const order = [...all.slice(turn), ...all.slice(0, turn)], able: Workplace[] = [];
    for (const w of order) {
      if (stopping.signal.aborted) return 0;
      // One dealership's trouble must not stop the others.
      try {
        const may = modeOf(w) !== 'off' && !(modeOf(w) === 'live' && (resting() || capReached(w.spent, w.total)));
        await prepare(w, may);
        if (may) able.push(w);
      } catch (e) { report('check', e); }
    }
    let started = 0;
    for (let again = true; again;) {
      again = false;
      for (const w of able) {
        if (jobs.size >= AT_ONCE || stopping.signal.aborted) return started;
        if ([...jobs.values()].filter((t) => t === w.id).length >= PER_DEALERSHIP) continue;
        const lease = `${me}:${randomUUID()}`, practice = modeOf(w) === 'practice';
        const run = await withTenant(w.id, (db) => claim(db, lease, practice)).catch((e) => { report('claim', e); return null; });
        if (!run) continue;
        const p: Promise<void> = execute(w, run, lease, practice).catch((e) => report('job', e)).finally(() => jobs.delete(p));
        jobs.set(p, w.id);
        started++;
        again = true;
      }
    }
    return started;
  }

  async function prepare(w: Workplace, may: boolean) {
    const tidy = (housekept.get(w.id) ?? 0) < Date.now() - 60_000;
    if (!may && !tidy) return;
    await withTenant(w.id, async (db) => {
      if (tidy) {
        await db.query(`INSERT INTO agent_settings (agent) SELECT unnest($1::text[]) ON CONFLICT DO NOTHING`, [AGENTS.map((a) => a.key)]);
        await housekeeping(db);
      }
      if (may) await notice(db, w, modeOf(w) === 'practice', !!o.anytime);
    });
    if (tidy) housekept.set(w.id, Date.now());
  }

  async function execute(w: Workplace, run: Run, lease: string, practice: boolean) {
    /** Ours, not paused, and locked until the transaction ends: a pause waits for us, and after it nothing is written. */
    const guard = async (db: Db) => {
      const now = await db.one(`SELECT contact_id, deal_id FROM agent_runs WHERE id = $1 AND lease = $2 AND status = 'running' FOR UPDATE`, [run.id, lease]);
      if (!now) throw new Stopped('lost');
      if ((await db.one(`SELECT enabled FROM agent_settings WHERE agent = $1 FOR SHARE`, [run.agent]))?.enabled === false) throw new Stopped('paused');
      Object.assign(run, now); // a merge may have moved it to another record
      await db.query(`UPDATE agent_runs SET lease_until = now() + ${LEASE} WHERE id = $1`, [run.id]);
    };
    const job: Job = {
      run, workplace: w, practice,
      look: (fn) => again(() => withTenant(w.id, async (db) => { await guard(db); return fn(db); })),
      step: (db, kind, node, body) => addStep(db, run.id, kind, node, body),
      pause: () => sleep(practice ? pace * (700 + Math.random() * 900) : 0),
      async think(a, stand_in) {
        if (stopping.signal.aborted) throw new Stopped('lost');
        const usual = async () => {
          if (!practice) return ask(w.id, a, stopping.signal);
          if (!w.is_demo) throw new Error('practice answers are only for sample accounts');
          await sleep(pace * (1500 + Math.random() * 1500));
          return { value: a.schema.parse(stand_in()), usage: null };
        };
        const r = await (o.think ? o.think(a, usual, run) : usual());
        if (r.usage) { troubles = 0; await spent(w.id, run.id, r.usage); }
        return r.value;
      },
      finish: (fn) => again(() => withTenant(w.id, async (db) => {
        // Customer before job, the order erasing and merging use.
        const id = (await db.one(`SELECT contact_id FROM agent_runs WHERE id = $1`, [run.id]))?.contact_id as string | null | undefined;
        const contact = id ? await db.one(`SELECT * FROM contacts WHERE id = $1 FOR UPDATE`, [id]) : null;
        await guard(db);
        if (run.contact_id !== (contact?.id ?? null)) throw Object.assign(new Error('moved'), { code: '40001' });
        const r = await fn(db, contact);
        if (r.status === 'waiting') await addStep(db, run.id, 'approval', 'approvals', 'Waiting for a person to approve it');
        else if (r.status === 'skipped') await addStep(db, run.id, 'note', run.agent, r.reason);
        await db.query(
          `UPDATE agent_runs SET status = $2, summary = $3, reason = $4, error = NULL, lease = NULL, lease_until = NULL, finished_at = clock_timestamp() WHERE id = $1`, [run.id, r.status, r.summary, r.reason]);
      })),
    };
    try { await JOBS[run.agent](job); } catch (e) { await handle(w, run, lease, e); }
  }

  /** A job that did not finish: put it back, try it later, or say it failed. If this fails too, the lease runs out. */
  async function handle(w: Workplace, run: Run, lease: string, e: unknown) {
    const put = (sql: string, params: unknown[], note: string) => withTenant(w.id, async (db) => {
      const r = await db.query(`UPDATE agent_runs SET lease = NULL, lease_until = NULL, ${sql} WHERE id = $1 AND lease = $2`, [run.id, lease, ...params]);
      if (r.rowCount) await addStep(db, run.id, 'note', run.agent, note);
    });
    const back = (ms: number, reason: string, note: string) => put(`status = 'queued', attempts = greatest(attempts - 1, 0), run_after = now() + make_interval(secs => $3), reason = $4`, [ms / 1000, reason], note);
    if (e instanceof AgentError && e.o.usage) await spent(w.id, run.id, e.o.usage);
    if (e instanceof Stopped && e.why === 'paused') return back(0, 'This agent is paused.', 'Paused by a person, so nothing was written');
    if (e instanceof CapReached) return back(600_000, e.message, 'Stopped: the AI limit for this month is reached');
    if (stopping.signal.aborted) return back(0, 'The server restarted.', 'The server is restarting, so this starts again'); // aborting the call looks like an error
    if (e instanceof Stopped) return;
    if (e instanceof AgentError && e.o.restMs) {
      rest = { until: Date.now() + e.o.restMs, why: e.message };
      console.error(`[agents] resting: ${e.message}`);
      return back(e.o.restMs, e.message, e.message);
    }
    if (e instanceof AgentError && e.o.service && ++troubles >= 5) { rest = { until: Date.now() + 60_000, why: 'The AI service is having trouble. The agents try again in a minute.' }; troubles = 0; }
    const known = e instanceof AgentError, message = known ? e.message : 'Something went wrong on our side.';
    if (!known) report(run.agent, e);
    if (known && !e.o.retry || run.attempts >= MAX_TRIES) {
      return put(`status = 'failed', error = $3, summary = NULL, finished_at = clock_timestamp()`, [message], `Could not finish: ${message}`);
    }
    const wait = Math.max(BACKOFF_MS[run.attempts - 1] ?? BACKOFF_MS.at(-1)!, known ? e.o.retryAfterMs ?? 0 : 0);
    return put(`status = 'queued', run_after = now() + make_interval(secs => $3), reason = $4`, [wait / 1000, `${message} It tries again by itself.`], `${message} Trying again later`);
  }

  return {
    tick: () => { const p = ticking.then(tick); ticking = p.catch(() => {}); return p; },
    /** Works until nothing is left that can be done now. For tests and sample data. */
    async drain() { while ((await this.tick()) || jobs.size) if (jobs.size) await Promise.race(jobs.keys()); },
    idle: async () => { await Promise.all(jobs.keys()); },
    start(everyMs = 2000) {
      const go = async () => { await this.tick().catch((e) => report('tick', e)); if (!stopping.signal.aborted) timer = setTimeout(go, everyMs); };
      timer = setTimeout(go, 0);
    },
    /** Ends calls in flight and puts their jobs back. */
    async stop() {
      stopping.abort();
      if (timer) clearTimeout(timer);
      await ticking;
      await Promise.race([Promise.all(jobs.keys()), new Promise((ok) => setTimeout(ok, 8000).unref())]);
    },
  };
}
export type Worker = ReturnType<typeof createWorker>;

/** Never the message or the row: both can quote a customer. */
const report = (where: string, e: unknown) => console.error(`[agents] ${where}: ${(e as { code?: string })?.code ?? (e instanceof Error ? `${e.name}${e.name === 'Error' ? ` ${e.stack?.split('\n')[1]?.trim() ?? ''}` : ''}` : 'error')}`);

/** A transaction that lost a race with a person is simply done again: it left nothing behind. */
async function again<T>(fn: () => Promise<T>): Promise<T> {
  for (let n = 1; ; n++) {
    try { return await fn(); } catch (e) { if (n >= 4 || !['40P01', '40001'].includes((e as { code?: string }).code ?? '')) throw e; }
  }
}
/** Kept on the job as well, whoever holds it now. The ledger already has it. */
const spent = (tenantId: string, runId: string, u: Usage) => withTenant(tenantId, (db) => db.query(
  `UPDATE agent_runs SET model = $2, tokens_in = tokens_in + $3, tokens_out = tokens_out + $4, cost_micros = cost_micros + $5 WHERE id = $1`, [runId, u.model, u.tokensIn, u.tokensOut, u.cost]))
  .then(() => undefined, (e) => report('cost', e));

async function claim(db: Db, lease: string, practice: boolean): Promise<Run | null> {
  return db.one<Run>(
    `UPDATE agent_runs SET status = 'running', attempts = attempts + 1, lease = $1, lease_until = now() + ${LEASE}, practice = $2, started_at = clock_timestamp(), finished_at = NULL, error = NULL
     WHERE id = (SELECT r.id FROM agent_runs r LEFT JOIN agent_settings s ON s.agent = r.agent
       WHERE r.status = 'queued' AND r.run_after <= now() AND coalesce(s.enabled, true)
       ORDER BY r.trigger = 'person' DESC, r.agent = 'reply' DESC, r.created_at LIMIT 1 FOR UPDATE OF r SKIP LOCKED)
     RETURNING id, agent, trigger, contact_id, deal_id, attempts`, [lease, practice]);
}

async function housekeeping(db: Db) {
  const late = (await db.query(
    `UPDATE agent_runs SET lease = NULL, lease_until = NULL, status = CASE WHEN attempts >= ${MAX_TRIES} THEN 'failed' ELSE 'queued' END, run_after = now(),
       error = CASE WHEN attempts >= ${MAX_TRIES} THEN 'It was interrupted several times.' END, finished_at = CASE WHEN attempts >= ${MAX_TRIES} THEN clock_timestamp() END
     WHERE status = 'running' AND lease_until < now() RETURNING id, agent, status`)).rows;
  for (const r of late) await addStep(db, r.id, 'note', r.agent, r.status === 'failed' ? 'Could not finish: it was interrupted several times' : 'It was interrupted, so it starts again');
  const old = (await db.query(`UPDATE agent_runs SET status = 'skipped', summary = 'Nothing to do.', reason = 'It waited too long to still be useful.', finished_at = clock_timestamp()
     WHERE status = 'queued' AND run_after < now() - ${TOO_OLD} RETURNING id, agent`)).rows;
  for (const r of old) await addStep(db, r.id, 'note', r.agent, 'It waited too long to still be useful');
  await expire(db, `(status = 'waiting' AND created_at < now() - make_interval(days => $1))
     OR (status IN ('waiting','approved') AND sent_at IS NULL AND EXISTS (SELECT 1 FROM contacts c WHERE c.id = approvals.contact_id AND (c.archived_at IS NOT NULL OR CASE approvals.channel WHEN 'email' THEN c.dnc_email ELSE c.dnc_sms END)))`, [DRAFT_DAYS]);
}

/** Finds work that has come up. Safe to run as often as you like: the same event never makes two jobs. */
async function notice(db: Db, w: Workplace, practice: boolean, anytime: boolean) {
  const on = new Set((await db.query(`SELECT agent FROM agent_settings WHERE enabled`)).rows.map((r) => r.agent as AgentKey));
  // Inquiries are read from where they are saved, so taking one in never waits for us and none can be missed.
  if (on.has('lead')) await db.query(
    `INSERT INTO agent_runs (agent, trigger, practice, contact_id, deal_id, dedupe_key, covers)
     SELECT DISTINCT ON (s.contact_id) 'lead', 'new_inquiry', $1::boolean, s.contact_id, s.deal_id, 'lead:' || s.id, ARRAY[s.id::text]
     FROM lead_submissions s JOIN contacts c ON c.id = s.contact_id AND c.archived_at IS NULL
     WHERE s.responded_at IS NULL AND s.received_at > now() - interval '1 day' AND NOT EXISTS (
       SELECT 1 FROM agent_runs r WHERE r.contact_id = s.contact_id AND r.agent = 'lead' AND (s.id::text = ANY (r.covers) OR r.status IN ('queued','running') OR r.created_at > now() - interval '10 minutes'))
     ORDER BY s.contact_id, s.received_at DESC LIMIT 50 ON CONFLICT (tenant_id, dedupe_key) DO NOTHING`, [practice]);
  /** True once per day, for one worker, between these hours at the dealership. */
  const daily = async (agent: AgentKey, from: number, to: number) => on.has(agent) && (await db.query(
    `UPDATE agent_settings SET checked_on = (now() AT TIME ZONE $2)::date WHERE agent = $1 AND enabled AND checked_on IS DISTINCT FROM (now() AT TIME ZONE $2)::date
       AND ($3 OR extract(hour FROM now() AT TIME ZONE $2) BETWEEN $4 AND $5)`, [agent, w.timezone, anytime, from, to - 1])).rowCount > 0;
  if (await daily('followup', 9, 17)) await db.query(
    `INSERT INTO agent_runs (agent, trigger, practice, contact_id, deal_id, dedupe_key, created_at)
     SELECT 'followup', 'daily_check', $1::boolean, contact_id, id, key, date_trunc('milliseconds', clock_timestamp()) + n * interval '1 millisecond' FROM (
       SELECT x.*, row_number() OVER (ORDER BY last_touch_at DESC, id) AS n FROM (
         SELECT DISTINCT ON (d.contact_id) d.id, d.contact_id, d.last_touch_at, 'followup:' || d.id || ':' || floor(extract(epoch FROM d.last_touch_at)) AS key
         FROM deals d JOIN contacts c ON c.id = d.contact_id AND c.archived_at IS NULL
         WHERE ${QUIET} AND ${NO_TASK}
           AND NOT EXISTS (SELECT 1 FROM approvals a WHERE a.contact_id = d.contact_id AND a.status = 'waiting')
           AND NOT EXISTS (SELECT 1 FROM agent_runs r WHERE r.contact_id = d.contact_id AND r.status IN ('queued','running'))
           AND NOT EXISTS (SELECT 1 FROM agent_runs r WHERE r.dedupe_key = 'followup:' || d.id || ':' || floor(extract(epoch FROM d.last_touch_at)))
         ORDER BY d.contact_id, d.last_touch_at DESC) x ORDER BY n LIMIT ${PER_DAY}) y ON CONFLICT (tenant_id, dedupe_key) DO NOTHING`, [practice]);
  if (await daily('manager', 7, 12)) await db.query(
    `INSERT INTO agent_runs (agent, trigger, practice, dedupe_key) VALUES ('manager', 'morning', $1, 'manager:' || (now() AT TIME ZONE $2)::date) ON CONFLICT (tenant_id, dedupe_key) DO NOTHING`, [practice, w.timezone]);
}
