/* One agent: what it is for, today in numbers, what it is doing now, what it did, and each job step by step. */
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ago, api, useLoad, useMe, when } from '../api';
import { Icon, Loaded, color, useToast } from '../ui/kit';
import { ApprovalCard, isOpen, outcome } from './Approvals';
import { AGENTS, THINGS, cost, count, isAgent, nameOf, type AgentInfo, type AgentKey, type Approval, type Run, type RunStatus, type Step, type StepKind } from './data';
import { Chip, Kpi, LOOK_COLOR } from './parts';
import css from './agents.module.css';

const STATUS: Record<RunStatus, [string, string]> = { queued: ['Up next', '#a39c86'], running: ['Working', '#5cc497'], waiting: ['Waiting for you', '#e9a640'], done: ['Done', '#5cc497'], failed: ['Stuck', '#e0576b'], skipped: ['Skipped', '#a39c86'] };
const KIND: Record<StepKind, string> = { read: 'Looked at', think: 'Worked out', write: 'Saved to', handoff: 'Handed to', approval: 'Approval', note: 'Note' };
const Status = ({ s }: { s: RunStatus }) => <Chip c={STATUS[s][1]}>{STATUS[s][0]}</Chip>;

type Page = { runs: Run[]; more: boolean };
type Detail = { run: Run; steps: Step[]; approvals: Approval[]; children: Run[] };

/** The panel for one of our agents: what it is for, today in numbers, what it is doing now, what it did, pause. */
export function AgentPanel({ a, stamp, busy, set }: { a: AgentInfo; stamp: string; busy: boolean; set: (agent: AgentKey, on: boolean) => Promise<void> }) {
  const me = useMe(), meta = AGENTS[a.key];
  const [saving, setSaving] = useState(false);
  const flip = () => { if (saving) return; setSaving(true); void set(a.key, !a.enabled).finally(() => setSaving(false)); };
  return (
    <>
      <p className={css.role}>{meta.does}</p>
      <div className={css.kpis}>
        <Kpi n={a.done_today + a.failed_today + a.running} label="jobs today" />
        <Kpi n={a.waiting} label="waiting for you" c={a.waiting ? LOOK_COLOR.waiting : undefined} />
        {a.cost_today_micros !== null ? <Kpi n={cost(a.cost_today_micros)} label="cost today" /> : <Kpi n={a.queued} label="up next" />}
      </div>
      <section>
        <h3 className={css.h}>Doing now</h3>
        <DoingNow a={a} stamp={stamp} busy={busy} />
      </section>
      <Runs agent={a.key} stamp={stamp} />
      <div className={css.actions}>
        {me.can('manager')
          ? <button type="button" className="btn" aria-busy={saving} disabled={saving} onClick={flip}>{a.enabled ? `Pause ${a.name}` : `Resume ${a.name}`}</button>
          : <p className="muted">{a.enabled ? 'A manager can pause it.' : 'It is off. A manager can resume it.'}</p>}
      </div>
    </>
  );
}

