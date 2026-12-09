import { Fragment, useRef, useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { SERVICES, inOrder } from '../../../server/services';
import { SOURCE_LABEL, ago, api, money, phoneText, stageColor, useLoad, useMe, when } from '../api';
import { Dialog, Field, Form, Icon, Loaded, color, useToast, type IconName } from '../ui/kit';
import CustomerAgents from '../agents/CustomerAgents';
import Pictures from '../clients/Pictures';
import Previews from '../clients/Previews';
import Records from '../clients/Records';
import { OutLink, linkLabel, splitLinks } from '../clients/links';
import own from '../clients/clients.module.css';
import WorkPanel from '../work/WorkPanel';
import { CHANNELS, CityField, CustomerSearch, DealDialog, DealForm, LogForm, LostDialog, MergeDialog, OwnerField, Permission, type Business, type Contact, type Deal, type Person, type Touch } from './contacts/parts';
import { TaskDialog, type Task } from './work/TaskDialog';
import { ANY_TIME, dayOf, dueText, instant } from './work/time';
import css from './contacts/contacts.module.css';

type Activity = { id: string; kind: string; body: string; user_id: string | null; created_at: string };
type Inquiry = { id: string; source: string; page: string | null; interest: string | null; message: string | null; received_at: string; responded_at: string | null };
type Consent = { channel: 'email' | 'sms' | 'phone'; status: 'blocked' | 'express' | 'implied' | 'expired' | 'withdrawn' | 'none'; kind: string | null; since: string | null; expires_at: string | null; wording: string | null; user_id: string | null };
type Full = { contact: Contact & Business; deals: (Deal & { stage: string; stage_kind: string; stage_position: number })[]; tasks: Task[]; activities: Activity[]; submissions: Inquiry[]; consent: Consent[]; totals: Record<'deals' | 'tasks' | 'activities' | 'waiting', number>; waiting_since: string | null };

export default function ContactPage() {
  const { id } = useParams();
  const { data, error, reload } = useLoad<Full>(`/contacts/${id}`);
  if (error && !data) return (
    <div className="empty"><h2>{error === 'Not found.' ? 'This client is not here' : 'That didn’t load'}</h2><p>{error === 'Not found.' ? 'They may have been merged into another record or erased.' : error}</p>
      <div className="row"><Link className="btn" to="/contacts">All clients</Link><button className="btn" onClick={reload}>Try again</button></div></div>
  );
  return <Loaded data={data} error={error} retry={reload}>{(d) => <Client key={d.contact.id} d={d} reload={reload} />}</Loaded>;
}

type Open = 'edit' | 'deal' | 'task' | 'permission' | 'merge' | 'erase' | 'archive' | null;
function Client({ d, reload }: { d: Full; reload: () => void }) {
  const me = useMe(), say = useToast(), go = useNavigate(), log = useRef<HTMLElement>(null);
  const c = d.contact, edit = me.canEdit(c.assigned_to) && !c.archived_at;
  const [open, setOpen] = useState<Open>(null), [touch, setTouch] = useState<Touch | 'note'>('call');
  const close = () => setOpen(null), saved = () => { close(); reload(); };
  const run = async (job: () => Promise<unknown>, done: string) => { try { await job(); say(done); return true; } catch (e) { say((e as Error).message, true); return false; } finally { reload(); } };
  const waiting = d.submissions.filter((s) => !s.responded_at);
  const logNow = (k: Touch) => { setTouch(k); log.current?.scrollIntoView({ block: 'center' }); log.current?.querySelector('textarea')?.focus({ preventScroll: true }); };

  return (
    <>
      <div className={css.top}>
        <div><h2>{c.name}</h2>{c.company && <p className={css.company}>{c.company}</p>}<span className="muted">{[SOURCE_LABEL[c.source], c.city, `added ${ago(c.created_at)}`].filter(Boolean).join(' · ')}</span></div>
        <div className={css.reach}>
          {c.phone && <Reach href={`tel:${c.phone}`} icon="phone" off={c.dnc_phone} no="No calls">{phoneText(c.phone)}</Reach>}
          {c.phone && <Reach href={`sms:${c.phone}`} off={c.dnc_sms} no="No texts">Text</Reach>}
          {c.email && <Reach href={`mailto:${encodeURIComponent(c.email).replace('%40', '@')}`} icon="mail" off={c.dnc_email} no="No email">Email</Reach>}
        </div>
      </div>
      {c.archived_at && (
        <div className={css.archived}><span><b>Archived</b> {ago(c.archived_at)}. Hidden from the board and lists.</span>
          {me.canEdit(c.assigned_to) && <button className="btn" onClick={() => void run(() => api('POST', `/contacts/${c.id}/restore`, {}), 'Restored, with their open deals')}>Restore client</button>}</div>
      )}
      {!me.support && !me.canEdit(c.assigned_to) && <p className="muted">{me.nameOf(c.assigned_to)} looks after this client, so you can look but not change anything.</p>}

      {waiting.length > 0 && (
        <section className={css.waiting} aria-label="Waiting for a reply">
          <header><h2>Waiting for a reply</h2><span className="pill" style={color('#f2a33c')}>Asked {ago(d.waiting_since ?? waiting.at(-1)!.received_at)}</span></header>
          {waiting.slice(0, 5).map((s) => (
            <div key={s.id} className="stack" style={{ gap: 4 }}>
              <blockquote>{s.message ? `“${s.message}”` : `Interested in ${s.interest ?? 'our services'}`}</blockquote>
              <span className="muted">{[s.message && s.interest, SOURCE_LABEL[s.source] ?? s.source, s.page, when(s.received_at, me.tenant.timezone)].filter(Boolean).join(' · ')}</span>
            </div>
          ))}
          {d.totals.waiting > 5 && <p className="muted">And {(d.totals.waiting - 5).toLocaleString('en-CA')} older. One reply answers them all.</p>}
          {edit && <div className="row"><span>Answered already?</span>{(['call', 'text', 'email', 'visit'] as const).map((k) => <button key={k} className="btn small" onClick={() => logNow(k)}>Log {k}</button>)}</div>}
        </section>
      )}
      <div className={css.person}>
        <div className={css.left}>
          <div className={`${css.workCard} ${css.first}`}><WorkPanel contactId={c.id} assignedTo={c.assigned_to} changed={reload} /></div>
          <div className={css.helpers}><CustomerAgents contactId={c.id} assignedTo={c.assigned_to} changed={reload} /></div>
          {edit && <section ref={log} className={css.card} aria-label="Log what happened"><LogForm contactId={c.id} start={touch} onDone={reload} /></section>}
          <section className={`${css.card} ${css.history}`}>
            <header><h2>History</h2></header>
            <Timeline list={d.activities} />
            <Cut shown={d.activities.length} total={d.totals.activities} what="entries, newest first" />
          </section>
        </div>

        <div className={css.right}>
          <Pictures contactId={c.id} website={c.website} may={edit} />
          <Previews contactId={c.id} may={edit} />
          <section className={`${css.card} ${css.first}`}>
            <header><h2>Details</h2>{edit && <button className="btn small" onClick={() => setOpen('edit')}>Edit</button>}</header>
            <Facts c={c} />
            <div className="row">
              {c.city && !c.archived_at && <Link className="btn" to={`/?person=${c.id}`}><Icon name="globe" />Show on map</Link>}
              {edit && !c.assigned_to && <button className="btn" onClick={() => void run(() => api('PATCH', `/contacts/${c.id}`, { assigned_to: me.user.id }), 'They’re yours now')}>Take this client</button>}
            </div>
          </section>
          <div className={css.first}><Records contactId={c.id} may={edit} changed={reload} /></div>
          <section className={css.card}>
            <header><h2>Deals</h2>{edit && <button className="btn small" onClick={() => setOpen('deal')}><Icon name="plus" />Add deal</button>}</header>
            <Deals list={d.deals} archived={!!c.archived_at} reload={reload} />
            <Cut shown={d.deals.length} total={d.totals.deals} what="deals, open ones first" />
          </section>
          <section className={css.card}>
            <header><h2>Tasks</h2>{edit && <button className="btn small" onClick={() => setOpen('task')}><Icon name="plus" />Add task</button>}</header>
            <Tasks list={d.tasks} contact={c} deals={d.deals} reload={reload} />
            <Cut shown={d.tasks.length} total={d.totals.tasks} what="tasks, open ones first" />
          </section>
          <details className={css.folded}>
            <summary><h2>May we contact them?</h2><span>{d.consent.map((x) => <span key={x.channel} className="pill" style={color(channelLook(x, c)[1])} title={channelLook(x, c)[0]}>{CHANNELS.find(([k]) => k === x.channel)![1]}</span>)}</span></summary>
            {edit && <button className="btn small" onClick={() => setOpen('permission')}>Record a yes</button>}
            <div>{d.consent.map((x) => <Channel key={x.channel} x={x} c={c} edit={edit} save={(on) => run(() => api('PATCH', `/contacts/${c.id}`, { [`dnc_${x.channel}`]: on }), on ? 'Noted. Do not contact is on' : 'Do not contact is off')} />)}</div>
          </details>
          {(edit || me.can('manager')) && (
            <section className={`${css.card} ${css.last}`}>
              <header><h2>This record</h2></header>
              <div className="row">
                {me.can('manager') && !c.archived_at && <button className="btn" onClick={() => setOpen('merge')}>Merge with another</button>}
                {me.can('manager') && <a className="btn" href={`/api/data/contacts/${c.id}?dealership=${me.tenant.id}`} download>Download everything</a>}
                {edit && <button className="btn" onClick={() => setOpen('archive')}>Archive</button>}
                {me.can('owner') && <button className="btn danger" onClick={() => setOpen('erase')}>Erase for good</button>}
              </div>
            </section>
          )}
        </div>
      </div>

      {open === 'edit' && <Dialog title="Edit details" onClose={close}><EditForm c={c} onSaved={saved} /></Dialog>}
      {open === 'deal' && <Dialog title="Add a deal" onClose={close}><DealForm contact={c} onAdded={saved} /></Dialog>}
      {open === 'task' && <Dialog title="Add a task" onClose={close}><TaskForm c={c} deals={d.deals} onSaved={saved} /></Dialog>}
      {open === 'merge' && <Merge c={c} onClose={close} onMerged={(kept) => { close(); if (kept === c.id) reload(); else go(`/contacts/${kept}`, { replace: true }); }} />}
      {open === 'erase' && <Erase c={c} onClose={close} />}
      {open === 'archive' && (
        <Dialog title={`Archive ${c.name}?`} onClose={close}>
          <Form submit="Archive client" extra={<button type="button" className="btn" onClick={close}>Keep them</button>} onSubmit={async () => { await api('POST', `/contacts/${c.id}/archive`, {}); say('Archived'); saved(); }}>
            <p>They leave your lists, and their open deals leave the board. Nothing is deleted, and you can restore them any time.</p>
          </Form>
        </Dialog>
      )}
      {open === 'permission' && (
        <Dialog title="Record a yes" onClose={close}>
          <Form submit="Save permission" onSubmit={async (f) => {
            const channels = CHANNELS.map(([k]) => k).filter((k) => f[`ch_${k}`]);
            if (!channels.length) throw new Error('Pick what they agreed to.');
            await api('POST', `/contacts/${c.id}/consent`, { channels, wording: f.wording });
            say('Permission saved'); saved();
          }}>
            <p>Only when the client clearly agreed. It is kept as proof and cannot be edited later.</p>
            <Permission blocked={CHANNELS.map(([k]) => k).filter((k) => c[`dnc_${k}`] || !(k === 'email' ? c.email : c.phone))} />
          </Form>
        </Dialog>
      )}
    </>
  );
}

/** What we know about them. Only phone and email are worth saying when they are missing. */
function Facts({ c }: { c: Contact & Business }) {
  const me = useMe();
  const rows: [string, ReactNode][] = [
    ['Services', c.services.length > 0 && <span className={own.pills}>{inOrder(c.services).map((s) => <span key={s} className="pill" style={color('#6d97ff')}>{s}</span>)}</span>],
    ['Website', c.website && <OutLink url={c.website} />],
    ['Social', c.socials.length > 0 && <span className={own.links}>{c.socials.map((u) => <OutLink key={u} url={u}>{linkLabel(u)}</OutLink>)}</span>],
    ['Phone', <span className="num">{phoneText(c.phone) || <span className="muted">None</span>}</span>],
    ['Email', c.email ?? <span className="muted">None</span>],
    ['What they need', c.interest], ['Budget', c.budget], ['Billing', c.billing_note],
    [c.address ? 'Address' : 'City', [c.address, c.city].filter(Boolean).join(', ')],
    ['Looked after by', c.assigned_to ? me.nameOf(c.assigned_to) : <span className="muted">Unassigned</span>],
  ];
  return <dl className={css.facts}>{rows.map(([label, value]) => value && <Fragment key={label}><dt>{label}</dt><dd>{value}</dd></Fragment>)}</dl>;
}

/** The server cuts very long lists; say so. */
const Cut = ({ shown, total, what }: { shown: number; total: number; what: string }) =>
  total > shown ? <p className="muted">Showing {shown} of {total.toLocaleString('en-CA')} {what}. A manager can download everything to see the rest.</p> : null;

const Reach = ({ href, icon, off, no, children }: { href: string; icon?: IconName; off: boolean; no: string; children: ReactNode }) =>
  off ? <span className="btn" style={{ color: '#ff9aa9' }}><Icon name="x" />{no}</span> : <a className="btn" href={href}>{icon && <Icon name={icon} />}{children}</a>;

const LOOK: Record<string, [IconName, string, string]> = {
  created: ['plus', '#8b93a7', 'Added'], inquiry: ['alert', '#f2a33c', 'They asked'], note: ['tasks', '#c9d1e2', 'Note'], call: ['phone', '#4ec26a', 'Call'], text: ['mail', '#4ec26a', 'Text'],
  email: ['mail', '#4ec26a', 'Email'], visit: ['people', '#4ec26a', 'Visit'], stage: ['board', '#6d97ff', 'Deal'], task: ['check', '#a77bf3', 'Task'], work: ['check', '#a77bf3', 'Work'], link: ['globe', '#38bdf8', 'Link'], meeting: ['clock', '#38bdf8', 'Meeting'], contract: ['tasks', '#38bdf8', 'Contract'], client_agent: ['agents', '#a77bf3', 'Agent we run'], assigned: ['people', '#8b93a7', 'Owner'],
  consent: ['star', '#f2a33c', 'Permission'], merged: ['people', '#8b93a7', 'Merged'], edited: ['gear', '#8b93a7', 'Changed'], agent: ['star', '#a77bf3', 'Assistant'],
};
function Timeline({ list }: { list: Activity[] }) {
  const me = useMe();
  const [n, setN] = useState(40);
  if (!list.length) return <p className="muted">Nothing yet. Calls, notes and changes show up here.</p>;
  return (
    <>
      <ol className={css.timeline}>
        {list.slice(0, n).map((a) => {
          const [icon, tint, label] = LOOK[a.kind] ?? LOOK.note!;
          return (
            <li key={a.id}>
              <span className={css.icon} style={color(tint)}><Icon name={icon} /></span>
              <div>
                <div className={css.meta}><span><b>{label}</b>{a.user_id && <span className="muted"> · {me.nameOf(a.user_id)}</span>}</span><time className="muted" dateTime={a.created_at}>{when(a.created_at, me.tenant.timezone)}</time></div>
                <p>{a.body.replace(/\+1(\d{3})(\d{3})(\d{4})\b/g, '($1) $2-$3')}</p>
              </div>
            </li>
          );
        })}
      </ol>
      {list.length > n && <button className="btn" onClick={() => setN(n + 100)}>Show older ({list.length - n} more)</button>}
    </>
  );
}

function Deals({ list, archived, reload }: { list: Full['deals']; archived: boolean; reload: () => void }) {
  const me = useMe(), say = useToast();
  const [editing, setEditing] = useState<Deal | null>(null), [losing, setLosing] = useState<{ d: Deal; stage: string } | null>(null), [busy, setBusy] = useState(false);
  const move = async (d: Deal, stage_id: string, lost_reason?: string) => {
    setBusy(true);
    try { await api('POST', `/deals/${d.id}/move`, { stage_id, lost_reason }); say(`Moved to ${me.stages.find((s) => s.id === stage_id)?.name}`); } finally { setBusy(false); reload(); }
  };
  const pick = (d: Deal, stage: string) => { if (me.stages.find((s) => s.id === stage)?.kind === 'lost') setLosing({ d, stage }); else move(d, stage).catch((e) => say(e.message, true)); };
  const back = async (d: Deal) => { try { await api('PATCH', `/deals/${d.id}`, { archived: false }); say('Back on the board'); } catch (e) { say((e as Error).message, true); } reload(); };
  if (!list.length) return <p className="muted">No deals yet.</p>;
  return (
    <>
      <ul className={css.items}>
        {list.map((d) => {
          const edit = me.canEdit(d.assigned_to) && !archived, stage = { kind: d.stage_kind, position: d.stage_position };
          return (
            <li key={d.id} style={{ flexWrap: 'wrap' }}>
              <span className={css.grow} style={{ flexBasis: '100%' }}><b className={d.archived_at ? css.done : ''}>{d.title}</b><br />
                <span className="muted">{[d.value_cents ? money(d.value_cents) : 'No price', me.nameOf(d.assigned_to), d.lost_reason, d.closed_at && `closed ${ago(d.closed_at)}`].filter(Boolean).join(' · ')}</span></span>
              {d.archived_at ? <><span className="muted">Removed from the board</span>{edit && <button className="btn small" onClick={() => void back(d)}>Put back</button>}</>
                : edit ? <>
                  <span className="dot" style={color(stageColor(stage))} />
                  <select className="input" aria-label={`Stage of ${d.title}`} value={d.stage_id} disabled={busy} onChange={(e) => pick(d, e.target.value)}>{me.stages.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select>
                  <button className="btn small" aria-label={`Edit ${d.title}`} onClick={() => setEditing(d)}>Edit</button>
                </> : <span className="pill" style={color(stageColor(stage))}>{d.stage}</span>}
            </li>
          );
        })}
      </ul>
      {editing && <DealDialog deal={editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); reload(); }} />}
      {losing && <LostDialog title={losing.d.title} onClose={() => setLosing(null)} onLost={async (r) => { await move(losing.d, losing.stage, r); setLosing(null); }} />}
    </>
  );
}

