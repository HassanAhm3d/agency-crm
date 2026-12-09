/* Pieces shared by the board, the contact list and the contact page. */
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { SOURCE_LABEL, api, phoneText, useLoad, useMe, type ApiError } from '../../api';
import { Dialog, Field, Form, Icon, useToast } from '../../ui/kit';
import css from './contacts.module.css';

export type Contact = {
  id: string; name: string; company: string | null; email: string | null; phone: string | null; city: string | null; source: string; interest: string | null; assigned_to: string | null; address: string | null; pin_lat: number | null;
  dnc_email: boolean; dnc_sms: boolean; dnc_phone: boolean; last_activity_at: string; archived_at: string | null; created_at: string;
};
/** Only on the client's own page. */
export type Business = { website: string | null; socials: string[]; budget: string | null; billing_note: string | null; services: string[] };
export type Deal = { id: string; contact_id: string; stage_id: string; title: string; value_cents: number; assigned_to: string | null; lost_reason: string | null; last_touch_at: string; closed_at: string | null; archived_at: string | null };
export type Touch = 'call' | 'text' | 'email' | 'visit';
export type Person = Pick<Contact, 'id' | 'name' | 'email' | 'phone' | 'assigned_to'> & { company?: string | null; archived_at?: string | null };

export const CHANNELS = [['email', 'Email'], ['sms', 'Texts'], ['phone', 'Calls']] as const;

/** "$28,500" -> cents. Throws a message fit to show. */
export function toCents(text: string | undefined): number {
  const t = (text ?? '').replace(/[$,\s]/g, '');
  if (!t) return 0;
  if (!/^\d{1,9}(\.\d{0,2})?$/.test(t)) throw new Error('Write the price as a number, like 28500.');
  return Math.round(Number(t) * 100);
}
export const fromCents = (c: number) => (c ? String(c / 100) : '');

/** Who a record belongs to. Reps can take it or leave it open; managers can give it to anyone active. */
export function OwnerField({ value, name = 'assigned_to', label = 'Looked after by' }: { value: string | null; name?: string; label?: string }) {
  const me = useMe();
  const people = me.members.filter((m) => m.id === value || m.id === me.user.id || (m.active && me.can('manager')));
  return (
    <Field label={label}>
      <select name={name} defaultValue={value ?? ''}>
        <option value="">Unassigned</option>
        {people.map((m) => <option key={m.id} value={m.id}>{m.id === me.user.id ? `${m.name} (you)` : m.name}</option>)}
      </select>
    </Field>
  );
}
export function CityField({ value }: { value?: string | null }) {
  const { cities } = useMe();
  return (
    <Field label="City">
      <select name="city" defaultValue={value ?? ''}>
        <option value="">Not known</option>
        {[...cities].sort((a, b) => a[0].localeCompare(b[0])).map(([name, region]) => <option key={name} value={name}>{name}, {region}</option>)}
      </select>
    </Field>
  );
}

/** Waits for typing to stop. */
export function useSettled<T>(value: T, ms = 250): T {
  const [v, set] = useState(value);
  useEffect(() => { const t = setTimeout(() => set(value), ms); return () => clearTimeout(t); }, [value, ms]);
  return v;
}

export function CustomerSearch({ label, onPick, except, editableOnly }: { label: string; onPick: (p: Person) => void; except?: string; editableOnly?: boolean }) {
  const me = useMe();
  const [text, setText] = useState('');
  const term = useSettled(text.trim());
  const { data, error } = useLoad<{ contacts: Person[]; total: number }>(term.length > 1 ? `/contacts?search=${encodeURIComponent(term)}` : null);
  const found = (data?.contacts ?? []).filter((p) => p.id !== except).slice(0, 6);
  return (
    <div className="stack" style={{ gap: 6 }}>
      <Field label={label}><input type="search" value={text} onChange={(e) => setText(e.target.value)} placeholder="Name, company, phone or email" autoComplete="off" maxLength={100} autoFocus onKeyDown={(e) => { if (e.key === 'Enter') e.preventDefault(); }} /></Field>
      <div role="status" className={css.results}>
        {error && <span className="error">{error}</span>}
        {term.length > 1 && !data && !error && <span className="muted">Searching…</span>}
        {data && !found.length && <span className="muted">No client matches.</span>}
        {found.map((p) => {
          const ok = !editableOnly || me.canEdit(p.assigned_to);
          return <button key={p.id} type="button" className="btn ghost" disabled={!ok} onClick={() => onPick(p)}><b>{p.name}</b><span className="muted">{ok ? p.company || phoneText(p.phone) || p.email : `${me.nameOf(p.assigned_to)}’s client`}</span></button>;
        })}
      </div>
    </div>
  );
}

