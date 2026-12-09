/* Drafts waiting on a person. Nothing sends by itself: approve, copy, send it yourself, then mark it sent. */
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ago, api, useLoad, useMe } from '../api';
import { Empty, Loaded, color, useToast } from '../ui/kit';
import { AGENTS, type Approval } from './data';
import css from './agents.module.css';

const CHANNEL: Record<string, string> = { email: 'Email', sms: 'Text', phone: 'Call' };
export const isOpen = (a: Approval) => a.status === 'waiting' || (a.status === 'approved' && !a.sent_at);
export const outcome = (a: Approval) => (a.sent_at ? 'Sent' : { waiting: 'Waiting', approved: 'Approved', rejected: 'Rejected', expired: 'Out of date' }[a.status]);

/** `decided` comes from the page, which also counts the approved ones nobody has sent yet. */
export function Waiting({ stamp, decided, changed }: { stamp: string; decided: Approval[]; changed: () => void }) {
  const wait = useLoad<{ approvals: Approval[] }>('/agents/approvals?status=waiting'), { reload } = wait;
  const again = () => { reload(); changed(); };
  useEffect(() => { reload(); }, [stamp, reload]);
  const ready = decided.filter(isOpen), old = decided.filter((a) => !isOpen(a));
  return (
    <Loaded data={wait.data} error={wait.error} retry={again}>{({ approvals }) => (
      <>
        {ready.length > 0 && <section className="stack"><h3 className={css.h}>Approved, not sent yet</h3>{ready.map((a) => <ApprovalCard key={a.id} a={a} done={again} />)}</section>}
        {approvals.length > 0 && <section className="stack">{ready.length > 0 && <h3 className={css.h}>Needs your answer</h3>}{approvals.map((a) => <ApprovalCard key={a.id} a={a} done={again} />)}</section>}
        {approvals.length + ready.length === 0 && <Empty title="Nothing is waiting for you">When an agent writes a message, it stops here until someone approves it.</Empty>}
        {old.length > 0 && (
          <details className={css.old}><summary>Already dealt with</summary>
            <ul>{old.slice(0, 20).map((a) => <li key={a.id}><Link to={`/agents/${a.kind === 'nudge' ? 'followup' : 'reply'}/${a.run_id}`}>{a.contact_name ?? 'Client'}</Link><span className="muted">{outcome(a)} {ago(a.sent_at ?? a.decided_at ?? a.created_at)}</span></li>)}</ul>
          </details>
        )}
      </>
    )}</Loaded>
  );
}

/** One draft, from "approve?" through "copy" to "sent". `bare` leaves out the client's name on their own page. */
export function ApprovalCard({ a, done, bare }: { a: Approval; done: () => void; bare?: boolean }) {
  const me = useMe(), say = useToast();
  const [mode, setMode] = useState<'look' | 'edit' | 'reject'>('look');
  const [text, setText] = useState(a.draft), [note, setNote] = useState('');
  const [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null), [copied, setCopied] = useState(false);
  const final = a.final_text ?? a.draft;
  const go = async (path: 'decide' | 'sent', body: unknown, ok: string) => {
    setBusy(true); setError(null);
    try { await api('POST', `/agents/approvals/${a.id}/${path}`, body); say(ok); setMode('look'); done(); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  const approve = (words?: string) => void go('decide', { decision: 'approve', ...(words ? { text: words } : {}) }, 'Approved. Now copy it and send it');
  const copy = async () => {
    try { await navigator.clipboard.writeText(final); setCopied(true); say('Copied. Paste it into your own email or texts'); } catch { say('Could not copy. Select the text and copy it by hand', true); }
  };
  let controls;
  if (!me.canEdit(a.assigned_to)) controls = <p className="muted">{me.support ? 'Support can only look.' : `${me.nameOf(a.assigned_to)} looks after this client and answers this one.`}</p>;
  else if (a.status === 'approved' && !a.sent_at) controls = (
    <div className="row">
      <button className={`btn${copied ? '' : ' primary'}`} onClick={() => void copy()}>{copied ? 'Copy again' : 'Copy message'}</button>
      <button className={`btn${copied ? ' primary' : ''}`} disabled={busy} onClick={() => void go('sent', {}, 'Marked as sent')}>Mark as sent</button>
    </div>
  );
  else if (a.status !== 'waiting') controls = <p className="muted">{outcome(a)}</p>;
  else if (mode === 'edit') controls = (
    <div className="row">
      <button className="btn primary" disabled={busy || !text.trim()} onClick={() => approve(text.trim())}>Approve this version</button>
      <button className="btn" onClick={() => { setText(a.draft); setMode('look'); }}>Cancel</button>
    </div>
  );
  else if (mode === 'reject') controls = (
    <div className="row">
      <button className="btn danger" disabled={busy} onClick={() => void go('decide', { decision: 'reject', ...(note.trim() ? { note: note.trim() } : {}) }, 'Draft rejected')}>Reject draft</button>
      <button className="btn" onClick={() => setMode('look')}>Cancel</button>
    </div>
  );
  else controls = (
    <div className="row">
      <button className="btn primary" disabled={busy} onClick={() => approve()}>Approve</button>
      <button className="btn" onClick={() => setMode('edit')}>Edit</button>
      <button className="btn ghost" onClick={() => setMode('reject')}>Reject</button>
    </div>
  );
  return (
    <article className={css.draft} data-ready={a.status === 'approved' || undefined} aria-label={`Draft for ${a.contact_name ?? 'this client'}`}>
      <header>
        {bare ? <b>{a.status === 'approved' ? 'Approved, not sent yet' : `${a.kind === 'nudge' ? 'Nudge' : 'Reply'} to approve`}</b> : <Link to={`/contacts/${a.contact_id}`}>{a.contact_name ?? 'Client'}</Link>}
        <span className="pill" style={color(AGENTS[a.kind === 'nudge' ? 'followup' : 'reply'].tint)}>{CHANNEL[a.channel] ?? a.channel}</span>
        <span className="muted">{ago(a.created_at)}</span>
      </header>
      {mode === 'edit' ? <label className="field"><span>Your version</span><textarea value={text} onChange={(e) => setText(e.target.value)} rows={8} maxLength={4000} autoFocus /></label> : <p className={css.words}>{final}</p>}
      {a.why && mode === 'look' && a.status === 'waiting' && <p className="muted">{a.why}</p>}
      {mode === 'reject' && <label className="field"><span>What was wrong with it? (optional)</span><input value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} autoFocus /></label>}
      {error && <p className="error" role="alert">{error}</p>}
      {controls}
    </article>
  );
}