function Tasks({ list, contact, deals, reload }: { list: Task[]; contact: Contact; deals: Deal[]; reload: () => void }) {
  const me = useMe(), say = useToast(), tz = me.tenant.timezone, today = dayOf(new Date(), tz);
  const [editing, setEditing] = useState<Task | null>(null), [busy, setBusy] = useState<string | null>(null);
  const tick = async (t: Task) => {
    setBusy(t.id);
    try { await api('PATCH', `/tasks/${t.id}`, { done: !t.done_at }); say(t.done_at ? 'Task reopened' : 'Task done'); } catch (e) { say((e as Error).message, true); }
    setBusy(null); reload();
  };
  if (!list.length) return <p className="muted">No tasks. Add one so nobody forgets to follow up.</p>;
  return (
    <>
      <ul className={css.items}>
        {list.map((t) => {
          const edit = me.canEdit(t.assigned_to), late = !t.done_at && t.due_at && +new Date(t.due_at) < Date.now();
          return (
            <li key={t.id}>
              {edit && <button className={css.tick} aria-pressed={!!t.done_at} aria-label={`Done: ${t.title}`} disabled={busy === t.id} onClick={() => void tick(t)}><Icon name="check" /></button>}
              <span className={css.grow}><span className={t.done_at ? css.done : ''}>{t.title}</span><br />
                <span className="muted">{t.done_at ? `Done ${ago(t.done_at)}` : <span style={late ? { color: '#ff9aa9', fontWeight: 600 } : undefined}>{late && 'Overdue: '}{t.due_at ? dueText(t.due_at, tz, today) : 'No date'}</span>} · {me.nameOf(t.assigned_to)}</span></span>
              {edit && !t.done_at && <button className="btn small" aria-label={`Edit task: ${t.title}`} onClick={() => setEditing({ ...t, contact_name: contact.name, contact_phone: contact.phone, deal_title: deals.find((d) => d.id === t.deal_id)?.title ?? null })}>Edit</button>}
            </li>
          );
        })}
      </ul>
      {editing && <TaskDialog task={editing} onClose={() => setEditing(null)} onSaved={(m) => { say(m); setEditing(null); reload(); }} />}
    </>
  );
}
function TaskForm({ c, deals, onSaved }: { c: Contact; deals: Deal[]; onSaved: () => void }) {
  const me = useMe(), say = useToast(), tz = me.tenant.timezone, live = deals.filter((d) => !d.closed_at && !d.archived_at);
  return (
    <Form submit="Add task" onSubmit={async (f) => {
      await api('POST', '/tasks', { title: f.title, due_at: f.day ? instant(f.day, f.time || ANY_TIME, tz) : null, assigned_to: f.assigned_to || null, contact_id: c.id, deal_id: f.deal_id || null });
      say('Task added'); onSaved();
    }}>
      <Field label="What needs doing"><input name="title" required maxLength={200} placeholder="Send the proposal" autoFocus /></Field>
      <div className={css.two}><Field label="Day"><input name="day" type="date" defaultValue={dayOf(new Date(), tz)} min="2000-01-01" max="2099-12-31" /></Field><Field label="Time (optional)"><input name="time" type="time" /></Field></div>
      {live.length > 0 && <Field label="Deal"><select name="deal_id" defaultValue={live.length === 1 ? live[0]!.id : ''}><option value="">No deal</option>{live.map((d) => <option key={d.id} value={d.id}>{d.title}</option>)}</select></Field>}
      <OwnerField label="Who does it" value={me.can('manager') && c.assigned_to ? c.assigned_to : me.user.id} />
    </Form>
  );
}