/* ── logging what happened ──────────────────────────────────────────────── */
export const LOG_KINDS: [Touch | 'note', string, string][] = [
  ['call', 'Call', 'What did you talk about?'], ['text', 'Text', 'What did you write?'], ['email', 'Email', 'What did you write?'],
  ['visit', 'Visit', 'What happened?'], ['note', 'Note', 'Only your team sees this.'],
];
export function LogForm({ contactId, start = 'call', onDone }: { contactId: string; start?: Touch | 'note'; onDone: () => void }) {
  const say = useToast();
  const [kind, setKind] = useState(start), [body, setBody] = useState('');
  useEffect(() => setKind(start), [start]);
  const now = LOG_KINDS.find((k) => k[0] === kind)!;
  return (
    <Form submit={kind === 'note' ? 'Save note' : `Log ${now[1].toLowerCase()}`} onSubmit={async () => {
      await api('POST', `/contacts/${contactId}/log`, { kind, body });
      setBody('');
      say(kind === 'note' ? 'Note saved' : `${now[1]} logged`);
      onDone();
    }}>
      <div className={css.kinds} role="group" aria-label="What happened">
        {LOG_KINDS.map(([k, label]) => <button key={k} type="button" aria-pressed={k === kind} onClick={() => setKind(k)}>{label}</button>)}
      </div>
      <Field label={kind === 'note' ? 'Note' : `${now[2]} (optional)`}>
        <textarea value={body} onChange={(e) => setBody(e.target.value)} maxLength={4000} required={kind === 'note'} placeholder={kind === 'note' ? now[2] : undefined} />
      </Field>
    </Form>
  );
}

/* ── deals ──────────────────────────────────────────────────────────────── */
export const LOST_REASONS = ['Price', 'Went with someone else', 'Stopped replying', 'Not the right time', 'Doing it themselves', 'Not a fit for us'];
export function LostDialog({ title, onClose, onLost }: { title: string; onClose: () => void; onLost: (reason: string) => void | Promise<void> }) {
  const [pick, setPick] = useState('');
  return (
    <Dialog title="Why was it lost?" onClose={onClose}>
      <p className="muted">{title}</p>
      <Form submit="Mark as lost" onSubmit={async (f) => {
        const reason = pick === 'other' ? f.other?.trim() : pick;
        if (!reason) throw new Error('Pick a reason, or write your own.');
        await onLost(reason);
      }}>
        <div className={css.reasons} role="group" aria-label="Reason">
          {LOST_REASONS.map((r) => <button key={r} type="button" aria-pressed={pick === r} onClick={() => setPick(r)}>{r}</button>)}
          <button type="button" aria-pressed={pick === 'other'} onClick={() => setPick('other')}>Something else</button>
        </div>
        {pick === 'other' && <Field label="Reason"><input name="other" maxLength={200} required autoFocus /></Field>}
      </Form>
    </Dialog>
  );
}

export function DealDialog({ deal, onClose, onSaved }: { deal: Pick<Deal, 'id' | 'title' | 'value_cents' | 'assigned_to'>; onClose: () => void; onSaved: () => void }) {
  const say = useToast();
  const [sure, setSure] = useState(false);
  const save = async (body: object, done: string) => { await api('PATCH', `/deals/${deal.id}`, body); say(done); onSaved(); };
  return (
    <Dialog title="Edit deal" onClose={onClose}>
      <Form submit="Save deal" onSubmit={(f) => save({ title: f.title, value_cents: toCents(f.value), assigned_to: f.assigned_to || null }, 'Deal saved')}
        extra={!sure && <button type="button" className="btn danger" onClick={() => setSure(true)}>Remove from board</button>}>
        <Field label="Service or project"><input name="title" defaultValue={deal.title} required maxLength={200} /></Field>
        <Field label="Price"><input name="value" inputMode="decimal" defaultValue={fromCents(deal.value_cents)} placeholder="4500" /></Field>
        <OwnerField value={deal.assigned_to} />
      </Form>
      {sure && (
        <Form submit="Yes, remove it" onSubmit={() => save({ archived: true }, 'Deal removed from the board')} extra={<button type="button" className="btn" onClick={() => setSure(false)}>Keep it</button>}>
          <p>For deals added by mistake. If the client said no, move it to Lost instead so your reports stay right. You can put it back from the client’s page.</p>
        </Form>
      )}
    </Dialog>
  );
}

