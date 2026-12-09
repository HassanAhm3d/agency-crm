import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ago, api, phoneText, useLoad, useMe } from '../api';
import { Avatar, Empty, Icon, Loaded, color, useToast } from '../ui/kit';
import { Reschedule, TaskDialog, dueFrom, type Task } from './work/TaskDialog';
import { addDays, dayOf, dueText, nextMonday } from './work/time';
import css from './work/work.module.css';

type Bucket = 'overdue' | 'today' | 'week' | 'later' | 'none' | 'done';
type Row = Task & { bucket: Bucket };
type Data = { tasks: Row[]; counts: Record<Bucket, number> };
const GROUPS: { key: Bucket; name: string; tint: string; empty: string }[] = [
  { key: 'overdue', name: 'Overdue', tint: '#e0576b', empty: 'Nothing is overdue' },
  { key: 'today', name: 'Today', tint: '#f2a33c', empty: 'Nothing left for today' },
  { key: 'week', name: 'Next 7 days', tint: '#6d97ff', empty: 'Nothing in the next 7 days' },
  { key: 'later', name: 'Later', tint: '#8b93a7', empty: 'Nothing further out' },
  { key: 'none', name: 'No date', tint: '#8b93a7', empty: 'Every task has a date' },
  { key: 'done', name: 'Done recently', tint: '#4ec26a', empty: 'Nothing finished in the last 7 days' },
];

export default function Tasks() {
  const me = useMe();
  const [params, setParams] = useSearchParams();
  const seesAll = me.user.role !== 'rep';
  const who = params.get('who') ?? (me.support ? 'all' : 'me');
  const view = GROUPS.find((g) => g.key === params.get('view'))?.key ?? null;
  const set = (k: string, v: string | null) => setParams((p) => { if (v) p.set(k, v); else p.delete(k); return p; }, { replace: true });
  const { data, error, reload } = useLoad<Data>(`/tasks?who=${encodeURIComponent(who)}`);
  // Days roll over while the page is open, and other people add tasks: look again now and then.
  useEffect(() => {
    const look = () => { if (document.visibilityState === 'visible') reload(); };
    document.addEventListener('visibilitychange', look);
    const t = setInterval(look, 5 * 60_000);
    return () => { document.removeEventListener('visibilitychange', look); clearInterval(t); };
  }, [reload]);

  const others = me.members.filter((m) => m.id !== me.user.id && (m.active || m.id === who));
  return (
    <>
      {!me.support && <QuickAdd who={who} onAdded={reload} />}
      <div className={css.bar}>
        <select className="input" aria-label="Whose tasks" value={who} onChange={(e) => set('who', e.target.value)}>
          {!me.support && <option value="me">My tasks</option>}
          {seesAll && <option value="all">Everyone's tasks</option>}
          <option value="unassigned">Unassigned</option>
          {!me.support && <option value="created">Added by me for others</option>}
          {seesAll && others.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
        </select>
        <div className={css.chips} role="group" aria-label="Show">
          <button className={css.chip} aria-pressed={view === null} onClick={() => set('view', null)}>All open</button>
          {GROUPS.map((g) => <button key={g.key} className={css.chip} aria-pressed={view === g.key} onClick={() => set('view', g.key)}><span className="dot" style={color(g.tint)} />{g.name}{data && <span className="num">{data.counts[g.key]}</span>}</button>)}
        </div>
      </div>
      <Loaded data={data} error={error} retry={reload}>{(d) => <List key={who} data={d} view={view} who={who} reload={reload} onAll={() => set('view', null)} />}</Loaded>
    </>
  );
}

/** Type a title, press Enter, type the next one. */
function QuickAdd({ who, onAdded }: { who: string; onAdded: () => void }) {
  const me = useMe(), say = useToast(), tz = me.tenant.timezone;
  const today = dayOf(new Date(), tz);
  const days: Record<string, [string, string]> = { today: ['Today', today], tomorrow: ['Tomorrow', addDays(today, 1)], monday: ['Next Monday', nextMonday(today)], none: ['No date', ''] };
  const [title, setTitle] = useState('');
  const [on, setOn] = useState('today');
  const [error, setError] = useState<string | null>(null);
  const [more, setMore] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { if (matchMedia('(hover: hover)').matches) input.current?.focus({ preventScroll: true }); }, []);
  const someone = me.can('manager') ? me.members.find((m) => m.id === who && m.active) : undefined;
  const assigned_to = who === 'unassigned' ? null : someone?.id ?? me.user.id;
  const add = async (e: FormEvent) => {
    e.preventDefault();
    const text = title.trim();
    input.current?.focus();
    if (!text) return;
    setTitle(''); setError(null); // ready for the next one straight away
    try {
      await api('POST', '/tasks', { title: text, due_at: dueFrom(days[on]![1], '', tz), assigned_to });
      say(`Added: ${text.length > 40 ? `${text.slice(0, 40)}…` : text} (${days[on]![0].toLowerCase()})`);
      onAdded();
    } catch (x) {
      setTitle((now) => now || text);
      setError(`"${text}" was not added. ${(x as Error).message}`);
    }
  };
  return (
    <>
      <form className={`card ${css.quick}`} onSubmit={add}>
        <input ref={input} className="input" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} enterKeyHint="done" autoComplete="off"
          aria-label={someone ? `New task for ${someone.name}` : 'New task'} placeholder={someone ? `New task for ${someone.name}` : who === 'unassigned' ? 'New task for anyone to take' : 'New task, then Enter'} />
        <select className="input" aria-label="When" value={on} onChange={(e) => setOn(e.target.value)}>{Object.entries(days).map(([k, [name]]) => <option key={k} value={k}>{name}</option>)}</select>
        <button className="btn primary"><Icon name="plus" />Add task</button>
        <button type="button" className="btn" onClick={() => setMore(true)}>More details</button>
        {error && <p className="error" role="alert">{error}</p>}
      </form>
      {more && <TaskDialog draft={{ title, day: days[on]![1], assigned_to }} onClose={() => setMore(false)} onSaved={(m) => { setMore(false); setTitle(''); setError(null); say(m); onAdded(); }} />}
    </>
  );
}