/** The job under way, step by step as it is recorded. The bar compares with how many steps its last finished job took. */
function DoingNow({ a, stamp, busy }: { a: AgentInfo; stamp: string; busy: boolean }) {
  const on = busy || a.running > 0;
  const list = useLoad<Page>(on ? `/agents/runs?agent=${a.key}&status=running` : null), { reload: r1 } = list;
  const run = list.data?.runs[0];
  const detail = useLoad<Detail>(run ? `/agents/runs/${run.id}` : null), { reload: r2 } = detail;
  const last = useLoad<Page>(on ? `/agents/runs?agent=${a.key}&status=done` : null);
  const before = useLoad<Detail>(last.data?.runs[0] ? `/agents/runs/${last.data.runs[0].id}` : null);
  useEffect(() => { r1(); r2(); }, [stamp, r1, r2]);
  useEffect(() => { // steps arrive faster than the counts change
    if (!on) return;
    const t = setInterval(() => { if (!document.hidden) { r1(); r2(); } }, 1500);
    return () => clearInterval(t);
  }, [on, r1, r2]);
  if (!on || (list.data && !run)) {
    const text = a.state === 'paused' ? (a.enabled ? 'Paused for now. Nothing new starts until it is resumed.' : 'Off. Nothing new starts until it is resumed.')
      : a.state === 'stuck' ? 'Its last job went wrong. Open it under Work done to see why and try again.'
        : a.waiting ? `Nothing running. Waiting for you to approve ${count(a.waiting, 'draft')}.`
          : a.queued ? `Nothing running right now. ${count(a.queued, 'job')} up next.` : 'Nothing right now. It starts again when new work comes in.';
    return <p className={css.empty}>{text}{a.waiting > 0 && a.state !== 'paused' && <> <Link to="/agents/waiting">Open the list</Link></>}</p>;
  }
  if (!detail.data) return <p className={css.empty}>Working on a job now.</p>;
  const { run: r, steps } = detail.data, done = r.status !== 'running', expect = before.data?.steps.length ?? 0;
  const part = done ? 100 : expect ? Math.min(92, Math.round((steps.length / Math.max(expect, steps.length + 1)) * 100)) : null;
  return (
    <div className={css.doing}>
      <div className={css.line}><b>{r.contact_name ?? (r.agent === 'manager' ? 'Morning summary' : 'Daily check')}</b><span className="muted">{r.started_at ? `started ${ago(r.started_at)}` : ''}</span></div>
      <div className={css.bar} data-unknown={part === null || undefined} role="progressbar" aria-label="How far the job is" aria-valuemin={0} aria-valuemax={100} aria-valuenow={part ?? undefined}><i style={part === null ? undefined : { width: `${part}%` }} /></div>
      {steps.length === 0 ? <p className="muted">Starting.</p> : (
        <ol className={css.live}>{steps.map((s, i) => <li key={s.id} data-on={(!done && i === steps.length - 1) || undefined}>{s.body}</li>)}</ol>
      )}
      <Link to={`/agents/${r.agent}/${r.id}`} className={css.more}>See this job</Link>
    </div>
  );
}

function Runs({ agent, stamp }: { agent: AgentKey; stamp: string }) {
  const say = useToast();
  const { data, error, reload } = useLoad<Page>(`/agents/runs?agent=${agent}`);
  const [older, setOlder] = useState<Page | null>(null), [busy, setBusy] = useState(false), [open, setOpen] = useState<string | null>(null);
  useEffect(() => { reload(); }, [stamp, reload]);
  const first = data?.runs ?? [], have = new Set(first.map((r) => r.id)), all = [...first, ...(older?.runs.filter((r) => !have.has(r.id)) ?? [])];
  const more = async () => {
    setBusy(true);
    try {
      const d = await api<Page>('GET', `/agents/runs?agent=${agent}&before=${all.at(-1)!.id}`);
      setOlder((p) => ({ runs: [...(p?.runs ?? []), ...d.runs], more: d.more }));
    } catch (e) { say((e as Error).message, true); } finally { setBusy(false); }
  };
  return (
    <section>
      <h3 className={css.h}>Work done</h3>
      <Loaded data={data} error={error} retry={reload}>{(d) => (all.length === 0 ? <p className={css.empty}>No work yet. Everything it does will be listed here.</p> : (
        <>
          <ul className={css.items}>{all.map((r) => (
            <li key={r.id} data-open={open === r.id || undefined}>
              <button type="button" aria-expanded={open === r.id} onClick={() => setOpen(open === r.id ? null : r.id)}>
                <span className={css.it}>{r.contact_name ?? (r.agent === 'manager' ? 'Morning summary' : 'Daily check')}</span>
                <Status s={r.status} />
                <span className={css.im}>{ago(r.finished_at ?? r.created_at)}</span>
              </button>
              {open === r.id && <div className={css.det}>{did(r) && <p>{did(r)}</p>}<Link to={`/agents/${r.agent}/${r.id}`} className={css.more}>See every step</Link></div>}
            </li>
          ))}</ul>
          {(older ?? d).more && <button className="btn" disabled={busy} onClick={() => void more()}>{busy ? 'Loading…' : 'Show older'}</button>}
        </>
      ))}</Loaded>
    </section>
  );
}

