/*
 * Links, meetings, contracts and the agents we run for a client: one quiet card with
 * four lines. A line says how many there are and the one thing worth knowing,
 * and opens to the list.
 */
import { useId, useState, type ReactNode } from 'react';
import { ago, api, money, useLoad, useMe } from '../api';
import { fromCents, toCents } from '../pages/contacts/parts';
import { ANY_TIME, addDays, dayOf, dayText, dueText, instant, timeOf } from '../pages/work/time';
import { Dialog, Field, Form, Icon, color, useToast } from '../ui/kit';
import { OutLink, isLink, linkLabel } from './links';
import css from './clients.module.css';

type Link = { id: string; title: string; url: string };
type Meeting = { id: string; title: string; starts_at: string | null; place: string | null; who: string | null; notes: string | null };
type Contract = { id: string; title: string; value_cents: number; status: 'draft' | 'sent' | 'signed' | 'done'; signed_on: string | null; url: string | null; note: string | null };
type Agent = { id: string; name: string; kind: 'automation' | 'workflow' | 'agent'; task: string | null; stage: 'live' | 'building' | 'planned'; state: 'running' | 'idle' | 'error' | 'unknown'; last_run_at: string | null; last_error: string | null; url: string | null; notes: string | null };

const GREEN = '#4ec26a', AMBER = '#f2a33c', RED = '#ff9aa9', GREY = '#8b93a7', BLUE = '#6d97ff';
const CONTRACT = { draft: ['Draft', GREY], sent: ['Sent', AMBER], signed: ['Signed', GREEN], done: ['Finished', GREY] } as const;
const STAGE = { live: ['Live', GREEN], building: ['Being built', AMBER], planned: ['Planned', GREY] } as const;
const STATE = { running: ['Running', GREEN], idle: ['Idle', BLUE], error: ['Has a problem', RED], unknown: ['Not known', GREY] } as const;
const KIND = { automation: 'Automation', workflow: 'Workflow', agent: 'AI agent' } as const;

/** `may`: this person may change the client. `changed` refreshes the page, since the timeline gets a line. */
export default function Records({ contactId, may, changed }: { contactId: string; may: boolean; changed: () => void }) {
  return (
    <section className={css.records} aria-label="Links, meetings, contracts and agents">
      <Links {...{ contactId, may, changed }} />
      <Meetings {...{ contactId, may, changed }} />
      <Contracts {...{ contactId, may, changed }} />
      <Agents {...{ contactId, may, changed }} />
    </section>
  );
}
type Props = { contactId: string; may: boolean; changed: () => void };

