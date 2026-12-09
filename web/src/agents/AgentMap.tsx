/*
 * The live map: an Obsidian-style force graph drawn on one <canvas>, in the gold look.
 * Movement that means something (rings, flowing dots, comets) only ever comes from real data:
 * the agents' state, steps recorded in agent_steps (useFeed) and runs reported by client agents.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { AGENTS, AGENT_KEYS, THINGS, clientLook, clientWords, isAgent, isThing, pair, stateWords, type AgentInfo, type AgentKey, type ClientAgent, type LiveStep, type Look, type Overview, type Pulse, type ThingKey } from './data';
import { PATHS, type IconKey } from './icons';
import css from './map.module.css';

/** The gold look. */
const LK = {
  line: '212,175,55', lineA: .2, lineUsed: .32, on: '#e6c46a', flow: '#f1d27a', agentBg: '#0f1524', agentLine: '#b8973f', icon: '#e6c46a', glow: 'rgba(212,175,55,.55)',
  client: '#d4af37', thing: '#5f667a', wait: '#e9a640', waitInk: '#1c1204', label: '#f3ecd9', thingLabel: '#a39c86', clientLabel: '#e6c46a', halo: '9,12,20', focus: '#f3ecd9',
  st: { working: '#5cc497', waiting: '#e9a640', idle: '#3d4456', stuck: '#e0576b', paused: '#4a5060', silent: '#4a5060' } as Record<Look, string>,
};
const FONT = "'Manrope Variable', Manrope, system-ui, sans-serif";
const SEED: Record<string, [number, number]> = { lead: [-90, -40], reply: [20, -90], followup: [70, 40], manager: [-40, 80], inquiries: [-170, 10], customers: [-10, 0], deals: [60, 130], tasks: [160, 60], reports: [-90, 170], approvals: [190, -20], team: [-170, -110] };

type Kind = 'agent' | 'cagent' | 'thing' | 'client';
type Spec = { id: string; kind: Kind; label: string; status?: string; look?: Look; icon?: IconKey; r: number; count?: number; seed: [number, number]; aria: string; act: () => void };
type N = Spec & { x: number; y: number; vx: number; vy: number };
type E = { a: N; b: N; len: number; agent: N | null; used: boolean };
type Comet = { a: string; b: string; t0: number; color: string };
type Rect = [number, number, number, number];
type State = {
  nodes: N[]; byId: Map<string, N>; edges: E[]; alpha: number; cam: { x: number; y: number; k: number }; touched: boolean; W: number; H: number; dpr: number;
  over: string | null; key: string | null; chosen: string | null; drag: N | null; pan: null | { px: number; py: number; cx: number; cy: number };
  down: null | { x: number; y: number; n: N | null; moved: boolean }; pts: Map<number, { x: number; y: number }>; pinch: null | { d: number; k: number };
  comets: Comet[]; seen: Map<number, number>; latest: Map<string, string> | null; reduced: boolean; text: Map<string, number>;
  setTouched: (v: boolean) => void; setNarrow: (v: boolean) => void;
};

type Props = {
  o: Overview; clients: ClientAgent[]; waiting: number; pulses: Pulse[]; doing: Partial<Record<AgentKey, LiveStep>>;
  chosen: string | null; open: (k: AgentKey | 'waiting') => void; go: (path: string) => void;
};

const lookOf = (a: AgentInfo, step?: LiveStep): Look => (a.state === 'paused' ? 'paused' : step || a.state === 'working' ? 'working' : a.state);

