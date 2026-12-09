/* One agent we run for a client: what it does, whose it is, today in numbers, its runs, and (owners) its reporting key. */
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ago, api, useLoad, useMe } from '../api';
import { Loaded, useToast } from '../ui/kit';
import { type ClientAgent, type ClientRun, type ClientRunStatus } from './data';
import { Chip, Kpi, LOOK_COLOR } from './parts';
import css from './agents.module.css';

type Page = { runs: ClientRun[]; more: boolean };
const STATUS: Record<ClientRunStatus, [string, string]> = { running: ['Working', '#5cc497'], done: ['Done', '#5cc497'], failed: ['Failed', '#e0576b'] };

export function ClientAgentPanel({ c, refresh }: { c: ClientAgent; refresh: () => void }) {
  const me = useMe();
  const stamp = [c.latest?.id, c.latest?.status, c.running, c.done_today, c.failed_today].join('|');
  return (
    <>
      {c.task ? <p className={css.role}>{c.task}</p> : <p className={css.role}>No description yet.</p>}
      <p className={css.for}>For <Link to={`/contacts/${c.client.id}`}>{c.client.name}</Link></p>
      <div className={css.kpis}>
        <Kpi n={c.done_today + c.failed_today + c.running} label="jobs today" />
        <Kpi n={c.running} label="working now" c={c.running ? LOOK_COLOR.working : undefined} />
        <Kpi n={c.failed_today} label="failed today" c={c.failed_today ? LOOK_COLOR.stuck : undefined} />
      </div>
      {c.state === 'error' && c.last_error && <div className={css.bad}><p>{c.last_error}</p></div>}
      {!c.reporting && <p className={css.empty}>Not reporting yet. Its runs show up here once the tool that runs it sends a report each time it works{me.user.role === 'owner' ? '. Connect it below.' : '. An owner can connect it.'}</p>}
      <ClientRuns id={c.id} stamp={stamp} />
      {me.user.role === 'owner' && !me.support && <Reporting c={c} refresh={refresh} />}
    </>
  );
}

function ClientRuns({ id, stamp }: { id: string; stamp: string }) {
  const say = useToast();
  const { data, error, reload } = useLoad<Page>(`/agents/client-agents/${id}/runs`);
  const [older, setOlder] = useState<Page | null>(null), [busy, setBusy] = useState(false), [open, setOpen] = useState<string | null>(null);
  useEffect(() => { reload(); }, [stamp, reload]);
  const first = data?.runs ?? [], have = new Set(first.map((r) => r.id)), all = [...first, ...(older?.runs.filter((r) => !have.has(r.id)) ?? [])];
  const more = async () => {
    setBusy(true);
    try {
      const d = await api<Page>('GET', `/agents/client-agents/${id}/runs?before=${all.at(-1)!.id}`);
      setOlder((p) => ({ runs: [...(p?.runs ?? []), ...d.runs], more: d.more }));
    } catch (e) { say((e as Error).message, true); } finally { setBusy(false); }
  };
  return (
    <section>
      <h3 className={css.h}>Work done</h3>
      <Loaded data={data} error={error} retry={reload}>{(d) => (all.length === 0 ? <p className={css.empty}>Nothing reported yet.</p> : (
        <>
          <ul className={css.items}>{all.map((r) => {
            const words = r.status === 'failed' ? r.error ?? r.detail : r.detail;
            return (
              <li key={r.id} data-open={open === r.id || undefined}>
                <button type="button" aria-expanded={open === r.id} onClick={() => setOpen(open === r.id ? null : r.id)}>
                  <span className={css.it}>{r.title ?? 'A run'}</span>
                  <Chip c={STATUS[r.status]?.[1] ?? '#a39c86'}>{STATUS[r.status]?.[0] ?? r.status}</Chip>
                  <span className={css.im}>{r.started_at ? ago(r.finished_at ?? r.started_at) : ''}</span>
                </button>
                {open === r.id && <div className={css.det}>{words ? <p className={r.status === 'failed' ? css.err : undefined}>{words}</p> : <p className="muted">No details were sent with this run.</p>}</div>}
              </li>
            );
          })}</ul>
          {(older ?? d).more && <button className="btn" disabled={busy} onClick={() => void more()}>{busy ? 'Loading…' : 'Show older'}</button>}
        </>
      ))}</Loaded>
    </section>
  );
}

/** Owners only. The key is shown once, right after it is made; the server keeps only a fingerprint of it. */
function Reporting({ c, refresh }: { c: ClientAgent; refresh: () => void }) {
  const say = useToast();
  const [made, setMade] = useState<{ key: string; url: string } | null>(null);
  const [ask, setAsk] = useState<'replace' | 'revoke' | null>(null), [busy, setBusy] = useState(false);
  const path = `/agents/client-agents/${c.id}/key`;
  const make = async () => {
    setBusy(true);
    try { const d = await api<{ key: string; prefix: string; url: string }>('POST', path, {}); setMade({ key: d.key, url: d.url }); setAsk(null); refresh(); }
    catch (e) { say((e as Error).message, true); } finally { setBusy(false); }
  };
  const revoke = async () => {
    setBusy(true);
    try { await api('DELETE', path); setMade(null); setAsk(null); say('Reporting is off. The old key no longer works'); refresh(); }
    catch (e) { say((e as Error).message, true); } finally { setBusy(false); }
  };
  const copy = async (text: string, what: string) => {
    try { await navigator.clipboard.writeText(text); say(`${what} copied`); } catch { say('Could not copy. Select the text and copy it by hand', true); }
  };
  return (
    <section className={css.connect}>
      <h3 className={css.h}>Connect reporting</h3>
      <p>The tool that runs this agent sends a short report to this address each time it works, using the key. That is how its work shows up here.</p>
      {made && (
        <div className={css.secret} role="status">
          <p><b>Copy these now.</b> The key is shown only this once. If it is lost, make a new one.</p>
          <span className={css.h}>Address</span>
          <div className={css.copy}><code>{made.url}</code><button type="button" className="btn" onClick={() => void copy(made.url, 'Address')}>Copy</button></div>
          <span className={css.h}>Key</span>
          <div className={css.copy}><code>{made.key}</code><button type="button" className="btn" onClick={() => void copy(made.key, 'Key')}>Copy</button></div>
          <button type="button" className="btn ghost" onClick={() => setMade(null)}>I have copied them</button>
        </div>
      )}
      {ask ? (
        <div className={css.ask}>
          <p>{ask === 'replace' ? 'The old key stops working at once. Make a new one?' : 'The old key stops working at once and its reports stop. Turn reporting off?'}</p>
          <div className="row">
            <button type="button" className={`btn ${ask === 'revoke' ? 'danger' : 'primary'}`} disabled={busy} onClick={() => void (ask === 'replace' ? make() : revoke())}>{ask === 'replace' ? 'Yes, make a new key' : 'Yes, turn it off'}</button>
            <button type="button" className="btn" onClick={() => setAsk(null)}>Cancel</button>
          </div>
        </div>
      ) : !made && (
        <div className="row">
          {c.reporting
            ? <><button type="button" className="btn" disabled={busy} onClick={() => setAsk('replace')}>Make a new key</button><button type="button" className="btn ghost" disabled={busy} onClick={() => setAsk('revoke')}>Turn reporting off</button></>
            : <button type="button" className="btn primary" disabled={busy} onClick={() => void make()}>{busy ? 'Working…' : 'Make a reporting key'}</button>}
        </div>
      )}
    </section>
  );
}