function EditForm({ c, onSaved }: { c: Contact & Business; onSaved: () => void }) {
  const say = useToast();
  return (
    <Form submit="Save details" onSubmit={async (f) => {
      const { contact } = await api('PATCH', `/contacts/${c.id}`, { name: f.name, phone: f.phone, email: f.email, interest: f.interest, city: f.city, address: f.address, assigned_to: f.assigned_to || null,
        company: f.company, website: f.website, socials: splitLinks(f.socials), budget: f.budget, billing_note: f.billing_note, services: SERVICES.filter((s) => f[`service ${s}`]) });
      const moved = contact.phone !== c.phone || contact.email !== c.email;
      const same = moved ? (await api('GET', `/contacts/match?${new URLSearchParams({ phone: contact.phone ?? '', email: contact.email ?? '', except: c.id })}`).catch(() => null))?.matches[0] : null;
      say(same ? `Saved. ${same.name} has the same phone or email, so check for a duplicate.` : 'Details saved');
      onSaved();
    }}>
      <div className={css.two}>
        <Field label="Name"><input name="name" defaultValue={c.name} required maxLength={120} /></Field>
        <Field label="Company"><input name="company" defaultValue={c.company ?? ''} maxLength={120} autoComplete="off" /></Field>
        <Field label="Phone"><input name="phone" type="tel" defaultValue={phoneText(c.phone)} maxLength={60} /></Field>
        <Field label="Email"><input name="email" type="email" defaultValue={c.email ?? ''} maxLength={200} /></Field>
        <Field label="What they need"><input name="interest" defaultValue={c.interest ?? ''} maxLength={200} /></Field>
        <CityField value={c.city} />
      </div>
      <Field label="Address"><input name="address" defaultValue={c.address ?? ''} maxLength={200} autoComplete="off" /></Field>
      {c.pin_lat !== null && <p className="muted">Changing the address does not move their pin. Use Show on map for that.</p>}
      <fieldset className={own.services}><legend>Services they have with us</legend>{SERVICES.map((s) => <label key={s} className="check"><input type="checkbox" name={`service ${s}`} defaultChecked={c.services.includes(s)} />{s}</label>)}</fieldset>
      <Field label="Website"><input name="website" inputMode="url" defaultValue={c.website ?? ''} maxLength={500} placeholder="https://" autoComplete="off" /></Field>
      <Field label="Social links, one per line"><textarea name="socials" rows={2} defaultValue={c.socials.join('\n')} placeholder="https://instagram.com/…" /></Field>
      <Field label="Budget"><input name="budget" defaultValue={c.budget ?? ''} maxLength={200} autoComplete="off" /></Field>
      <Field label="Billing note"><textarea name="billing_note" rows={2} defaultValue={c.billing_note ?? ''} maxLength={1000} /></Field>
      <OwnerField value={c.assigned_to} />
    </Form>
  );
}