const did = (r: Run) => (r.status === 'failed' ? r.error ?? 'Something went wrong.' : r.summary ?? { queued: 'Waiting its turn.', running: 'Working on it now.', skipped: r.reason, waiting: null, done: null }[r.status]);
/** `who`: name the client (their own page names the agent instead). */
export const RunRow = ({ r, who = true }: { r: Run; who?: boolean }) => (
  <li><Link to={`/agents/${r.agent}/${r.id}`}>
    <span className={css.line}><b>{who ? r.contact_name ?? (r.agent === 'manager' ? 'Morning summary' : 'Daily check') : AGENTS[r.agent].name}</b><span className="muted">{ago(r.finished_at ?? r.created_at)}</span></span>
    <span className={css.did}>{did(r)}</span>
    {r.status !== 'done' && <span><Status s={r.status} /></span>}
  </Link></li>
);

const heading = (s: Step, agent: AgentKey) => {
  if (s.kind === 'write' && s.node === 'approvals') return 'Put up for approval';
  if (s.kind === 'write' && s.node === 'team') return 'Passed to the team';
  return KIND[s.kind] + (s.node && s.node !== agent && ['read', 'write', 'handoff'].includes(s.kind) ? ` ${isAgent(s.node) ? nameOf(s.node) : THINGS[s.node].name.toLowerCase()}` : '');
};
export function RunView({ id, stamp, changed }: { id: string; stamp: string; changed: () => void }) {
  const me = useMe(), say = useToast();
  const { data, error, reload } = useLoad<Detail>(`/agents/runs/${id}`);
  useEffect(() => { reload(); }, [stamp, reload]);
  const again = () => { reload(); changed(); };
  const retry = async () => { try { await api('POST', `/agents/runs/${id}/retry`, {}); say('Trying again'); } catch (e) { say((e as Error).message, true); } again(); };
  return (
    <Loaded data={data} error={error} retry={reload}>{({ run: r, steps, approvals, children }) => {
      const took = r.started_at && r.finished_at ? Math.max(0, (+new Date(r.finished_at) - +new Date(r.started_at)) / 1000) : null;
      const facts = [r.practice ? 'Practice answer, no AI used' : r.cost_micros !== null && `Cost ${cost(r.cost_micros)}`, took !== null && (took < 1 ? 'took under a second' : took < 90 ? `took ${count(Math.round(took), 'second')}` : `took ${count(Math.round(took / 60), 'minute')}`)];
      return (
        <>
          <div className="row"><Status s={r.status} /><span className="muted">{when(r.started_at ?? r.created_at, me.tenant.timezone)}</span></div>
          {r.contact_id && <Link to={`/contacts/${r.contact_id}`} className={css.who}>{r.contact_name ?? 'Client'}</Link>}
          {r.status === 'failed' ? <div className={css.bad}><p>{r.error ?? 'Something went wrong.'}</p>{me.can('manager') && <button className="btn" onClick={() => void retry()}>Try again</button>}</div> : did(r) && <p className={css.sum}>{did(r)}</p>}
          {r.reason && r.reason !== did(r) && <div><h3 className={css.h}>Why</h3><p>{r.reason}</p></div>}
          {approvals.map((a) => (isOpen(a) ? <ApprovalCard key={a.id} a={a} done={again} /> : <div key={a.id}><h3 className={css.h}>The draft. {outcome(a)}{a.decided_by && ` by ${me.nameOf(a.decided_by)}`}</h3><p className={css.words}>{a.final_text ?? a.draft}</p></div>))}
          <div>
            <h3 className={css.h}>Step by step</h3>
            {steps.length === 0 ? <p className="muted">It has not started yet.</p> : (
              <ol className={css.steps} style={color('#d4af37')}>{steps.map((s) => <li key={s.id} data-kind={s.kind}><span className="muted">{heading(s, r.agent)}</span><p>{s.body}</p></li>)}</ol>
            )}
          </div>
          {children.length > 0 && <div><h3 className={css.h}>What happened next</h3><ul className={css.runs}>{children.map((c) => <RunRow key={c.id} r={c} who={false} />)}</ul></div>}
          <p className="muted num">{facts.filter(Boolean).join(' · ')}</p>
          {r.parent_run_id && <Link to={`/agents/lead/${r.parent_run_id}`} className="btn"><Icon name="back" />The job before this one</Link>}
        </>
      );
    }}</Loaded>
  );
}