/** One line that opens to its list. */
function Section<T extends { id: string }>({ title, path, add, none, sum, item, form, may, changed, contactId }: Props & {
  title: string; path: string; add: string; none: string;
  sum: (items: T[]) => ReactNode; item: (x: T) => ReactNode; form: (x: T | null) => { title: string; name?: string; fields: ReactNode; body: (f: Record<string, string>) => object };
}) {
  const id = useId(), say = useToast();
  const { data, error, reload } = useLoad<{ items: T[] }>(`/${path}/contacts/${contactId}`);
  const [open, setOpen] = useState(false), [editing, setEditing] = useState<T | 'new' | null>(null);
  const items = data?.items ?? [], now = editing === 'new' ? null : editing, f = editing && form(now);
  const done = (text: string) => { say(text); setEditing(null); setOpen(true); reload(); changed(); };
  const remove = async () => {
    if (!now || !confirm(`Delete “${f!.name}”? This cannot be undone.`)) return;
    try { await api('DELETE', `/${path}/${now.id}`); done('Deleted'); } catch (e) { say((e as Error).message, true); }
  };
  return (
    <div className={css.section}>
      <div className={css.line}>
        {items.length ? (
          <h2><button aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}><Chevron />{title}<span className="num muted">{items.length}</span><span className={css.sum}>{sum(items)}</span></button></h2>
        ) : <h2 className={css.empty}>{title}<span>{error ? <button className="btn small" onClick={reload}>Didn’t load, try again</button> : data ? none : '…'}</span></h2>}
        {may && data && <button className={css.add} aria-label={add} title={add} onClick={() => setEditing('new')}><Icon name="plus" /></button>}
      </div>
      {open && items.length > 0 && (
        <ul id={id} className={css.items}>
          {items.map((x) => <li key={x.id}><div>{item(x)}</div>{may && <button className="btn small ghost" aria-label={`Change ${form(x).name}`} onClick={() => setEditing(x)}>Change</button>}</li>)}
        </ul>
      )}
      {f && (
        <Dialog title={f.title} onClose={() => setEditing(null)}>
          <Form submit={now ? 'Save' : add} extra={now && <button type="button" className="btn danger" onClick={() => void remove()}>Delete</button>}
            onSubmit={async (v) => { await (now ? api('PATCH', `/${path}/${now.id}`, f.body(v)) : api('POST', `/${path}/contacts/${contactId}`, f.body(v))); done(now ? 'Saved' : `${add.replace('Add ', '').replace(/^./, (x) => x.toUpperCase())} added`); }}>
            {f.fields}
          </Form>
        </Dialog>
      )}
    </div>
  );
}
const Chevron = () => <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M9 6l6 6-6 6" /></svg>;
const Pill = ({ as: [label, tint] }: { as: readonly [string, string] }) => <span className="pill" style={color(tint)}>{label}</span>;
const n = (k: number, one: string, many = `${one}s`) => `${k} ${k === 1 ? one : many}`;
const Choice = ({ name, label, value, of, onChange }: { name: string; label: string; value: string; of: Record<string, readonly [string, string] | string>; onChange?: (v: string) => void }) => (
  <Field label={label}><select name={name} defaultValue={value} onChange={(e) => onChange?.(e.target.value)}>{Object.entries(of).map(([k, v]) => <option key={k} value={k}>{typeof v === 'string' ? v : v[0]}</option>)}</select></Field>
);
/** A day, with or without a time. */
const DayTime = ({ at, label, tz }: { at: string | null; label: string; tz: string }) => {
  const time = at ? timeOf(at, tz) : '';
  return <div className={css.two}><Field label={label}><input name="day" type="date" min="2000-01-01" max="2099-12-31" defaultValue={at ? dayOf(at, tz) : ''} /></Field><Field label="Time (optional)"><input name="time" type="time" defaultValue={time === ANY_TIME ? '' : time} /></Field></div>;
};
const momentOf = (f: Record<string, string>, tz: string) => {
  if (!f.day && f.time) throw new Error('Pick the day too.');
  return f.day ? instant(f.day, f.time || ANY_TIME, tz) : null;
};

/* ── links ──────────────────────────────────────────────────────────────── */
function Links(p: Props) {
  const site = (u: string) => (isLink(u) ? linkLabel(u) : '');
  return (
    <Section<Link> {...p} title="Links" path="client-links" add="Add link" none="None yet"
      sum={(l) => (l.length > 2 ? n(l.length, 'link') : l.map((x) => x.title).join(', '))}
      item={(x) => <>
        <OutLink url={x.url}>{x.title}</OutLink>
        {site(x.url) && site(x.url) !== x.title && <span className="muted">{site(x.url)}</span>}
      </>}
      form={(x) => ({
        title: x ? 'Change link' : 'Add a link', name: x?.title,
        body: (f) => { const url = f.url!.trim(); if (!isLink(url)) throw new Error('Start the link with https://'); return { title: f.title?.trim() || linkLabel(url), url }; },
        fields: <>
          <Field label="Link"><input name="url" required inputMode="url" maxLength={500} defaultValue={x?.url ?? ''} placeholder="https://" autoComplete="off" autoFocus /></Field>
          <Field label="Name (optional)"><input name="title" maxLength={80} defaultValue={x?.title ?? ''} placeholder="Design files" autoComplete="off" /></Field>
        </>,
      })} />
  );
}

