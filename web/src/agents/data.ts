/* What the agents are, what they are joined to, and the live feed the map plays. No drawing in here. */
import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, api } from '../api';

export type AgentKey = 'lead' | 'reply' | 'followup' | 'manager';
export type ThingKey = 'inquiries' | 'customers' | 'deals' | 'tasks' | 'reports' | 'approvals' | 'team';
export type NodeKey = AgentKey | ThingKey;
export type AgentState = 'idle' | 'working' | 'waiting' | 'stuck' | 'paused';
export type RunStatus = 'queued' | 'running' | 'waiting' | 'done' | 'failed' | 'skipped';
export type StepKind = 'read' | 'think' | 'write' | 'handoff' | 'approval' | 'note';
export type AgentInfo = {
  key: AgentKey; name: string; enabled: boolean; state: AgentState; running: number; queued: number; waiting: number; failed_today: number; done_today: number;
  cost_today_micros: number | null; last_run: { id: string; status: RunStatus; summary: string | null; finished_at: string | null } | null;
};
export type LiveStep = { run_id: string; agent: AgentKey; node: NodeKey | null; kind: StepKind; body: string; at: string; contact_id: string | null; contact_name: string | null };
export type Overview = {
  mode: 'off' | 'practice' | 'live'; agents: AgentInfo[]; spend: { month_micros: number | null; cap_micros: number | null; paused: string | null };
  links: { from: NodeKey; to: NodeKey; count_today: number; last_at: string | null }[]; live: LiveStep[];
};
export type Run = {
  id: string; agent: AgentKey; status: RunStatus; trigger: string; practice: boolean; contact_id: string | null; contact_name: string | null; deal_id: string | null; parent_run_id: string | null;
  summary: string | null; reason: string | null; error: string | null; cost_micros: number | null; created_at: string; started_at: string | null; finished_at: string | null;
};
export type Step = { id: string; at: string; kind: StepKind; node: NodeKey | null; body: string };
export type Approval = {
  id: string; run_id: string; kind: 'reply' | 'nudge'; channel: string; draft: string; final_text: string | null; status: 'waiting' | 'approved' | 'rejected' | 'expired';
  contact_id: string; contact_name: string | null; assigned_to: string | null; why: string | null; created_at: string; decided_by: string | null; decided_at: string | null; sent_at: string | null;
};

/** One colour per agent. Amber and red are kept for "waiting" and "stuck". */
export const AGENTS: Record<AgentKey, { name: string; tint: string; does: string; uses: ThingKey[]; hands?: AgentKey }> = {
  lead: { name: 'Lead', tint: '#38bdf8', does: 'Reads each new inquiry, works out what they need and how ready they are, and gives it to someone on your team.', uses: ['inquiries', 'customers', 'team'], hands: 'reply' },
  reply: { name: 'Reply', tint: '#a77bf3', does: 'Writes an answer from the client’s history for you to approve. It cannot send anything.', uses: ['inquiries', 'customers', 'approvals'] },
  followup: { name: 'Follow-up', tint: '#6d97ff', does: 'Finds deals going quiet each day, adds a task, and writes a nudge for you to approve.', uses: ['deals', 'customers', 'tasks', 'approvals'] },
  manager: { name: 'Manager', tint: '#4ec26a', does: 'Writes a short summary each morning: what came in, what is stuck and who to call.', uses: ['inquiries', 'deals', 'tasks', 'approvals', 'reports'] },
};
export const AGENT_KEYS = Object.keys(AGENTS) as AgentKey[];
export const THINGS: Record<ThingKey, { name: string; to: string }> = {
  inquiries: { name: 'Inquiries', to: '/contacts?filter=waiting' }, customers: { name: 'Clients', to: '/contacts' }, deals: { name: 'Deals', to: '/board' },
  tasks: { name: 'Tasks', to: '/tasks' }, reports: { name: 'Reports', to: '/reports' }, approvals: { name: 'Approvals', to: '/agents/waiting' }, team: { name: 'Team', to: '/settings' },
};
export const isAgent = (k: string | null | undefined): k is AgentKey => !!k && k in AGENTS;
export const isThing = (k: string): k is ThingKey => k in THINGS;
export const nameOf = (k: NodeKey) => (isAgent(k) ? AGENTS[k].name : THINGS[k].name);
export const pair = (a: string, b: string) => [a, b].sort().join('-');