export default function AgentMap({ o, clients, waiting, pulses, doing, chosen, open, go }: Props) {
  const wrap = useRef<HTMLDivElement>(null), cv = useRef<HTMLCanvasElement>(null);
  const [touched, setTouched] = useState(false);
  const [narrow, setNarrow] = useState(false);
  /* A client's agents only show once the client is tapped, so a client with twenty agents never floods the map. */
  const [hub, setHub] = useState<string | null>(null);
  const openHub = chosen?.startsWith('ca:') ? clients.find((c) => `ca:${c.id}` === chosen)?.client.id ?? hub : hub;

  /* What to draw, from the API only. */
  const specs = useMemo(() => {
    const list: Spec[] = [];
    for (const a of o.agents) {
      const look = lookOf(a, doing[a.key]), words = look === 'working' ? 'Working' : stateWords(a);
      list.push({ id: a.key, kind: 'agent', label: a.name, status: words, look, icon: a.key, r: 30, seed: SEED[a.key] ?? [0, 0], aria: `${a.name} agent: ${words}. ${AGENTS[a.key].does}`, act: () => open(a.key) });
    }
    for (const k of Object.keys(THINGS) as ThingKey[]) {
      const you = k === 'approvals';
      list.push({
        id: k, kind: 'thing', label: you ? (waiting ? 'Waiting for you' : 'Nothing waiting') : THINGS[k].name, r: you ? (waiting ? 12 : 8) : 7, count: you ? waiting : undefined, seed: SEED[k] ?? [0, 0],
        aria: you ? (waiting ? `${waiting} waiting for you. Open the list` : 'Nothing is waiting for you. Open the list') : `Open ${THINGS[k].name.toLowerCase()}`,
        act: () => (you ? open('waiting') : go(THINGS[k].to)),
      });
    }
    const hubs = [...new Map(clients.map((c) => [c.client.id, c.client])).values()], R = 250;
    hubs.forEach((h, i) => {
      const ang = -Math.PI / 2 + (i - (hubs.length - 1) / 2) * Math.min(1.1, (2 * Math.PI) / hubs.length);
      const mine = clients.filter((c) => c.client.id === h.id), looks = mine.map(clientLook), shown = openHub === h.id;
      const stuck = looks.filter((l) => l === 'stuck').length, busy = looks.filter((l) => l === 'working').length;
      const sum = [`${mine.length} agent${mine.length === 1 ? '' : 's'}`, stuck ? `${stuck} stuck` : busy ? `${busy} working` : ''].filter(Boolean).join(' · ');
      list.push({
        id: `cl:${h.id}`, kind: 'client', label: h.name, status: sum, look: stuck ? 'stuck' : busy ? 'working' : 'idle', r: 11, count: mine.length, seed: [Math.cos(ang) * R, Math.sin(ang) * R],
        aria: `Client ${h.name}: ${sum}. ${shown ? 'Hide' : 'Show'} their agents`, act: () => setHub((v) => (v === h.id ? null : h.id)),
      });
      if (!shown) return;
      mine.forEach((c, j) => {
        const a2 = ang + (j - (mine.length - 1) / 2) * .32, words = clientWords(c);
        list.push({
          id: `ca:${c.id}`, kind: 'cagent', label: c.name, status: words, look: clientLook(c), icon: 'client', r: 19, seed: [Math.cos(a2) * (R + 80), Math.sin(a2) * (R + 80)],
          aria: `${c.name}, an agent we run for ${h.name}: ${words}.${c.task ? ` ${c.task}` : ''}`, act: () => go(`/agents/client/${c.id}`),
        });
      });
    });
    return list;
  }, [o.agents, doing, waiting, clients, open, go, openHub]);

  const links = useMemo(() => {
    const m = new Map<string, { a: string; b: string; used: boolean }>();
    const add = (a: string, b: string, used = false) => { const k = pair(a, b), was = m.get(k); m.set(k, { a: was?.a ?? a, b: was?.b ?? b, used: used || !!was?.used }); };
    for (const k of AGENT_KEYS) for (const u of [...AGENTS[k].uses, ...(AGENTS[k].hands ? [AGENTS[k].hands] : [])]) add(k, u);
    for (const l of o.links) if (l.from !== l.to && [l.from, l.to].every((x) => isAgent(x) || isThing(x))) add(l.from, l.to, l.count_today > 0);
    for (const c of clients) { add(`ca:${c.id}`, `cl:${c.client.id}`, c.done_today + c.failed_today + c.running > 0); add(`cl:${c.client.id}`, 'customers'); }
    return [...m.values()];
  }, [o.links, clients]);

  /* Everything the drawing loop reads, kept in one box so the loop never restarts. */
  const S = useRef<State>({
    nodes: [], byId: new Map(), edges: [], alpha: 1, cam: { x: 0, y: 0, k: 1 }, touched: false, W: 0, H: 0, dpr: 1,
    over: null, key: null, chosen: null, drag: null, pan: null, down: null, pts: new Map(), pinch: null,
    comets: [], seen: new Map(), latest: null, reduced: matchMedia('(prefers-reduced-motion: reduce)').matches, text: new Map(),
    setTouched: () => {}, setNarrow: () => {},
  });
  useEffect(() => { S.current.chosen = chosen; S.current.setTouched = setTouched; S.current.setNarrow = setNarrow; });

  /* Rebuild nodes, keeping where every known dot already is. */
  useEffect(() => {
    const s = S.current, old = s.byId, byId = new Map<string, N>();
    let fresh = 0;
    const nodes = specs.map((p) => {
      const was = old.get(p.id);
      if (!was) fresh++;
      const n: N = was ? Object.assign(was, p) : { ...p, x: p.seed[0] + Math.random() * 4, y: p.seed[1] + Math.random() * 4, vx: 0, vy: 0 };
      byId.set(p.id, n);
      return n;
    });
    s.nodes = nodes; s.byId = byId;
    s.edges = links.flatMap(({ a, b, used }) => {
      const A = byId.get(a), B = byId.get(b);
      if (!A || !B) return [];
      const agent = isA(A) ? A : isA(B) ? B : null;
      return [{ a: A, b: B, len: A.kind === 'cagent' || B.kind === 'cagent' ? 48 : A.kind === 'agent' && B.kind === 'agent' ? 110 : 82, agent, used }];
    });
    if (fresh) s.alpha = Math.max(s.alpha, old.size ? .5 : 1);
    if (s.reduced && fresh) { for (let i = 0; i < 500; i++) simulate(s, true); s.alpha = 0; fit(s, 1); }
  }, [specs, links]);

  /* Recorded steps from useFeed: one comet each, along the line they really moved on. */
  useEffect(() => {
    const s = S.current, now = performance.now();
    for (const p of pulses) {
      if (s.seen.has(p.id)) continue;
      s.seen.set(p.id, now);
      if (!s.reduced) s.comets.push({ a: p.from, b: p.to, t0: now, color: p.tint === '#f2a33c' ? LK.wait : LK.flow });
    }
    for (const [id, t] of s.seen) if (now - t > 10_000) s.seen.delete(id);
  }, [pulses]);

  /* A client agent reported a new run: one comet from it to its client. Not for what was there on arrival. */
  useEffect(() => {
    const s = S.current, now = performance.now(), first = !s.latest, latest = s.latest ?? new Map<string, string>();
    for (const c of clients) {
      const id = c.latest?.id ?? '', was = latest.get(c.id);
      if (!first && !s.reduced && id && was !== undefined && id !== was) s.comets.push({ a: `ca:${c.id}`, b: `cl:${c.client.id}`, t0: now, color: c.latest?.status === 'failed' ? LK.st.stuck : LK.flow });
      latest.set(c.id, id);
    }
    s.latest = latest;
  }, [clients]);

  /* Canvas, size, input and the drawing loop. Set up once. */
  useEffect(() => {
    const s = S.current, c = cv.current!, x = c.getContext('2d')!;
    const size = () => {
      s.dpr = devicePixelRatio || 1; s.W = c.clientWidth; s.H = c.clientHeight;
      c.width = Math.round(s.W * s.dpr); c.height = Math.round(s.H * s.dpr);
      s.setNarrow(s.W < 620);
      if (!s.touched) fit(s, 1);
    };
    const ro = new ResizeObserver(size);
    ro.observe(wrap.current!);
    size();
    void document.fonts?.ready.then(() => s.text.clear()); // names were measured in the fallback font

    const at = (e: { clientX: number; clientY: number }) => { const b = c.getBoundingClientRect(); return { px: e.clientX - b.left, py: e.clientY - b.top }; };
    const hit = (px: number, py: number, finger: boolean) => {
      let best: N | null = null, bd = 1e9;
      for (const n of s.nodes) { const d = Math.hypot(sx(s, n) - px, sy(s, n) - py); if (d < Math.max(sr(s, n) + (finger ? 14 : 8), finger ? 24 : 16) && d < bd) { bd = d; best = n; } }
      return best;
    };
    const touch = () => { if (!s.touched) { s.touched = true; s.setTouched(true); } };
    const zoomAt = (px: number, py: number, k: number) => {
      k = Math.min(3, Math.max(.35, k));
      const wx = (px - s.W / 2) / s.cam.k - s.cam.x, wy = (py - s.H / 2) / s.cam.k - s.cam.y;
      s.cam.k = k; s.cam.x = (px - s.W / 2) / k - wx; s.cam.y = (py - s.H / 2) / k - wy;
    };
    const down = (e: PointerEvent) => {
      c.setPointerCapture(e.pointerId);
      const { px, py } = at(e);
      s.pts.set(e.pointerId, { x: px, y: py });
      if (s.pts.size === 2) {
        const [p, q] = [...s.pts.values()];
        s.pinch = { d: Math.hypot(p!.x - q!.x, p!.y - q!.y) || 1, k: s.cam.k }; s.drag = null; s.pan = null; s.down = null;
        return;
      }
      const n = hit(px, py, e.pointerType !== 'mouse');
      s.down = { x: px, y: py, n, moved: false };
      if (n) s.drag = n; else s.pan = { px, py, cx: s.cam.x, cy: s.cam.y };
    };
    const move = (e: PointerEvent) => {
      const { px, py } = at(e);
      if (s.pts.has(e.pointerId)) s.pts.set(e.pointerId, { x: px, y: py });
      if (s.pinch && s.pts.size >= 2) {
        const [p, q] = [...s.pts.values()];
        touch(); zoomAt((p!.x + q!.x) / 2, (p!.y + q!.y) / 2, s.pinch.k * (Math.hypot(p!.x - q!.x, p!.y - q!.y) / s.pinch.d));
        return;
      }
      if (!s.down) {
        if (e.pointerType === 'mouse') { const n = hit(px, py, false); s.over = n?.id ?? null; c.style.cursor = n ? 'pointer' : 'grab'; }
        return;
      }
      if (!s.down.moved && Math.hypot(px - s.down.x, py - s.down.y) < 6) return; // still a tap
      s.down.moved = true;
      touch();
      if (s.drag) { s.drag.x = (px - s.W / 2) / s.cam.k - s.cam.x; s.drag.y = (py - s.H / 2) / s.cam.k - s.cam.y; s.drag.vx = s.drag.vy = 0; s.alpha = Math.max(s.alpha, .25); c.style.cursor = 'grabbing'; }
      else if (s.pan) { s.cam.x = s.pan.cx + (px - s.pan.px) / s.cam.k; s.cam.y = s.pan.cy + (py - s.pan.py) / s.cam.k; c.style.cursor = 'grabbing'; }
    };
    const up = (e: PointerEvent) => {
      const { px, py } = at(e), d = s.down;
      s.pts.delete(e.pointerId);
      if (s.pts.size < 2) s.pinch = null;
      s.down = null; s.drag = null; s.pan = null;
      if (d?.n && !d.moved) d.n.act();
      c.style.cursor = e.pointerType === 'mouse' && hit(px, py, false) ? 'pointer' : 'grab';
    };
    const cancel = (e: PointerEvent) => { s.pts.delete(e.pointerId); s.pinch = null; s.down = null; s.drag = null; s.pan = null; };
    const leave = (e: PointerEvent) => { if (e.pointerType === 'mouse' && !s.down) s.over = null; };
    const wheel = (e: WheelEvent) => { e.preventDefault(); touch(); const { px, py } = at(e); zoomAt(px, py, s.cam.k * Math.exp(-e.deltaY * .0015)); };
    c.addEventListener('pointerdown', down); c.addEventListener('pointermove', move); c.addEventListener('pointerup', up); c.addEventListener('pointercancel', cancel); c.addEventListener('pointerleave', leave);
    c.addEventListener('wheel', wheel, { passive: false });

    let raf = 0;
    const frame = (ts: number) => { simulate(s, false); if (!s.touched) fit(s, s.reduced ? 1 : .12); draw(s, x, ts); raf = requestAnimationFrame(frame); };
    raf = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(raf); ro.disconnect();
      c.removeEventListener('pointerdown', down); c.removeEventListener('pointermove', move); c.removeEventListener('pointerup', up); c.removeEventListener('pointercancel', cancel); c.removeEventListener('pointerleave', leave);
      c.removeEventListener('wheel', wheel);
    };
  }, []);

  const refit = () => { S.current.touched = false; setTouched(false); };
  return (
    <div ref={wrap} className={css.map}>
      <canvas ref={cv} className={css.canvas} role="img" aria-label="Map of our agents, what they are connected to and the agents we run for clients. Press Tab to go through them one by one, or use the List view." />
      {/* The same dots as real buttons, for the keyboard and screen readers. Focus lights the dot on the map. */}
      <ul className={css.keys} aria-label="Agents and what they use">
        {specs.map((n) => (
          <li key={n.id}>
            <button type="button" data-agent={n.kind === 'agent' ? n.id : n.id === 'approvals' ? 'waiting' : n.kind === 'cagent' ? `client-${n.id.slice(3)}` : undefined}
              onFocus={() => { S.current.key = n.id; }} onBlur={() => { if (S.current.key === n.id) S.current.key = null; }} onClick={n.act}>{n.aria}</button>
          </li>
        ))}
      </ul>
      <div className={css.foot}>
        {touched ? <button type="button" className={css.fit} onClick={refit}>Fit to screen</button>
          : <p className={css.hint}>{narrow ? 'Tap an agent to see its work. Drag to move, pinch to zoom.' : 'Click an agent to see its work. Drag to move, scroll to zoom.'}</p>}
      </div>
    </div>
  );
}