const STATUS: Record<Consent['status'], [string, string]> = { express: ['Yes', '#4ec26a'], implied: ['Yes, for now', '#4ec26a'], expired: ['Ask first', '#f2a33c'], withdrawn: ['Ask first', '#f2a33c'], none: ['Ask first', '#f2a33c'], blocked: ['Do not contact', '#ff9aa9'] };
const unreachable = (x: Consent, c: Contact) => !c[`dnc_${x.channel}`] && (x.channel === 'email' ? !c.email && 'No email on file.' : !c.phone && 'No phone on file.');
const channelLook = (x: Consent, c: Contact) => (unreachable(x, c) ? ['Not possible', '#8b93a7'] as const : STATUS[x.status]);
function Channel({ x, c, edit, save }: { x: Consent; c: Contact; edit: boolean; save: (on: boolean) => Promise<boolean> }) {
  const me = useMe(), tz = me.tenant.timezone;
  const [want, setWant] = useState<boolean | null>(null), [sure, setSure] = useState(false); // `want` shows the choice until the page has caught up
  const day = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString('en-CA', { timeZone: tz, month: 'long', day: 'numeric', year: 'numeric' }) : '');
  const on = c[`dnc_${x.channel}`], label = CHANNELS.find(([k]) => k === x.channel)![1];
  const missing = unreachable(x, c);
  const why = x.kind === 'implied_purchase' ? 'they bought from us' : 'they contacted us';
  const text = {
    blocked: `They asked us to stop${x.since ? ` on ${day(x.since)}` : ''}.`,
    express: `They agreed on ${day(x.since)}. This does not run out.`,
    implied: `Until ${day(x.expires_at)}, because ${why} on ${day(x.since)}.`,
    expired: `This ran out on ${day(x.expires_at)}. It was allowed because ${why}.`,
    withdrawn: `They asked us to stop on ${day(x.since)}, and have not agreed again since.`,
    none: 'We have no permission on record.',
  }[x.status];
  if (want !== null && want === on) setWant(null);
  const busy = want !== null;
  const flip = async (next: boolean) => { setWant(next); setSure(false); if (!(await save(next))) setWant(null); };
  const [word, tint] = channelLook(x, c);
  return (
    <div className={css.consent}>
      <div><b>{label}</b><span className="pill" style={color(tint)}>{word}</span></div>
      <span className="muted">{missing || text}{!missing && x.status === 'express' && x.wording && <> Their words: <q>{x.wording}</q></>}</span>
      {edit && <label className="check"><input type="checkbox" checked={want ?? on} disabled={busy || (on && !me.can('manager'))} onChange={() => (on ? setSure(true) : void flip(true))} />Do not contact by {x.channel === 'email' ? 'email' : x.channel === 'sms' ? 'text' : 'phone'}</label>}
      {edit && on && !me.can('manager') && <span className="muted">Only a manager can turn this off.</span>}
      {sure && (
        <Dialog title="Turn off do not contact?" onClose={() => setSure(false)}>
          <p>Only do this if {c.name} asked to hear from you again, or it was set by mistake. You still need their permission before sending offers.</p>
          <div className="row"><button className="btn primary" disabled={busy} onClick={() => void flip(false)}>Turn it off</button><button className="btn" onClick={() => setSure(false)}>Leave it on</button></div>
        </Dialog>
      )}
    </div>
  );
}

