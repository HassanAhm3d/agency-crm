/* For the client page: what the agents did for this person, and a way to ask for a draft. Small on purpose. */
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, useLoad, useMe } from '../api';
import { useToast } from '../ui/kit';
import { ApprovalCard, isOpen } from './Approvals';
import { RunRow } from './History';
import type { Approval, Overview, Run } from './data';
import css from './agents.module.css';

/** `changed` runs after a message is marked sent, because that also answers their inquiry and adds to their history. */
export default function CustomerAgents({ contactId, assignedTo, changed }: { contactId: string; assignedTo: string | null; changed?: () => void }) {
  const me = useMe(), say = useToast();
  const { data: o } = useLoad<Overview>('/agents');
  const runs = useLoad<{ runs: Run[]; more: boolean }>(`/agents/runs?contact=${contactId}`);
  const wait = useLoad<{ approvals: Approval[] }>('/agents/approvals?status=waiting'), done = useLoad<{ approvals: Approval[] }>('/agents/approvals?status=decided');
  const [busy, setBusy] = useState(false);
  const { reload: r1 } = runs, { reload: r2 } = wait, { reload: r3 } = done;
  const list = runs.data?.runs ?? [], working = list.some((r) => r.status === 'queued' || r.status === 'running');
  const drafts = [...(done.data?.approvals ?? []), ...(wait.data?.approvals ?? [])].filter((a) => a.contact_id === contactId && isOpen(a));
  const past = list.filter((r) => !drafts.some((a) => a.run_id === r.id)); // a draft on show already speaks for its job
  useEffect(() => { // only while something is under way
    if (!working) return;
    const t = setInterval(() => { if (!document.hidden) { r1(); r2(); } }, 2000);
    return () => clearInterval(t);
  }, [working, r1, r2]);
  if (!runs.data || !o || (o.mode === 'off' && list.length === 0)) return null;
  const on = o.mode !== 'off' && !o.spend.paused && !!o.agents.find((a) => a.key === 'reply')?.enabled;
  const draft = async () => {
    setBusy(true);
    try { await api('POST', `/agents/contacts/${contactId}/draft`, {}); say('The Reply agent is writing a draft'); } catch (e) { say((e as Error).message, true); }
    setBusy(false); r1(); r2();
  };
  return (
    <section className={css.mine} aria-label="Help from our agents">
      <header><h2>Help from our agents</h2>{on && me.canEdit(assignedTo) && drafts.length === 0 && <button className="btn small" disabled={busy || working} onClick={() => void draft()}>{busy || working ? 'Working…' : 'Draft a reply'}</button>}</header>
      {drafts.map((a) => <ApprovalCard key={a.id} a={a} bare done={() => { r1(); r2(); r3(); changed?.(); }} />)}
      {list.length === 0 && <p className="muted">No agent has worked on this client yet.</p>}
      {past.length > 0 && <ul className={css.runs}>{past.slice(0, 2).map((r) => <RunRow key={r.id} r={r} who={false} />)}</ul>}
      {past.length > 2 && <details className={css.old}><summary>Everything they did</summary><ul className={css.runs}>{past.slice(2).map((r) => <RunRow key={r.id} r={r} who={false} />)}</ul></details>}
      {o.mode === 'practice' && list.length > 0 && <p className="muted">Practice answers, no AI was used. <Link to="/agents">See the agents</Link></p>}
    </section>
  );
}