/* ---------- the graph ---------- */
const sx = (s: State, n: N) => s.W / 2 + (n.x + s.cam.x) * s.cam.k;
const sy = (s: State, n: N) => s.H / 2 + (n.y + s.cam.y) * s.cam.k;
const sr = (s: State, n: N) => n.r * Math.max(.75, Math.min(s.cam.k, 1.4));
const isA = (n: N) => n.kind === 'agent' || n.kind === 'cagent';

/** One tick of the force layout: push apart, pull along lines, keep a gap, drift to the middle. */
function simulate(s: State, force: boolean) {
  const all = s.nodes, k0 = force ? Math.max(s.alpha, .3) : s.alpha;
  if (k0 <= .02) return;
  for (let i = 0; i < all.length; i++) {
    const a = all[i]!;
    for (let j = i + 1; j < all.length; j++) {
      const b = all[j]!; let dx = a.x - b.x, dy = a.y - b.y;
      const f = Math.min(1400 / Math.max(dx * dx + dy * dy, 100), 2) * k0 * .5;
      dx *= f; dy *= f; a.vx += dx; a.vy += dy; b.vx -= dx; b.vy -= dy;
    }
  }
  /* room for names: dots never sit closer than their names need */
  for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) {
    const a = all[i]!, b = all[j]!, dx = b.x - a.x, dy = b.y - a.y, d = Math.hypot(dx, dy) || 1;
    const m = a.r + b.r + (a.kind === 'agent' && b.kind === 'agent' ? 64 : a.kind === 'agent' || b.kind === 'agent' ? 44 : 30);
    if (d < m) { const f = ((m - d) / d) * .5; a.vx -= dx * f; a.vy -= dy * f; b.vx += dx * f; b.vy += dy * f; }
  }
  for (const l of s.edges) {
    const dx = l.b.x - l.a.x, dy = l.b.y - l.a.y, d = Math.hypot(dx, dy) || 1, f = (d - l.len) * .05 * k0;
    l.a.vx += (dx / d) * f; l.a.vy += (dy / d) * f; l.b.vx -= (dx / d) * f; l.b.vy -= (dy / d) * f;
  }
  for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) {
    const a = all[i]!, b = all[j]!, dx = b.x - a.x, dy = b.y - a.y, d = Math.hypot(dx, dy) || 1, m = a.r + b.r + (isA(a) || isA(b) ? 84 : 56);
    if (d < m) { const f = ((m - d) / d) * .5; a.vx -= dx * f; a.vy -= dy * f; b.vx += dx * f; b.vy += dy * f; }
  }
  const gx = .008;
  for (const n of all) { n.vx -= n.x * gx * k0; n.vy -= n.y * .008 * k0; if (n !== s.drag) { n.x += n.vx; n.y += n.vy; } n.vx *= .6; n.vy *= .6; }
  if (!force) s.alpha *= .995;
}