function List({ data, view, who, reload, onAll }: { data: Data; view: Bucket | null; who: string; reload: () => void; onAll: () => void }) {
  const me = useMe(), say = useToast(), tz = me.tenant.timezone;
  const today = dayOf(new Date(), tz);
  const [open, setOpen] = useState<{ task: Row; as: 'edit' | 'move' } | null>(null);
  // A task ticked off here stays where it was, crossed out, with Undo next to it.
  const [stay, setStay] = useState<Record<string, Bucket>>({});
  const [flip, setFlip] = useState<Record<string, boolean>>({});
  const flying = useRef(new Set<string>());
  useEffect(() => setFlip((f) => Object.fromEntries(Object.entries(f).filter(([id]) => flying.current.has(id)))), [data]);

  const mark = async (t: Row, done: boolean) => {
    if (flying.current.has(t.id)) return;
    flying.current.add(t.id);
    setStay((s) => ({ ...s, [t.id]: s[t.id] ?? t.bucket }));
    setFlip((f) => ({ ...f, [t.id]: done }));
    try { await api('PATCH', `/tasks/${t.id}`, { done }); } catch (e) {
      setFlip(({ [t.id]: _, ...rest }) => rest);
      say(`${done ? 'Not marked done' : 'Still marked done'}. ${(e as Error).message}`, true);
    } finally { flying.current.delete(t.id); reload(); }
  };
  const take = async (t: Row) => {
    try { await api('PATCH', `/tasks/${t.id}`, { assigned_to: me.user.id }); say('It is yours now'); } catch (e) { say((e as Error).message, true); }
    reload();
  };
  const saved = (m: string) => { if (open) setStay(({ [open.task.id]: _, ...rest }) => rest); setOpen(null); say(m); reload(); };

  const shown = GROUPS.filter((g) => (view ? g.key === view : g.key !== 'done'));
  const groups = shown.map((g) => ({ ...g, rows: data.tasks.filter((t) => (stay[t.id] ?? t.bucket) === g.key) }));
  // Rows held in place come back sorted among the finished ones; put them back by date.
  for (const g of groups) if (g.key !== 'done') g.rows.sort((a, b) => (a.due_at ?? '').localeCompare(b.due_at ?? '') || a.id.localeCompare(b.id));
  const nothing = groups.every((g) => g.rows.length === 0);

  return (
    <>
      {nothing && (view
        ? <Empty title={GROUPS.find((g) => g.key === view)!.empty} action={<button className="btn" onClick={onAll}>Show all open tasks</button>} />
        : <Empty title={who === 'unassigned' ? 'No unassigned tasks' : 'No open tasks'}>{me.support ? undefined : 'Type one above and press Enter.'}</Empty>)}
      {groups.filter((g) => g.rows.length > 0).map((g) => (
        <section key={g.key} className="card" aria-labelledby={`g-${g.key}`}>
          <header className={css.groupHead}><span className="dot" style={color(g.tint)} /><h2 id={`g-${g.key}`}>{g.name}</h2><span className="muted num">{data.counts[g.key]}</span></header>
          <ul className={css.list}>
            {g.rows.map((t) => {
              const done = flip[t.id] ?? !!t.done_at;
              const mine = me.canEdit(t.assigned_to) || (!me.support && t.created_by === me.user.id);
              return (
                <li key={t.id} className={css.task} data-done={done || undefined}>
                  <button className={css.tick} role="checkbox" aria-checked={done} aria-label={`Done: ${t.title}`} disabled={!mine} onClick={() => void mark(t, !done)}><i>{done && <Icon name="check" />}</i></button>
                  <div className={css.body}>
                    {mine ? <button className={css.name} onClick={() => setOpen({ task: t, as: 'edit' })}><span className="sr">Edit: </span>{t.title}</button> : <span className={css.name}>{t.title}</span>}
                    {t.notes && <p className={css.notes}>{t.notes}</p>}
                    {t.contact_id && (
                      <p className={css.links}>
                        <Link to={`/contacts/${t.contact_id}`}>{t.contact_name}</Link>
                        {t.contact_phone && <a href={`tel:${t.contact_phone}`}>{phoneText(t.contact_phone)}</a>}
                        {t.deal_title && <span className="muted">{t.deal_title}</span>}
                      </p>
                    )}
                  </div>
                  <div className={css.side}>
                    {done ? (
                      <><span className="muted">Done{t.done_at && ` ${ago(t.done_at)}`}{t.done_by && t.done_by !== me.user.id && ` by ${me.nameOf(t.done_by)}`}</span>{mine && <button className="btn small" onClick={() => void mark(t, false)}>Undo</button>}</>
                    ) : mine ? (
                      <button className={`btn small ${css.due}`} data-late={t.bucket === 'overdue' || undefined} onClick={() => setOpen({ task: t, as: 'move' })}><Icon name="clock" />{t.due_at ? dueText(t.due_at, tz, today) : 'Set a date'}<span className="sr">, move to another day</span></button>
                    ) : t.due_at && <span className="muted">{dueText(t.due_at, tz, today)}</span>}
                    {!done && t.assigned_to === null && !me.support && <button className="btn small" onClick={() => void take(t)}>Take it</button>}
                    {who !== 'me' && t.assigned_to && <Avatar id={t.assigned_to} name={me.nameOf(t.assigned_to)} />}
                  </div>
                </li>
              );
            })}
          </ul>
          {data.counts[g.key] > 200 && <p className="muted">Showing the first 200.</p>}
        </section>
      ))}
      {open?.as === 'edit' && <TaskDialog task={open.task} onClose={() => setOpen(null)} onSaved={saved} />}
      {open?.as === 'move' && <Reschedule task={open.task} today={today} onClose={() => setOpen(null)} onSaved={saved} />}
    </>
  );
}