const usd = new Intl.NumberFormat('en-CA', { style: 'currency', currency: 'USD' });
export const cost = (micros: number) => (micros > 0 && micros < 10_000 ? 'under 1¢' : usd.format(micros / 1e6).replace(/\.00$/, ''));
export const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** What an agent is doing, in one or two words. */
export function stateWords(a: AgentInfo): string {
  if (a.state === 'paused') return a.enabled ? 'Paused' : 'Off';
  if (a.state === 'working') return 'Working';
  if (a.state === 'stuck') return 'Stuck';
  if (a.state === 'waiting') return `${a.waiting} waiting for you`;
  return a.done_today ? `${a.done_today} done today` : 'Ready';
}

/** Asks again every couple of seconds while the tab is showing, and not at all while it is hidden. */
export function usePoll<T>(path: string, every = 2000) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const now = useRef<() => void>(() => {});
  useEffect(() => {
    let timer = 0, turn = 0, on = true;
    const ask = async () => {
      clearTimeout(timer);
      const mine = ++turn, current = () => on && mine === turn;
      let wait = every;
      try { const d = await api<T>('GET', path); if (current()) { setData(d); setError(null); } }
      catch (e) { if (current()) setError((e as Error).message); wait = every * 4; }
      if (current() && !document.hidden) timer = window.setTimeout(() => void ask(), wait);
    };
    const seen = () => { if (document.hidden) { clearTimeout(timer); turn++; } else void ask(); };
    now.current = () => void ask();
    void ask();
    document.addEventListener('visibilitychange', seen);
    return () => { on = false; clearTimeout(timer); document.removeEventListener('visibilitychange', seen); };
  }, [path, every]);
  return { data, error, refresh: useCallback(() => now.current(), []) };
}

export type Pulse = { id: number; from: NodeKey; to: NodeKey; tint: string };
const idOf = (s: LiveStep) => [s.run_id, s.at, s.kind, s.node, s.body].join('|');
/** Which way a recorded step moved: reading pulls towards the agent, everything else goes out from it. */
const move = (s: LiveStep): { from: NodeKey; to: NodeKey } | null => (!s.node || s.node === s.agent || s.kind === 'think' || s.kind === 'note' ? null : s.kind === 'read' ? { from: s.node, to: s.agent } : { from: s.agent, to: s.node });
/** A person answering a draft is recorded on the agent's job too. The line lights up, but the agent is not "working". */
const byPerson = (s: LiveStep) => s.kind === 'approval' || (s.kind === 'write' && s.node === 'customers' && s.agent !== 'lead');
/**
 * Plays recorded steps one after another, so work that took a tenth of a second can still be followed by eye.
 * Nothing is invented: no new steps, no movement.
 */
export function useFeed(live: LiveStep[]) {
  const [pulses, setPulses] = useState<Pulse[]>([]);
  const [doing, setDoing] = useState<Partial<Record<AgentKey, LiveStep>>>({});
  const box = useRef({ seen: new Set<string>(), queue: [] as LiveStep[], timer: 0, next: 1, skipOld: true, clear: {} as Partial<Record<AgentKey, number>> });
  useEffect(() => {
    const b = box.current;
    const seen = () => { if (document.hidden) { b.queue = []; b.skipOld = true; } };
    document.addEventListener('visibilitychange', seen);
    return () => { document.removeEventListener('visibilitychange', seen); clearTimeout(b.timer); b.timer = 0; b.queue = []; b.seen.clear(); b.skipOld = true; };
  }, []);
  useEffect(() => {
    const b = box.current, cut = b.skipOld ? Date.now() - 15_000 : 0; // just opened: only what is really recent
    b.skipOld = false;
    const fresh = live.filter((s) => !b.seen.has(idOf(s)) && +new Date(s.at) > cut).reverse();
    b.seen = new Set(live.map(idOf));
    b.queue = [...b.queue, ...fresh].slice(-16);
    const play = () => {
      const s = b.queue.shift();
      if (!s) { b.timer = 0; return; }
      if (!byPerson(s) && s.kind !== 'note') {
        setDoing((d) => ({ ...d, [s.agent]: s }));
        clearTimeout(b.clear[s.agent]);
        b.clear[s.agent] = window.setTimeout(() => setDoing((d) => ({ ...d, [s.agent]: undefined })), 3200);
      }
      const m = move(s);
      if (m) {
        const p: Pulse = { id: b.next++, ...m, tint: byPerson(s) ? '#f2a33c' : AGENTS[s.agent].tint };
        setPulses((l) => [...l, p]);
        setTimeout(() => setPulses((l) => l.filter((x) => x.id !== p.id)), 1900);
      }
      b.timer = window.setTimeout(play, b.queue.length > 8 ? 450 : 900);
    };
    if (!b.timer && b.queue.length) play();
  }, [live]);
  return { pulses, doing };
}