/* ── meetings ───────────────────────────────────────────────────────────── */
function Meetings(p: Props) {
  const { timezone: tz } = useMe().tenant, today = dayOf(new Date(), tz);
  const short = (iso: string) => { const day = dayOf(iso, tz); return day === today || day === addDays(today, 1) ? dueText(iso, tz, today) : dayText(day, today); };
  const past = (m: Meeting) => !!m.starts_at && +new Date(m.starts_at) < Date.now();
  return (
    <Section<Meeting> {...p} title="Meetings" path="meetings" add="Add meeting" none="None yet"
      sum={(l) => { const next = l.find((m) => m.starts_at && !past(m)); return next ? `Next: ${short(next.starts_at!)}` : l.some((m) => !past(m)) ? 'No date yet' : `Last: ${short(l[0]!.starts_at!)}`; }}
      item={(m) => <>
        <b className={past(m) ? css.past : ''}>{m.title}</b>
        <span className="muted">{[m.starts_at ? dueText(m.starts_at, tz, today) : 'No date yet', m.who && `with ${m.who}`].filter(Boolean).join(' · ')}</span>
        {m.place && (isLink(m.place) ? <OutLink url={m.place}>{past(m) ? 'Open link' : 'Join'}</OutLink> : <span>{m.place}</span>)}
        {m.notes && <p>{m.notes}</p>}
      </>}
      form={(m) => ({
        title: m ? 'Change meeting' : 'Add a meeting', name: m?.title,
        body: (f) => ({ title: f.title, starts_at: momentOf(f, tz), place: f.place, who: f.who, notes: f.notes }),
        fields: <>
          <Field label="What is it about?"><input name="title" required maxLength={160} defaultValue={m?.title} autoComplete="off" autoFocus /></Field>
          <DayTime at={m?.starts_at ?? null} label="Day" tz={tz} />
          <Field label="Where"><input name="place" maxLength={500} defaultValue={m?.place ?? ''} placeholder="A place or a video link" autoComplete="off" /></Field>
          <Field label="Who is coming"><input name="who" maxLength={300} defaultValue={m?.who ?? ''} autoComplete="off" /></Field>
          <Field label="Notes"><textarea name="notes" maxLength={4000} rows={4} defaultValue={m?.notes ?? ''} /></Field>
        </>,
      })} />
  );
}

/* ── contracts ──────────────────────────────────────────────────────────── */
function Contracts(p: Props) {
  const today = dayOf(new Date(), useMe().tenant.timezone);
  return (
    <Section<Contract> {...p} title="Contracts" path="contracts" add="Add contract" none="None yet"
      sum={(l) => { const of = (s: Contract['status']) => l.filter((x) => x.status === s).length; return of('sent') ? `${n(of('sent'), 'waiting', 'waiting')} to be signed` : of('signed') ? `${of('signed')} signed` : of('draft') ? n(of('draft'), 'draft') : 'All finished'; }}
      item={(x) => <>
        <span className={css.head}><b>{x.title}</b><Pill as={CONTRACT[x.status]} /></span>
        <span className="muted">{[x.value_cents > 0 && money(x.value_cents), x.signed_on && `signed ${dayText(x.signed_on, today)}`].filter(Boolean).join(' · ')}</span>
        {x.note && <p>{x.note}</p>}
        <OutLink url={x.url}>Open contract</OutLink>
      </>}
      form={(x) => ({
        title: x ? 'Change contract' : 'Add a contract', name: x?.title,
        body: (f) => ({ title: f.title, value_cents: toCents(f.value), status: f.status, signed_on: f.signed_on || null, url: f.url, note: f.note }),
        fields: <ContractFields x={x} today={today} />,
      })} />
  );
}
function ContractFields({ x, today }: { x: Contract | null; today: string }) {
  const [status, setStatus] = useState<string>(x?.status ?? 'draft');
  return <>
    <Field label="What is it for?"><input name="title" required maxLength={160} defaultValue={x?.title} placeholder="Website agreement" autoComplete="off" autoFocus /></Field>
    <div className={css.two}>
      <Field label="Value"><input name="value" inputMode="decimal" defaultValue={x ? fromCents(x.value_cents) : ''} placeholder="4500" autoComplete="off" /></Field>
      <Choice name="status" label="Status" value={status} of={CONTRACT} onChange={setStatus} />
    </div>
    {(status === 'signed' || status === 'done') && <Field label="Signed on"><input name="signed_on" type="date" min="2000-01-01" max="2099-12-31" defaultValue={x?.signed_on ?? (status === 'signed' && x?.status !== 'signed' ? today : '')} /></Field>}
    <Field label="Link"><input name="url" inputMode="url" maxLength={500} defaultValue={x?.url ?? ''} placeholder="https://" autoComplete="off" /></Field>
    <Field label="Note"><textarea name="note" maxLength={2000} defaultValue={x?.note ?? ''} /></Field>
  </>;
}

