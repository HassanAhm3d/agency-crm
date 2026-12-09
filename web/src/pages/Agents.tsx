import { lazy, Suspense, useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { ago, api, useLoad, useMe } from '../api';
import { Empty, Icon, Loaded, color, useToast } from '../ui/kit';
import { AGENTS, clientLook, clientWords, cost, isAgent, isThing, nameOf, stateWords, useClientAgents, useFeed, useNarrow, usePoll, type AgentInfo, type AgentKey, type Approval, type ClientAgent, type LiveStep, type Look, type NodeKey, type Overview } from '../agents/data';
import type { IconKey } from '../agents/icons';
import { AgentPanel, RunView } from '../agents/History';
import { ClientAgentPanel } from '../agents/ClientAgentPanel';
import { Waiting, isOpen } from '../agents/Approvals';
import { Chip, LOOK_COLOR, Orb, lookOf } from '../agents/parts';
import css from '../agents/agents.module.css';

const AgentMap = lazy(() => import('../agents/AgentMap')); // the canvas map only loads here

export default function Agents() {
  const { data, error, refresh } = usePoll<Overview>('/agents');
  return <Loaded data={data} error={error} retry={refresh}>{(o) => <Live o={o} lost={!!error} refresh={refresh} />}</Loaded>;
}

/** /agents, /agents/waiting, /agents/<agent>, /agents/<agent>/<job> and /agents/client/<id>, so the back button closes what it opened. */
function Live({ o, lost, refresh }: { o: Overview; lost: boolean; refresh: () => void }) {
  const me = useMe(), say = useToast(), go = useNavigate(), { pathname } = useLocation();
  const [, , which, job] = pathname.split('/');
  const { pulses, doing } = useFeed(o.live);
  const { list: clientList, refresh: refreshClients } = useClientAgents();
  const clients = clientList ?? [];
  const [list, setList] = useState(false);
  const agent = isAgent(which) ? o.agents.find((a) => a.key === which) : undefined;
  const ca = which === 'client' && job ? clients.find((c) => c.id === job) : undefined;
  const open = useCallback((k: AgentKey | 'waiting') => go(`/agents/${k}`), [go]);
  const to = useCallback((path: string) => go(path), [go]);
  const close = () => go('/agents'), here = which === 'client' ? `client-${job}` : which, was = useRef(here);
  useEffect(() => { // closed: back to the dot it was opened from
    if (!here && was.current) document.querySelector<HTMLElement>(`[data-agent="${was.current}"]`)?.focus({ preventScroll: true });
    was.current = here;
  }, [here]);
  const allOff = o.agents.every((a) => !a.enabled), { month_micros: spent, cap_micros: cap } = o.spend;
  const set = async (key: AgentKey | 'all', enabled: boolean) => {
    try { await api('PATCH', '/agents/settings', { agent: key, enabled }); say(key === 'all' ? (enabled ? 'All agents are on' : 'All agents are stopped') : `${AGENTS[key].name} is ${enabled ? 'resumed' : 'paused'}`); }
    catch (e) { say((e as Error).message, true); }
    refresh();
  };
  const stamp = o.agents.map((a) => [a.running, a.queued, a.waiting, a.done_today, a.failed_today, a.last_run?.id, a.last_run?.status].join()).join('|'); // open lists reload when this changes
  const { data: past, reload } = useLoad<{ approvals: Approval[] }>('/agents/approvals?status=decided');
  useEffect(() => { reload(); }, [stamp, reload]);
  const decided = past?.approvals ?? [], changed = () => { refresh(); reload(); };
  const toApprove = o.agents.reduce((n, a) => n + a.waiting, 0), toSend = decided.filter(isOpen).length, waiting = toApprove + toSend;
  const you = [toApprove && `${toApprove} to approve`, toSend && `${toSend} to send`].filter(Boolean).join(', ');
  const narrow = useNarrow(), now = headline(o, doing, narrow, waiting, you);
  const stuck = o.agents.filter((a) => a.state === 'stuck').map((a) => `${a.name} is stuck`);
  const busy = (a: AgentInfo) => !!doing[a.key] && a.state !== 'paused';
  const chosen = isAgent(which) ? which : which === 'waiting' ? 'approvals' : ca ? `ca:${ca.id}` : null;

  let panel: ReactNode = null;
  if (agent && job) panel = <Panel key={job} title={`${agent.name}: one job`} icon={agent.key} close={close} back={() => open(agent.key)}><RunView id={job} stamp={stamp} changed={changed} /></Panel>;
  else if (agent) {
    const look = lookOf(agent, busy(agent));
    panel = (
      <Panel key={agent.key} title={agent.name} icon={agent.key} look={look} close={close} chips={<><Chip c={LOOK_COLOR[look]}>{look === 'working' ? 'Working' : stateWords(agent)}</Chip><Chip c="#e6c46a">Our agent</Chip></>}>
        <AgentPanel a={agent} stamp={stamp} busy={busy(agent)} set={set} />
      </Panel>
    );
  } else if (which === 'waiting') panel = <Panel key="waiting" title="Waiting for you" icon="approvals" look={waiting ? 'waiting' : 'idle'} close={close}><Waiting stamp={stamp} decided={decided} changed={changed} /></Panel>;
  else if (which === 'client' && job) {
    panel = ca ? (
      <Panel key={ca.id} title={ca.name} icon="client" look={clientLook(ca)} close={close} chips={<><Chip c={LOOK_COLOR[clientLook(ca)]}>{clientWords(ca)}</Chip><Chip c="#e6c46a">For {ca.client.name}</Chip></>}>
        <ClientAgentPanel c={ca} refresh={refreshClients} />
      </Panel>
    ) : (
      <Panel key="client" title="Client agent" icon="client" close={close}>
        {clientList ? <Empty title="Not found">This agent may have been removed.</Empty> : <div className={css.load}><div className="spin" role="status" aria-label="Loading" /></div>}
      </Panel>
    );
  }

  return (
    <div className={css.stage} data-look="gold" data-open={!!panel || undefined}>
      <div className={css.now}>
        <h2 style={color(now.tint)}><span className="dot" data-live={now.live || undefined} />{now.title}</h2>
        <p>{lost ? 'No connection right now. This is how things were a moment ago.' : now.text}</p>
        {o.mode === 'practice' && <p className={css.practice}>Practice answers: no AI was used.</p>}
        <span className="sr" role="status">{[waiting > 0 && `Waiting for you: ${you}`, ...stuck].filter(Boolean).join('. ')}</span>
      </div>
      <div className={`float ${css.ways}`} role="group" aria-label="Show as">
        <button aria-pressed={!list} onClick={() => setList(false)}>Map</button><button aria-pressed={list} onClick={() => setList(true)}>List</button>
      </div>
      <div className={css.canvas}>
        {list ? <Plain o={o} clients={clients} doing={doing} open={open} to={to} waiting={waiting} you={you} /> : (
          <Suspense fallback={<div className={css.load}><div className="spin" role="status" aria-label="Loading" /></div>}>
            <AgentMap o={o} clients={clients} waiting={waiting} pulses={pulses} doing={doing} chosen={chosen} open={open} go={to} />
          </Suspense>
        )}
      </div>
      {me.can('manager') && o.mode !== 'off' && (
        <div className={css.foot}>
          {spent !== null && cap !== null && <div className={css.spend} style={{ ...color(spent >= cap ? '#e0576b' : '#d4af37'), '--part': `${Math.min(100, (spent / cap) * 100)}%` } as CSSProperties}><span><b className="num">{cost(spent)}</b> of {cost(cap)} this month</span><i /></div>}
          <button className="btn small" onClick={() => void set('all', allOff)}>{allOff ? 'Start all agents' : 'Stop all agents'}</button>
        </div>
      )}
      {panel}
    </div>
  );
}

const are = (l: AgentInfo[]) => `${new Intl.ListFormat('en', { type: 'conjunction' }).format(l.map((a) => a.name))} ${l.length > 1 ? 'are' : 'is'}`;
/** The one sentence that says what is going on. */
function headline(o: Overview, doing: Partial<Record<AgentKey, LiveStep>>, narrow: boolean, waiting: number, you: string): { title: string; text: string; tint: string; live?: boolean } {
  if (o.mode === 'off') return { title: 'The agents are not set up yet', text: 'They need an AI account connected before they can work. Everything else works as normal.', tint: '#a39c86' };
  if (o.spend.paused) return { title: 'The agents are paused', text: o.spend.paused, tint: '#e9a640' };
  if (o.agents.every((a) => !a.enabled)) return { title: 'All agents are stopped', text: 'Nothing new will start until they are turned back on.', tint: '#a39c86' };
  const busy = o.agents.filter((a) => a.state === 'working' || (doing[a.key] && a.state !== 'paused')), stuck = o.agents.filter((a) => a.state === 'stuck');
  if (busy.length) {
    const s = busy.map((a) => doing[a.key]).find(Boolean);
    return { title: `${are(busy)} working`, text: s && narrow ? [s.contact_name, s.body].filter(Boolean).join(': ') : s?.contact_name ? `On a job for ${s.contact_name}.` : 'On a job now.', tint: '#5cc497', live: true };
  }
  if (stuck.length) return { title: `${are(stuck)} stuck`, text: 'Open it to see what went wrong and try again.', tint: '#e0576b' };
  const last = o.agents.flatMap((a) => a.last_run?.finished_at ?? []).sort().at(-1);
  const text = last ? `No agent is working. Last job ${ago(last)}.` : 'No agent is working. They start when a new inquiry comes in.';
  return waiting ? { title: `${waiting} waiting for you`, text: `${you[0]!.toUpperCase()}${you.slice(1)}.${last ? ` Last job ${ago(last)}.` : ''}`, tint: '#e9a640' } : { title: 'All quiet', text, tint: '#d4af37' };
}

/** The same information as the map, in words. */
function Plain({ o, clients, doing, open, to, waiting, you }: { o: Overview; clients: ClientAgent[]; doing: Partial<Record<AgentKey, LiveStep>>; open: (k: AgentKey | 'waiting') => void; to: (path: string) => void; waiting: number; you: string }) {
  return (
    <ul className={css.plain}>
      {waiting > 0 && <li><button onClick={() => open('waiting')} data-agent="waiting"><Orb icon="approvals" look="waiting" /><span><b>Waiting for you</b><span className="muted">{you}</span></span><Chip c={LOOK_COLOR.waiting}>{waiting}</Chip></button></li>}
      {o.agents.map((a) => {
        const m = AGENTS[a.key], joined = new Set<NodeKey>([...m.uses, ...(m.hands ? [m.hands] : [])]), look = lookOf(a, !!doing[a.key] && a.state !== 'paused');
        for (const l of o.links) { const k = l.from === a.key ? l.to : l.to === a.key ? l.from : null; if (k && (isAgent(k) || isThing(k))) joined.add(k); }
        return (
          <li key={a.key}><button onClick={() => open(a.key)} data-agent={a.key}>
            <Orb icon={a.key} look={look} />
            <span><b>{a.name}</b><span className="muted">{m.does}</span><span className="muted">Connected to {[...joined].map((k) => (isAgent(k) ? `the ${nameOf(k)} agent` : nameOf(k).toLowerCase())).join(', ')}</span></span>
            <Chip c={LOOK_COLOR[look]}>{look === 'working' ? 'Working' : stateWords(a)}</Chip>
          </button></li>
        );
      })}
      {clients.length > 0 && <li className={css.group} role="presentation">Agents we run for clients</li>}
      {clients.map((c) => (
        <li key={c.id}><button onClick={() => to(`/agents/client/${c.id}`)} data-agent={`client-${c.id}`}>
          <Orb icon="client" look={clientLook(c)} />
          <span><b>{c.name}</b><span className="muted">For {c.client.name}</span>{c.task && <span className="muted">{c.task}</span>}</span>
          <Chip c={LOOK_COLOR[clientLook(c)]}>{clientWords(c)}</Chip>
        </button></li>
      ))}
    </ul>
  );
}

/** Beside the map on a laptop; a full sheet over it on a phone. */
function Panel({ title, icon, look, chips, close, back, children }: { title: string; icon: IconKey; look?: Look; chips?: ReactNode; close: () => void; back?: () => void; children: ReactNode }) {
  const narrow = useNarrow(), box = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const d = box.current;
    if (d instanceof HTMLDialogElement && !d.open) d.showModal();
    d?.querySelector('h2')?.focus({ preventScroll: true });
  }, [narrow]);
  const body = (
    <>
      <header>
        {back ? <button className="btn ghost" onClick={back} aria-label="Back to everything it did"><Icon name="back" /></button> : <Orb icon={icon} look={look} big />}
        <div><h2 tabIndex={-1}>{title}</h2>{chips && <div className={css.chips}>{chips}</div>}</div>
        <button className="btn ghost" onClick={close} aria-label="Close"><Icon name="x" /></button>
      </header>
      <div className={css.scroll}>{children}</div>
    </>
  );
  const ref = (e: HTMLElement | null) => { box.current = e; };
  return narrow ? <dialog ref={ref} className={css.sheet} aria-label={title} onCancel={(e) => { e.preventDefault(); close(); }}>{body}</dialog>
    : <aside ref={ref} className={css.panel} aria-label={title} onKeyDown={(e) => { if (e.key === 'Escape') close(); }}>{body}</aside>;
}