export function useNarrow(q = '(max-width: 900px)') {
  const [on, set] = useState(() => matchMedia(q).matches);
  useEffect(() => { const m = matchMedia(q), f = () => set(m.matches); m.addEventListener('change', f); return () => m.removeEventListener('change', f); }, [q]);
  return on;
}

/* Agents we run for clients. They live in the client's own tools and report here; see /api/agents/client-agents. */
export type ClientRunStatus = 'running' | 'done' | 'failed';
export type ClientAgent = {
  id: string; name: string; task: string | null; stage: string; state: 'running' | 'idle' | 'error' | 'unknown'; reporting: boolean;
  client: { id: string; name: string }; last_run_at: string | null; last_error: string | null; running: number; done_today: number; failed_today: number;
  latest: { id: string; status: ClientRunStatus; title: string | null; started_at: string | null; finished_at: string | null } | null;
};
export type ClientRun = { id: string; status: ClientRunStatus; title: string | null; detail: string | null; error: string | null; started_at: string | null; finished_at: string | null };

/** What a client agent is doing, in one or two words. Not reporting yet = we only know it exists. */
export function clientWords(c: ClientAgent): string {
  if (!c.reporting && !c.last_run_at) return 'Not reporting yet';
  if (c.state === 'running' || c.running > 0) return 'Working';
  if (c.state === 'error') return 'Stuck';
  return c.done_today ? `${c.done_today} done today` : 'Idle';
}
export type Look = 'working' | 'waiting' | 'stuck' | 'paused' | 'idle' | 'silent';
export const clientLook = (c: ClientAgent): Look => (!c.reporting && !c.last_run_at ? 'silent' : c.state === 'running' || c.running > 0 ? 'working' : c.state === 'error' ? 'stuck' : 'idle');

/**
 * The client agents, asked for every few seconds. `null` while loading or when the server has no such list
 * (then the map simply shows no client group).
 */
export function useClientAgents(every = 5000) {
  const [list, setList] = useState<ClientAgent[] | null>(null);
  const [gone, setGone] = useState(false);
  const now = useRef<() => void>(() => {});
  useEffect(() => {
    let timer = 0, on = true, turn = 0;
    const ask = async () => {
      clearTimeout(timer);
      const mine = ++turn;
      let wait = every;
      try { const d = await api<{ agents: ClientAgent[] }>('GET', '/agents/client-agents'); if (on && mine === turn) { setList(Array.isArray(d?.agents) ? d.agents : []); setGone(false); } }
      catch (e) {
        if (e instanceof ApiError && (e.status === 404 || e.status === 403)) { if (on) { setList([]); setGone(true); } return; } // not built here, or not for this person
        wait = every * 4;
      }
      if (on && mine === turn && !document.hidden) timer = window.setTimeout(() => void ask(), wait);
    };
    const seen = () => { if (document.hidden) { clearTimeout(timer); turn++; } else void ask(); };
    now.current = () => void ask();
    void ask();
    document.addEventListener('visibilitychange', seen);
    return () => { on = false; clearTimeout(timer); document.removeEventListener('visibilitychange', seen); };
  }, [every]);
  return { list, gone, refresh: useCallback(() => now.current(), []) };
}