/** Frame everything, with room for the names under the dots. `ease` 1 jumps there. */
function fit(s: State, ease: number) {
  if (!s.nodes.length || !s.W || !s.H) return;
  let a = 1e9, b = 1e9, c = -1e9, d = -1e9;
  const side = s.W >= 620 ? 34 : 62;
  for (const n of s.nodes) { a = Math.min(a, n.x - n.r - side); b = Math.min(b, n.y - n.r - 22); c = Math.max(c, n.x + n.r + side); d = Math.max(d, n.y + n.r + 38); }
  const top = s.W >= 620 ? 96 : 130, bottom = s.W >= 620 ? 34 : 56; // the headline sits over the top of the map (taller on a phone, where it wraps)
  const k = Math.min(1.6, (s.W - 32) / (c - a + 1), (s.H - top - bottom) / (d - b + 1)), mid = top + (s.H - top - bottom) / 2;
  const cy = (mid - s.H / 2) / k - (b + d) / 2;
  s.cam.k += (k - s.cam.k) * ease; s.cam.x += (-(a + c) / 2 - s.cam.x) * ease; s.cam.y += (cy - s.cam.y) * ease;
}

const curve = (s: State, l: E) => { const ax = sx(s, l.a), ay = sy(s, l.a), bx = sx(s, l.b), by = sy(s, l.b); return [ax, ay, (ax + bx) / 2 - (by - ay) * .12, (ay + by) / 2 + (bx - ax) * .12, bx, by] as const; };
const qp = (p: readonly number[], t: number) => { const u = 1 - t; return [u * u * p[0]! + 2 * u * t * p[2]! + t * t * p[4]!, u * u * p[1]! + 2 * u * t * p[3]! + t * t * p[5]!] as const; };
const quiet = (l?: Look) => !l || l === 'idle' || l === 'paused' || l === 'silent';
type Line = { t: string; size: number; w: number; color: string };

