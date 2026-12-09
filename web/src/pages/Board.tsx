import { memo, useCallback, useEffect, useRef, useState, useSyncExternalStore, type PointerEvent } from 'react';
import { Link } from 'react-router-dom';
import { ago, api, money, shortMoney, stageColor, useMe, type Stage } from '../api';
import { Avatar, Dialog, Empty, Icon, Loaded, color, useToast } from '../ui/kit';
import { CustomerSearch, DealDialog, DealForm, LogForm, LostDialog, NewCustomerForm, useSettled, type Deal, type Person } from './contacts/parts';
import { useDrag, type Spot } from './board/useDrag';
import css from './board/board.module.css';
import list from './contacts/contacts.module.css';

type Card = Deal & { name: string; company: string | null; phone: string | null; source: string; waiting_since: string | null };
type Total = { stage_id: string; count: number; value_cents: number; older: number };
type Data = { stages: Stage[]; deals: Card[]; totals: Total[] };
const STALE_DAYS = 5;

const narrow = matchMedia('(max-width: 760px)');
const useNarrow = () => useSyncExternalStore((f) => { narrow.addEventListener('change', f); return () => narrow.removeEventListener('change', f); }, () => narrow.matches);
const column = (d: Data, stage: string) => d.deals.filter((x) => x.stage_id === stage);

/** The board as it looks once a card has moved. Only the order inside each column matters. */
function moved(d: Data, id: string, to: Spot): Data {
  const card = d.deals.find((x) => x.id === id);
  if (!card) return d;
  const kind = d.stages.find((s) => s.id === to.stage)?.kind, changed = card.stage_id !== to.stage;
  const now: Card = { ...card, stage_id: to.stage, ...(changed ? { closed_at: kind === 'open' ? null : new Date().toISOString(), lost_reason: null } : {}) };
  const rest = d.deals.filter((x) => x.id !== id);
  const a = to.after ? rest.findIndex((x) => x.id === to.after) : -1, b = to.before ? rest.findIndex((x) => x.id === to.before) : -1;
  rest.splice(a >= 0 ? a + 1 : b >= 0 ? b : 0, 0, now);
  const shift = (stage: string, by: 1 | -1) => (list: Total[]) => {
    const t = list.find((x) => x.stage_id === stage) ?? { stage_id: stage, count: 0, value_cents: 0, older: 0 };
    return [...list.filter((x) => x !== t), { ...t, count: t.count + by, value_cents: t.value_cents + by * card.value_cents }];
  };
  return { ...d, deals: rest, totals: changed ? shift(to.stage, 1)(shift(card.stage_id, -1)(d.totals)) : d.totals };
}

/** Loads the board, moves cards at once, and puts them back if the server says no. */
function useBoard(path: string, paused: () => boolean) {
  const say = useToast();
  const [state, setState] = useState<{ data: Data | null; error: string | null }>({ data: null, error: null });
  const data = useRef<Data | null>(null), pending = useRef(0), version = useRef(0), queue = useRef(Promise.resolve()), latestMove = useRef(new Map<string, number>());
  const show = useCallback((d: Data) => { data.current = d; setState({ data: d, error: null }); }, []);
  const load = useCallback(async () => {
    const mine = ++version.current;
    try {
      const d = await api<Data>('GET', path);
      // Something was moved, or is being dragged, since we asked: this answer is out of date.
      if (mine === version.current && !pending.current && !paused()) show(d);
    } catch (e) { if (mine === version.current) setState((s) => ({ ...s, error: (e as Error).message })); }
  }, [path, paused, show]);
  useEffect(() => {
    void load();
    const again = () => { if (document.visibilityState === 'visible' && !pending.current && !paused()) void load(); };
    const timer = setInterval(again, 30_000);
    document.addEventListener('visibilitychange', again);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', again); };
  }, [load, paused]);

  const loadNow = useRef(load);
  useEffect(() => { loadNow.current = load; }, [load]);
  const move = useCallback((id: string, to: Spot, lost_reason?: string) => {
    const before = data.current, card = before?.deals.find((x) => x.id === id);
    if (!before || !card) return;
    const col = column(before, card.stage_id), i = col.indexOf(card);
    const home: Spot = { stage: card.stage_id, after: col[i - 1]?.id ?? null, before: col[i + 1]?.id ?? null };
    const n = ++version.current;
    latestMove.current.set(id, n);
    pending.current++;
    show(moved(before, id, to));
    // One at a time, so quick moves reach the server in the order they were made.
    queue.current = queue.current.then(async () => {
      try {
        await api('POST', `/deals/${id}/move`, { stage_id: to.stage, after_id: to.after, before_id: to.before, lost_reason });
      } catch (e) {
        if (latestMove.current.get(id) === n && data.current) {
          const back = moved(data.current, id, home);
          show({ ...back, deals: back.deals.map((x) => (x.id === id ? card : x)) });
        }
        say(`${card.name} was not moved. ${(e as Error).message}`, true);
      } finally {
        if (--pending.current === 0) void loadNow.current();
      }
    });
  }, [say, show]);
  return { ...state, load, move, current: () => data.current };
}