function Merge({ c, onClose, onMerged }: { c: Contact; onClose: () => void; onMerged: (id: string) => void }) {
  const [other, setOther] = useState<Person | null>(null);
  if (other) return <MergeDialog pair={[c, other]} onClose={onClose} onMerged={onMerged} />;
  return <Dialog title={`Merge ${c.name} with…`} onClose={onClose}><CustomerSearch label="Find the other record" except={c.id} onPick={setOther} /></Dialog>;
}

function Erase({ c, onClose }: { c: Contact; onClose: () => void }) {
  const go = useNavigate();
  const [typed, setTyped] = useState(''), [done, setDone] = useState<string | null>(null);
  const leave = () => go('/contacts', { replace: true });
  if (done) return <Dialog title="Erased" onClose={leave}><p>{done}</p><div className="row"><button className="btn primary" onClick={leave}>Back to clients</button></div></Dialog>;
  const plain = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase();
  return (
    <Dialog title={`Erase ${c.name} for good?`} onClose={onClose}>
      <Form submit="Erase for good" extra={<button type="button" className="btn" onClick={onClose}>Keep them</button>} onSubmit={async () => {
        if (plain(typed) !== plain(c.name)) throw new Error('The name does not match yet.');
        const r = await api('POST', `/data/contacts/${c.id}/erase`, {});
        setDone(r.message ?? 'Everything about this client was erased.');
      }}>
        <p>Use this when a client asks you to delete their information. Their details, history, messages and permissions are removed and cannot be brought back. To just tidy up, archive them instead.</p>
        <Field label={`Type ${c.name} to confirm`}><input value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" autoFocus /></Field>
      </Form>
    </Dialog>
  );
}