export function StageField({ value }: { value?: string }) {
  const open = useMe().stages.filter((s) => s.kind === 'open');
  return <Field label="Stage"><select name="stage_id" defaultValue={value ?? open[0]?.id}>{open.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></Field>;
}
/** A deal for somebody we already have. */
export function DealForm({ contact, stageId, onAdded }: { contact: Person; stageId?: string; onAdded: () => void }) {
  const me = useMe(), say = useToast();
  return (
    <Form submit="Add deal" onSubmit={async (f) => {
      await api('POST', '/deals', { contact_id: contact.id, title: f.title, value_cents: toCents(f.value), stage_id: f.stage_id, assigned_to: f.assigned_to || null });
      say('Deal added');
      onAdded();
    }}>
      <Field label="Service or project"><input name="title" required maxLength={200} placeholder="New website" autoFocus /></Field>
      <div className={css.two}><Field label="Price"><input name="value" inputMode="decimal" placeholder="4500" /></Field><StageField value={stageId} /></div>
      <OwnerField value={contact.assigned_to ?? (me.can('manager') ? null : me.user.id)} />
    </Form>
  );
}

/* ── adding a client ──────────────────────────────────────────────────── */
type Match = Person & { archived_at: string | null; same_phone: boolean; same_email: boolean };
const Choice = ({ legend, value, options, onChange }: { legend: string; value: string; options: [string, string][]; onChange: (v: string) => void }) => (
  <fieldset className={css.choice}>
    <legend>{legend}</legend>
    <div className={css.kinds}>{options.map(([v, label]) => <button key={v} type="button" aria-pressed={v === value} onClick={() => onChange(v)}>{label}</button>)}</div>
  </fieldset>
);

/** `deal`: always open a deal (from the board). Otherwise it is offered. */
export function NewCustomerForm({ deal = false, stageId, onAdded }: { deal?: boolean; stageId?: string; onAdded: (r: { contact: Contact; deal_id: string | null; is_new: boolean }) => void }) {
  const me = useMe(), say = useToast();
  const [phone, setPhone] = useState(''), [email, setEmail] = useState('');
  const [contacted, setContacted] = useState(''), [replied, setReplied] = useState('');
  const [withDeal, setWithDeal] = useState(deal), [agreed, setAgreed] = useState(false);
  const [recheck, setRecheck] = useState(0);
  const ask = useSettled(`/contacts/match?phone=${encodeURIComponent(phone)}&email=${encodeURIComponent(email)}`, 300);
  const { data } = useLoad<{ matches: Match[] }>(phone || email ? `${ask}${recheck ? `&again=${recheck}` : ''}` : null);
  const matches = data?.matches ?? [], live = matches.find((m) => !m.archived_at);
  const locked = !!live && !me.canEdit(live.assigned_to);

  const add = async (f: Record<string, string>) => {
    if (!contacted) throw new Error('Say whether they contacted you first.');
    if (locked) throw new Error(`This is ${me.nameOf(live!.assigned_to)}’s client. Ask them or a manager.`);
    if (live && contacted === 'no' && !withDeal) throw new Error(`${live.name} is already here, so there is nothing to add. Open their page instead.`);
    const channels = CHANNELS.map(([k]) => k).filter((k) => f[`ch_${k}`]);
    if (agreed && !channels.length) throw new Error('Pick what they agreed to: email, texts or calls.');
    try {
      const r = await api('POST', '/contacts', {
        name: f.name, company: f.company, phone, email, city: f.city || null, interest: f.interest, message: f.message || null, source: f.source, contacted_us: contacted === 'yes',
        replied: contacted === 'yes' && replied !== 'none' && replied ? replied : null, express: agreed ? { channels, wording: f.wording } : undefined,
        open_deal: withDeal, value_cents: withDeal ? toCents(f.value) : 0, stage_id: withDeal && !live ? f.stage_id : undefined, assigned_to: f.assigned_to || null, use_existing: !!live,
      });
      say(r.is_new ? `${r.contact.name} added` : `Added to ${r.contact.name}`);
      onAdded(r);
    } catch (e) {
      if ((e as ApiError).code === 'duplicate') setRecheck((n) => n + 1);
      throw e;
    }
  };
  return (
    <Form submit={live ? `Add to ${live.name}` : 'Add client'} onSubmit={add}>
      <div className={css.two}>
        <Field label="Name"><input name="name" required maxLength={120} autoComplete="off" autoFocus /></Field>
        <Field label="Company"><input name="company" maxLength={120} autoComplete="off" /></Field>
        <Field label="Phone"><input type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} maxLength={60} autoComplete="off" /></Field>
        <Field label="Email"><input type="email" value={email} onChange={(e) => setEmail(e.target.value)} maxLength={200} autoComplete="off" /></Field>
      </div>
      {matches.length > 0 && (
        <div className={css.warn} role="status">
          {matches.map((m) => (
            <div key={m.id}>
              <span><b>{m.name}</b> already has this {m.same_phone && m.same_email ? 'phone and email' : m.same_phone ? 'phone' : 'email'}{m.archived_at ? ', archived' : `. ${m.assigned_to ? `${me.nameOf(m.assigned_to)} looks after them` : 'Nobody looks after them yet'}`}.</span>
              <Link className="btn small" to={`/contacts/${m.id}`}>{m.archived_at ? 'Open to restore' : 'Open'}</Link>
            </div>
          ))}
          {live && !locked && <p>If you carry on, this is added to {live.name}. Their name and details stay as they are.</p>}
        </div>
      )}
      <div className={css.two}>
        <Field label="What they need"><input name="interest" maxLength={200} placeholder="New website" required={deal} /></Field>
        <CityField />
        <Field label="How they found you"><select name="source" defaultValue="manual">{Object.entries(SOURCE_LABEL).filter(([k]) => k !== 'import').map(([k, v]) => <option key={k} value={k}>{k === 'manual' ? 'Not sure' : v}</option>)}</select></Field>
        <OwnerField value={me.can('manager') ? null : me.user.id} />
      </div>
      <Choice legend="Did they contact you first?" value={contacted} onChange={setContacted} options={[['yes', 'Yes, they contacted us'], ['no', 'No']]} />
      {contacted === 'yes' && <>
        <Field label="What they asked (optional)"><textarea name="message" maxLength={4000} /></Field>
        <Choice legend="Have you answered them yet?" value={replied || 'none'} onChange={setReplied} options={[['none', 'Not yet'], ['call', 'By phone'], ['text', 'By text'], ['email', 'By email'], ['visit', 'In person']]} />
      </>}
      {!deal && <label className="check"><input type="checkbox" checked={withDeal} onChange={(e) => setWithDeal(e.target.checked)} />Also put a deal on the board</label>}
      {withDeal && <div className={css.two}><Field label="Price"><input name="value" inputMode="decimal" placeholder="4500" /></Field>{!live && <StageField value={stageId} />}</div>}
      <label className="check"><input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} />They agreed to get offers and updates from us</label>
      {agreed && <Permission />}
    </Form>
  );
}
/** The proof of express consent. Nothing is filled in for the person: it must be what was really said. */
export function Permission({ blocked = [] }: { blocked?: string[] }) {
  return (
    <div className={css.permission}>
      <div className="row">{CHANNELS.filter(([k]) => !blocked.includes(k)).map(([k, label]) => <label key={k} className="check"><input type="checkbox" name={`ch_${k}`} />{label}</label>)}</div>
      <Field label="The exact words they agreed to"><textarea name="wording" required minLength={5} maxLength={1000} placeholder="Yes, email me your offers and updates." /></Field>
      <label className="check"><input type="checkbox" required />The client really said yes to this</label>
    </div>
  );
}