/* ── agents ─────────────────────────────────────────────────────────────── */
function Agents(p: Props) {
  const { timezone: tz } = useMe().tenant;
  return (
    <Section<Agent> {...p} title="Agents we run" path="client-agents" add="Add agent" none="None yet"
      sum={(l) => { const live = l.filter((a) => a.stage === 'live'), bad = live.filter((a) => a.state === 'error').length; return bad ? <span style={{ color: RED }}>{bad} with a problem</span> : live.length ? `${live.length} live` : 'None live yet'; }}
      item={(a) => <>
        <span className={css.head}><b>{a.name}</b><Pill as={a.stage === 'live' && a.state !== 'unknown' ? STATE[a.state] : STAGE[a.stage]} /></span>
        {a.task && <span>{a.task}</span>}
        <span className="muted">{[KIND[a.kind], a.stage === 'live' && a.last_run_at && `last ran ${ago(a.last_run_at)}`].filter(Boolean).join(' · ')}</span>
        {a.stage === 'live' && a.state === 'error' && a.last_error && <span className="error">{a.last_error}</span>}
        {a.notes && <p>{a.notes}</p>}
        <OutLink url={a.url}>Open it</OutLink>
      </>}
      form={(a) => ({
        title: a ? 'Change agent' : 'Add an agent we run for them', name: a?.name,
        body: (f) => ({ name: f.name, kind: f.kind, task: f.task, stage: f.stage, url: f.url, notes: f.notes, ...(f.stage === 'live' && { state: f.state, last_run_at: momentOf(f, tz), ...(f.last_error !== undefined && { last_error: f.last_error }) }) }),
        fields: <AgentFields a={a} tz={tz} />,
      })} />
  );
}
function AgentFields({ a, tz }: { a: Agent | null; tz: string }) {
  const [stage, setStage] = useState<string>(a?.stage ?? 'planned'), [state, setState] = useState<string>(a?.state ?? 'unknown');
  return <>
    <Field label="Name"><input name="name" required maxLength={120} defaultValue={a?.name} placeholder="Booking assistant" autoComplete="off" autoFocus /></Field>
    <Field label="What does it do?"><input name="task" maxLength={500} defaultValue={a?.task ?? ''} autoComplete="off" /></Field>
    <div className={css.two}><Choice name="kind" label="Type" value={a?.kind ?? 'automation'} of={KIND} /><Choice name="stage" label="Stage" value={stage} of={STAGE} onChange={setStage} /></div>
    {stage === 'live' && <>
      <Choice name="state" label="How is it doing?" value={state} of={STATE} onChange={setState} />
      {state === 'error' && <Field label="What is wrong?"><input name="last_error" maxLength={1000} defaultValue={a?.last_error ?? ''} autoComplete="off" /></Field>}
      <DayTime at={a?.last_run_at ?? null} label="Last ran on" tz={tz} />
    </>}
    <Field label="Link"><input name="url" inputMode="url" maxLength={500} defaultValue={a?.url ?? ''} placeholder="https://" autoComplete="off" /></Field>
    <Field label="Notes"><textarea name="notes" maxLength={4000} defaultValue={a?.notes ?? ''} /></Field>
  </>;
}