function draw(s: State, x: CanvasRenderingContext2D, ts: number) {
  const t = ts / 1000, focus = s.key ?? s.over ?? s.chosen, sel = focus ? s.byId.get(focus) ?? null : null;
  const near = new Set<N>();
  if (sel) { near.add(sel); for (const l of s.edges) { if (l.a === sel) near.add(l.b); if (l.b === sel) near.add(l.a); } }
  x.setTransform(s.dpr, 0, 0, s.dpr, 0, 0);
  x.clearRect(0, 0, s.W, s.H);

  /* lines, with light dots flowing along the lines of agents at work */
  for (const l of s.edges) {
    const on = !!sel && (l.a === sel || l.b === sel), dim = !!sel && !on, p = curve(s, l);
    x.strokeStyle = on ? LK.on : `rgba(${LK.line},${dim ? .05 : l.used ? LK.lineUsed : LK.lineA})`;
    x.lineWidth = on ? 1.6 : 1;
    x.beginPath(); x.moveTo(p[0], p[1]); x.quadraticCurveTo(p[2], p[3], p[4], p[5]); x.stroke();
    if (l.agent?.look === 'working' && !s.reduced) {
      const [px, py] = qp(p, (t * .3 + (l.len % 7) / 7 + Math.abs(l.b.seed[0] % 5) / 5) % 1);
      x.globalAlpha = dim ? .12 : .8; x.fillStyle = LK.flow; x.beginPath(); x.arc(px, py, 1.5, 0, 7); x.fill(); x.globalAlpha = 1;
    }
  }
  /* comets: one per recorded step */
  s.comets = s.comets.filter((cm) => {
    const k = (ts - cm.t0) / 1100;
    if (k > 1) return false;
    if (k < 0) return true;
    const l = s.edges.find((e) => (e.a.id === cm.a && e.b.id === cm.b) || (e.a.id === cm.b && e.b.id === cm.a));
    if (!l) return false;
    const rev = l.a.id !== cm.a, p = curve(s, l), tt = rev ? 1 - k : k;
    x.fillStyle = cm.color;
    for (let i = 0; i < 7; i++) {
      const [px, py] = qp(p, Math.min(1, Math.max(0, tt - (rev ? -1 : 1) * i * .022)));
      x.globalAlpha = (1 - i / 7) * (1 - k * .4); x.beginPath(); x.arc(px, py, 2.8 - i * .3, 0, 7); x.fill();
    }
    x.globalAlpha = 1;
    return true;
  });

  /* dots */
  for (const n of s.nodes) {
    const dim = !!sel && !near.has(n), r = sr(s, n), X = sx(s, n), Y = sy(s, n), base = dim ? .16 : 1;
    x.globalAlpha = base;
    if (isA(n)) {
      const look = n.look ?? 'idle', sc = LK.st[look], picked = n.id === s.chosen || n.id === s.key;
      if (picked || look === 'working') { x.shadowColor = picked ? LK.glow : sc; x.shadowBlur = picked ? 28 : 10; }
      x.fillStyle = LK.agentBg; x.beginPath(); x.arc(X, Y, r, 0, 7); x.fill(); x.shadowBlur = 0;
      x.strokeStyle = look === 'silent' ? '#5f667a' : LK.agentLine; x.lineWidth = n.kind === 'agent' ? 1.6 : 1.2; x.stroke();
      if (n.icon) {
        x.save(); x.translate(X, Y); const k = (r * 1.05) / 24; x.scale(k, k); x.translate(-12, -12);
        x.strokeStyle = look === 'silent' ? '#8f8875' : LK.icon; x.lineWidth = 1.7; x.lineCap = 'round'; x.lineJoin = 'round'; x.stroke(icon(n.icon)); x.restore();
      }
      x.lineWidth = 2.2; x.strokeStyle = sc; x.lineCap = 'round';
      if (look === 'working') { const a0 = s.reduced ? -1.6 : t * 2.2; x.beginPath(); x.arc(X, Y, r + 5, a0, a0 + Math.PI * 1.25); x.stroke(); }
      else if (look === 'paused') { x.setLineDash([2, 5]); x.beginPath(); x.arc(X, Y, r + 5, 0, 7); x.stroke(); x.setLineDash([]); }
      else if (look === 'waiting' || look === 'stuck') { x.globalAlpha = base * (s.reduced ? 1 : .6 + .4 * Math.sin(t * 3)); x.beginPath(); x.arc(X, Y, r + 5, 0, 7); x.stroke(); }
      x.lineCap = 'butt';
    } else if (n.kind === 'client') {
      x.strokeStyle = LK.client; x.lineWidth = 1.5; x.beginPath(); x.arc(X, Y, r, 0, 7); x.stroke();
      x.fillStyle = LK.client; x.beginPath(); x.arc(X, Y, r * .45, 0, 7); x.fill();
      if (n.look === 'stuck' || n.look === 'working') { x.strokeStyle = LK.st[n.look]; x.lineWidth = 2; x.beginPath(); x.arc(X, Y, r + 4, 0, 7); x.stroke(); }
    } else if (n.id === 'approvals') {
      x.fillStyle = LK.wait;
      if (n.count) {
        x.shadowColor = 'rgba(233,166,64,.5)'; x.shadowBlur = 16; x.beginPath(); x.arc(X, Y, r, 0, 7); x.fill(); x.shadowBlur = 0;
        x.fillStyle = LK.waitInk; x.font = `800 ${Math.round(r * (n.count > 9 ? .95 : 1.15))}px ${FONT}`; x.textAlign = 'center'; x.textBaseline = 'middle';
        x.fillText(n.count > 99 ? '99+' : String(n.count), X, Y + .5); x.textBaseline = 'alphabetic';
      } else { x.globalAlpha = base * .7; x.beginPath(); x.arc(X, Y, r * .8, 0, 7); x.fill(); }
    } else { x.fillStyle = LK.thing; x.beginPath(); x.arc(X, Y, r * .7, 0, 7); x.fill(); }
    if (n.id === s.key) { x.globalAlpha = 1; x.strokeStyle = LK.focus; x.lineWidth = 2; x.setLineDash([4, 3]); x.beginPath(); x.arc(X, Y, r + (isA(n) ? 11 : 7), 0, 7); x.stroke(); x.setLineDash([]); }
    x.globalAlpha = 1;
  }

  /* names, most important first; one that would cover another tries above its dot, then gives way */
  const small = s.W < 620, taken: Rect[] = s.nodes.map((n) => { const r = sr(s, n), X = sx(s, n), Y = sy(s, n); return [X - r, Y - r, X + r, Y + r]; });
  const rank = (n: N) => (n === sel ? 0 : sel && near.has(n) ? 1 : n.kind === 'agent' ? 2 : n.id === 'approvals' ? 3 : n.kind === 'cagent' ? 4 : n.kind === 'client' ? 5 : 6);
  for (const n of [...s.nodes].sort((p, q) => rank(p) - rank(q))) {
    const la = sel && !near.has(n) ? .25 : 1, lines: Line[] = [], st = (size: number): Line => ({ t: n.status ?? '', size, w: 600, color: quiet(n.look) ? LK.thingLabel : LK.st[n.look ?? 'idle'] });
    if (n.kind === 'agent') { lines.push({ t: n.label, size: small ? 13 : 14, w: 800, color: LK.label }); if (!small || n === sel || !quiet(n.look)) lines.push(st(11.5)); } // phones: quiet news like "3 done today" waits for a tap
    else if (n.kind === 'cagent') { lines.push({ t: n.label, size: 12, w: 800, color: LK.label }); if (!small || n === sel || !quiet(n.look)) lines.push(st(11)); }
    else if (n.kind === 'client') { lines.push({ t: n.label, size: 12, w: 700, color: LK.clientLabel }); if (n.status) lines.push(st(11)); }
    else lines.push({ t: n.label, size: n.id === 'approvals' ? 12 : 11.5, w: n.id === 'approvals' ? 700 : 600, color: n.id === 'approvals' ? LK.wait : LK.thingLabel });
    const r = sr(s, n), X = sx(s, n), Y = sy(s, n), gap = isA(n) ? 9 : 5;
    const wide = Math.max(...lines.map((l) => measure(s, x, l))) + 6, tall = lines.reduce((h, l) => h + l.size + 3, 0);
    const free = (b: Rect) => b[0] >= 4 && b[2] <= s.W - 4 && b[1] >= 0 && b[3] <= s.H && taken.every((o, i) => s.nodes[i] === n || o[2] < b[0] || o[0] > b[2] || o[3] < b[1] || o[1] > b[3]);
    /* below, above, then to either side; the chosen dot and our own agents always keep their names */
    const tries: Rect[] = [[X - wide / 2, Y + r + gap, X + wide / 2, Y + r + gap + tall], [X - wide / 2, Y - r - gap - tall, X + wide / 2, Y - r - gap],
      [X + r + gap, Y - tall / 2, X + r + gap + wide, Y + tall / 2], [X - r - gap - wide, Y - tall / 2, X - r - gap, Y + tall / 2]];
    const b = tries.find(free) ?? (n === sel || n.kind === 'agent' ? tries[0]! : null);
    if (!b) continue;
    taken.push(b);
    const cx = (b[0] + b[2]) / 2;
    let y = b[1];
    for (const l of lines) { y += l.size; text(x, l, cx, y, la); y += 3; }
  }
}
const P2 = new Map<IconKey, Path2D>();
const icon = (k: IconKey) => { let p = P2.get(k); if (!p) { p = new Path2D(PATHS[k]); P2.set(k, p); } return p; };
function measure(s: State, x: CanvasRenderingContext2D, l: Line) {
  const id = `${l.w}|${l.size}|${l.t}`;
  let w = s.text.get(id);
  if (w === undefined) { x.font = `${l.w} ${l.size}px ${FONT}`; w = x.measureText(l.t).width; if (s.text.size > 400) s.text.clear(); s.text.set(id, w); }
  return w;
}
function text(x: CanvasRenderingContext2D, l: Line, X: number, y: number, a: number) {
  x.font = `${l.w} ${l.size}px ${FONT}`; x.textAlign = 'center'; x.lineJoin = 'round'; x.lineWidth = 4;
  x.globalAlpha = 1; x.strokeStyle = `rgba(${LK.halo},${.92 * a})`; x.strokeText(l.t, X, y);
  x.globalAlpha = a; x.fillStyle = l.color; x.fillText(l.t, X, y); x.globalAlpha = 1;
}