/* ── merging ────────────────────────────────────────────────────────────── */
export function MergeDialog({ pair, onClose, onMerged }: { pair: [Person, Person]; onClose: () => void; onMerged: (keptId: string) => void }) {
  const say = useToast();
  const [keep, setKeep] = useState(pair[0].id);
  const kept = pair.find((p) => p.id === keep)!, other = pair.find((p) => p.id !== keep)!;
  return (
    <Dialog title="Merge two clients" onClose={onClose}>
      <Form submit={`Merge into ${kept.name}`} onSubmit={async () => {
        await api('POST', `/contacts/${kept.id}/merge`, { other_id: other.id });
        say('Merged');
        onMerged(kept.id);
      }}>
        <fieldset className={css.pair}>
          <legend>Whose name and details should stay?</legend>
          {pair.map((p) => (
            <label key={p.id}><input type="radio" name="keep" checked={keep === p.id} onChange={() => setKeep(p.id)} /><span><b>{p.name}</b><br />{p.company && <>{p.company}<br /></>}{phoneText(p.phone) || 'No phone'}<br />{p.email ?? 'No email'}</span></label>
          ))}
        </fieldset>
        <p>Deals, tasks, history and permissions from both end up on {kept.name}. Blanks are filled in from the other record, and anything that differs is written on the timeline. Permission counts only for the phone or email it was given for. Do not contact stays on if either had it.</p>
        <p className={css.caution}><Icon name="alert" />This cannot be undone.</p>
      </Form>
    </Dialog>
  );
}