type Open = { kind: 'add'; stage?: string } | { kind: 'edit' | 'log'; card: Card } | { kind: 'lost'; card: Card; to: Spot } | null;
export default function Board() {
  const me = useMe(), say = useToast(), phone = useNarrow();
  const [owner, setOwner] = useState(''), [text, setText] = useState(''), search = useSettled(text.trim());
  const [open, setOpen] = useState<Open>(null), [menu, setMenu] = useState<{ id: string; at: DOMRect } | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const params = new URLSearchParams({ ...(owner && { owner }), ...(search && { search }) });
  const dragging = useRef<() => boolean>(() => false);
  const paused = useCallback(() => dragging.current(), []);
  const b = useBoard(`/deals?${params}`, paused);

  const filtering = !!(owner || search);
  const put = (id: string, to: Spot, tell = false) => {
    const d = b.current(), card = d?.deals.find((x) => x.id === id), stage = d?.stages.find((s) => s.id === to.stage);
    if (!d || !card || !stage) return;
    if (card.stage_id === to.stage) {
      const col = column(d, to.stage), i = col.indexOf(card);
      if ((col[i - 1]?.id ?? null) === to.after && (col[i + 1]?.id ?? null) === to.before) return; // same place
    } else if (stage.kind === 'lost') return setOpen({ kind: 'lost', card, to });
    b.move(id, to);
    if (tell || (phone && card.stage_id !== to.stage)) say(card.stage_id === to.stage ? 'Moved' : `${card.name} moved to ${stage.name}`);
  };
  const drag = useDrag((id, to) => {
    // Dropped on a stage button on the phone: that column is not on screen, so it goes to the top of it.
    put(id, (phone ? to.stage !== shown?.id : folded(to.stage)) ? { stage: to.stage, after: null, before: (b.current() && column(b.current()!, to.stage)[0]?.id) ?? null } : to);
  });
  useEffect(() => { dragging.current = drag.busy; });
  const stages = b.data?.stages ?? me.stages;
  // Finished deals stay folded until someone wants them.
  const [unfolded, setUnfolded] = useState<string[]>([]);
  const folded = (id: string) => !phone && !filtering && !unfolded.includes(id) && stages.find((s) => s.id === id)?.kind !== 'open';
  const shown = stages.find((s) => s.id === picked) ?? stages[0];
  const grab = useRef(drag.grabCard);
  useEffect(() => { grab.current = drag.grabCard; });
  const onGrab = useCallback((e: PointerEvent<HTMLElement>, id: string) => grab.current(e, id), []);
  const onMenu = useCallback((id: string, at: DOMRect) => setMenu({ id, at }), []);
  const done = () => { setOpen(null); void b.load(); };

  const cardFor = (id: string | undefined) => b.data?.deals.find((x) => x.id === id);
  const menuCard = cardFor(menu?.id), heldCard = cardFor(drag.held?.id);
  const people = me.members.filter((m) => m.id !== me.user.id);

  return (
    <>
      <div className={list.tools}>
        <input className={`input ${list.search}`} type="search" aria-label="Search deals" placeholder="Search client, company or service" value={text} maxLength={100} onChange={(e) => setText(e.target.value)} />
        <select className="input" style={{ width: 'auto' }} aria-label="Whose deals" value={owner} onChange={(e) => setOwner(e.target.value)}>
          <option value="">Everyone’s deals</option>
          <option value={me.user.id}>My deals</option>
          <option value="none">Unassigned</option>
          {people.map((m) => <option key={m.id} value={m.id}>{m.name}{!m.active && ' (left)'}</option>)}
        </select>
        {me.can('rep') && <button className={`btn primary ${css.add}`} onClick={() => setOpen({ kind: 'add', stage: phone && shown?.kind === 'open' ? shown.id : undefined })}><Icon name="plus" />Add deal</button>}
      </div>
      <Loaded data={b.data} error={b.error} retry={() => void b.load()}>{(d) => {
        if (!filtering && !d.deals.length && !d.totals.some((t) => t.older)) return <Empty title="No deals yet" action={me.can('rep') && <button className="btn primary" onClick={() => setOpen({ kind: 'add' })}>Add deal</button>}>Add one for a client, or let your website send them in.</Empty>;
        const total = (s: Stage) => d.totals.find((t) => t.stage_id === s.id) ?? { stage_id: s.id, count: 0, value_cents: 0, older: 0 };
        return (
          <>
            {b.error && <p className="error" role="alert">The board may be out of date. {b.error}</p>}
            {filtering && !d.deals.length && <p role="status">No deals match. <button className="btn small" onClick={() => { setText(''); setOwner(''); }}>Show all deals</button></p>}
            {phone && (
              <div className={css.switch} role="group" aria-label="Stage">
                {stages.map((s) => <button key={s.id} data-stage={s.id} style={color(stageColor(s))} aria-pressed={s.id === shown?.id} data-over={drag.spot?.stage === s.id && s.id !== shown?.id} onClick={() => setPicked(s.id)}><span className="dot" />{s.name}<span className="num">{total(s).count}</span></button>)}
              </div>
            )}
            <div className={css.board} ref={drag.board} style={phone ? undefined : { gridTemplateColumns: stages.map((s) => (folded(s.id) ? '76px' : 'minmax(214px, 1fr)')).join(' ') }}>
              {(phone ? stages.filter((s) => s.id === shown?.id) : stages).map((s) => folded(s.id) ? (
                <button key={s.id} className={css.folded} style={color(stageColor(s))} data-stage={s.id} data-over={drag.spot?.stage === s.id} aria-label={`Show ${s.name}, ${total(s).count} in 30 days`} onClick={() => setUnfolded((u) => [...u, s.id])}>
                  <b className="num">{total(s).count}</b><span>{s.name}</span>
                </button>
              ) : (
                <Column key={s.id} stage={s} cards={column(d, s.id)} total={total(s)} filtering={filtering} held={drag.held?.id ?? null} spot={drag.spot?.stage === s.id ? drag.spot : null} onGrab={onGrab} onMenu={onMenu} onFold={phone || filtering || s.kind === 'open' ? undefined : () => setUnfolded((u) => u.filter((x) => x !== s.id))} />
              ))}
            </div>
          </>
        );
      }}</Loaded>
      {heldCard && <div className={css.ghost} ref={drag.ghost} style={{ width: drag.held!.width }} aria-hidden="true"><CardView card={heldCard} kind="open" /></div>}

      {menu && menuCard && <Menu key={menu.id} at={menu.at} card={menuCard} stages={stages} column={column(b.data!, menuCard.stage_id)} onClose={() => setMenu(null)}
        onMove={(to) => { put(menuCard.id, to, true); requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-deal="${menuCard.id}"] button`)?.focus()); }}
        onOpen={(kind) => setOpen({ kind, card: menuCard })}
        onTake={() => void api('PATCH', `/deals/${menuCard.id}`, { assigned_to: me.user.id }).then(() => say(`${menuCard.name} is yours now`), (e) => say(e.message, true)).then(() => b.load())} />}
      {open?.kind === 'add' && <Dialog title="Add a deal" onClose={() => setOpen(null)}><AddDeal stage={open.stage} onAdded={done} /></Dialog>}
      {open?.kind === 'edit' && <DealDialog deal={open.card} onClose={() => setOpen(null)} onSaved={done} />}
      {open?.kind === 'log' && <Dialog title={open.card.name} onClose={() => setOpen(null)}><LogForm contactId={open.card.contact_id} onDone={done} /></Dialog>}
      {open?.kind === 'lost' && <LostDialog title={`${open.card.name}, ${open.card.title}`} onClose={() => setOpen(null)} onLost={(reason) => { b.move(open.card.id, open.to, reason); setOpen(null); }} />}
    </>
  );
}

type ColumnProps = { stage: Stage; cards: Card[]; total: Total; filtering: boolean; held: string | null; spot: Spot | null; onGrab: (e: PointerEvent<HTMLElement>, id: string) => void; onMenu: (id: string, at: DOMRect) => void; onFold?: () => void };
function Column({ stage, cards, total, filtering, held, spot, onGrab, onMenu, onFold }: ColumnProps) {
  const closed = stage.kind !== 'open';
  return (
    <section className={css.col} style={color(stageColor(stage))} data-stage={stage.id} data-over={!!spot} aria-label={stage.name}>
      <div className={css.colHead}>
        <h2><span className="dot" />{stage.name}<span className="num muted">{total.count}</span></h2>
        {onFold ? <button className="btn small ghost" onClick={onFold}>Hide</button> : <span className="muted num" title={money(total.value_cents)}>{shortMoney(total.value_cents)}</span>}
      </div>
      <ul className={css.cards} data-scroll>
        {cards.map((c) => <CardView key={c.id} item card={c} kind={stage.kind} held={held === c.id} line={spot?.before === c.id ? 'before' : spot && !spot.before && spot.after === c.id ? 'after' : undefined} onGrab={onGrab} onMenu={onMenu} />)}
        {!cards.length && <li className={css.none}>{filtering ? 'No matches here' : closed ? 'None in the last 30 days' : 'No deals here'}</li>}
      </ul>
      {total.count > cards.length && <p className={css.foot}>Showing {cards.length} of {total.count}. Search to find the rest.</p>}
      {closed && total.older > 0 && <p className={css.foot}>{total.older} older {total.older === 1 ? 'deal' : 'deals'} not shown</p>}
    </section>
  );
}

type CardProps = { card: Card; kind: Stage['kind']; item?: boolean; held?: boolean; line?: 'before' | 'after'; onGrab?: ColumnProps['onGrab']; onMenu?: ColumnProps['onMenu'] };
const CardView = memo(function CardView({ card: c, kind, item, held, line, onGrab, onMenu }: CardProps) {
  const me = useMe(), can = me.canEdit(c.assigned_to), Tag = item ? 'li' : 'div';
  const days = Math.max(0, Math.floor((Date.now() - +new Date(c.last_touch_at)) / 86400_000));
  // One line at most, and only when it says something the column does not.
  const note: [string, string] | null = kind === 'won' ? [`Won ${ago(c.closed_at!)}`, 'var(--muted)'] : kind === 'lost' ? [c.lost_reason ?? `Lost ${ago(c.closed_at!)}`, 'var(--muted)']
    : c.waiting_since ? ['Waiting for a reply', '#ff9aa9'] : days >= STALE_DAYS ? [`No contact for ${days} days`, '#f2a33c'] : null;
  return (
    <Tag className={css.card} data-deal={item ? c.id : undefined} data-can={can} data-held={held} data-line={line}
      onPointerDown={can && onGrab ? (e: PointerEvent<HTMLElement>) => onGrab(e, c.id) : undefined} onDragStart={(e) => e.preventDefault()}>
      <div className={css.name}>
        <Link to={`/contacts/${c.contact_id}`} draggable={false}>{c.name}</Link>
        {can && <button className={css.more} aria-label={`Move or change ${c.name}`} aria-haspopup="true" onClick={(e) => onMenu?.(c.id, e.currentTarget.getBoundingClientRect())}>
          <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.8" /><circle cx="12" cy="12" r="1.8" /><circle cx="19" cy="12" r="1.8" /></svg>
        </button>}
      </div>
      {c.company && <span className={css.company}>{c.company}</span>}
      <div className={css.deal}><span className={css.car}>{c.title}{c.value_cents > 0 && <b className="num">{money(c.value_cents)}</b>}</span>{c.assigned_to ? <Avatar id={c.assigned_to} name={me.nameOf(c.assigned_to)} /> : <span className={css.nobody} role="img" aria-label="Unassigned" title="Unassigned">?</span>}</div>
      {note && <span className={css.note} style={color(note[1])}>{note[0]}</span>}
    </Tag>
  );
});

type MenuProps = { at: DOMRect; card: Card; stages: Stage[]; column: Card[]; onClose: () => void; onMove: (to: Spot) => void; onOpen: (kind: 'edit' | 'log') => void; onTake: () => void };
/** Everything dragging does, for the keyboard and the thumb. A native popover closes itself on Escape or a tap elsewhere. */
function Menu({ at, card, stages, column: col, onClose, onMove, onOpen, onTake }: MenuProps) {
  const me = useMe(), ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const m = ref.current!;
    if (!m.matches(':popover-open')) m.showPopover();
    m.style.left = `${Math.max(8, Math.min(at.right - m.offsetWidth, innerWidth - m.offsetWidth - 8))}px`;
    m.style.top = `${Math.max(8, Math.min(at.bottom + 4, innerHeight - m.offsetHeight - 8))}px`;
    m.querySelector('button')?.focus({ preventScroll: true });
  }, [at]);
  const i = col.findIndex((x) => x.id === card.id), stage = card.stage_id;
  const act = (f: () => void) => () => { ref.current?.hidePopover(); f(); };
  const step = (by: number) => { const all = [...ref.current!.querySelectorAll('button')]; all[(all.indexOf(document.activeElement as HTMLButtonElement) + by + all.length) % all.length]?.focus(); };
  return (
    <div ref={ref} popover="auto" className={css.menu} role="group" aria-label={`Move or change ${card.name}`} onToggle={(e) => { if (e.newState === 'closed') onClose(); }}
      onKeyDown={(e) => { const by = { ArrowDown: 1, ArrowUp: -1 }[e.key]; if (by) { e.preventDefault(); step(by); } }}>
      <p>Move to</p>
      {stages.filter((s) => s.id !== stage).map((s) => <button key={s.id} onClick={act(() => onMove({ stage: s.id, after: null, before: null }))}><span className="dot" style={color(stageColor(s))} />{s.name}</button>)}
      {col.length > 1 && <hr />}
      {i > 0 && <button onClick={act(() => onMove({ stage, after: col[i - 2]?.id ?? null, before: col[i - 1]!.id }))}>Move up</button>}
      {i > 1 && <button onClick={act(() => onMove({ stage, after: null, before: col[0]!.id }))}>Move to the top</button>}
      {i < col.length - 1 && <button onClick={act(() => onMove({ stage, after: col[i + 1]!.id, before: col[i + 2]?.id ?? null }))}>Move down</button>}
      <hr />
      <button onClick={act(() => onOpen('log'))}>Log a call, text or visit</button>
      <button onClick={act(() => onOpen('edit'))}>Edit deal</button>
      {!card.assigned_to && <button onClick={act(onTake)}>Take this deal</button>}
    </div>
  );
}

function AddDeal({ stage, onAdded }: { stage?: string; onAdded: () => void }) {
  const [mode, setMode] = useState<'new' | 'have'>('new'), [who, setWho] = useState<Person | null>(null);
  return (
    <div className="stack">
      <div className={list.kinds} role="group" aria-label="Who is it for"><button aria-pressed={mode === 'new'} onClick={() => setMode('new')}>New client</button><button aria-pressed={mode === 'have'} onClick={() => setMode('have')}>Someone we have</button></div>
      {mode === 'new' ? <NewCustomerForm deal stageId={stage} onAdded={onAdded} />
        : who ? <><div className="row"><b>{who.name}</b><button className="btn small" onClick={() => setWho(null)}>Pick someone else</button></div><DealForm contact={who} stageId={stage} onAdded={onAdded} /></>
        : <CustomerSearch label="Client" editableOnly onPick={setWho} />}
    </div>
  );
}
