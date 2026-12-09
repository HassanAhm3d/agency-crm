import { useEffect, useState } from 'react';
import { api, phoneText, useLoad, useMe } from '../../api';
import { Dialog, Field, Form, Icon } from '../../ui/kit';
import { ANY_TIME, addDays, dayOf, dayText, instant, nextMonday, timeOf } from './time';
import css from './work.module.css';

export type Task = {
  id: string; title: string; notes: string | null; due_at: string | null; assigned_to: string | null; done_at: string | null; done_by: string | null;
  created_by: string | null; contact_id: string | null; deal_id: string | null; contact_name: string | null; contact_phone: string | null; deal_title: string | null;
};
type Person = { id: string; name: string; phone: string | null; email: string | null; assigned_to: string | null };
type Deal = { id: string; title: string; archived_at: string | null; closed_at: string | null };

export const dueFrom = (day: string, time: string, tz: string) => (day ? instant(day, time || ANY_TIME, tz) : null);

/** Search for a client by name, phone or email. Enter picks the first match. */
function CustomerPicker({ value, onPick }: { value: { id: string; name: string } | null; onPick: (p: { id: string; name: string } | null) => void }) {
  const me = useMe();
  const [text, setText] = useState('');
  const [term, setTerm] = useState('');
  useEffect(() => { const t = setTimeout(() => setTerm(text.trim()), 200); return () => clearTimeout(t); }, [text]);
  const { data, error, reload } = useLoad<{ contacts: Person[] }>(!value && term.length > 1 ? `/contacts?search=${encodeURIComponent(term)}` : null);
  if (value) return (
    <div className="field"><span>Client</span>
      <div className="row"><b className={css.picked}>{value.name}</b><button type="button" className="btn small" onClick={() => onPick(null)}>Remove client</button></div>
    </div>
  );
  // Clients this person may add a task to come first.
  const found = [...(data?.contacts ?? [])].sort((a, b) => Number(me.canEdit(b.assigned_to)) - Number(me.canEdit(a.assigned_to))).slice(0, 6);
  const first = found.find((p) => me.canEdit(p.assigned_to));
  const pick = (p: Person) => { setText(''); setTerm(''); onPick({ id: p.id, name: p.name }); };
  return (
    <div className="stack" style={{ gap: 6 }}>
      <Field label="Client (optional)">
        <input type="search" value={text} placeholder="Name, phone or email" autoComplete="off" maxLength={100} onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); if (first && term === text.trim()) pick(first); } }} />
      </Field>
      <div role="status" className={css.results}>
        {error && <p className="error">{error} <button type="button" className="btn small" onClick={reload}>Try again</button></p>}
        {!error && term.length > 1 && !data && <span className="muted">Searching…</span>}
        {data && found.length === 0 && <span className="muted">No client matches.</span>}
        {found.map((p) => {
          const mine = me.canEdit(p.assigned_to);
          return (
            <button key={p.id} type="button" className="btn ghost" disabled={!mine} onClick={() => pick(p)}>
              <span>{p.name}</span><span className="muted">{mine ? phoneText(p.phone) || p.email : `${me.nameOf(p.assigned_to)}'s client`}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** Add or change a task with every detail. `draft` fills a new one with what was already typed. */
export function TaskDialog({ task, draft, onClose, onSaved }: { task?: Task; draft?: { title: string; day: string; assigned_to: string | null }; onClose: () => void; onSaved: (message: string) => void }) {
  const me = useMe(), tz = me.tenant.timezone;
  const [who, setWho] = useState(task?.contact_id ? { id: task.contact_id, name: task.contact_name ?? 'Client' } : null);
  const [dealId, setDealId] = useState(task?.deal_id ?? '');
  const [sure, setSure] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const deals = useLoad<{ deals: Deal[] }>(who ? `/contacts/${who.id}` : null);
  const owner = task?.assigned_to ?? null;
  // Managers give work to anyone. A rep takes or lets go, but not of a task someone else now has.
  const elsewhere = !me.can('manager') && owner !== null && owner !== me.user.id;
  const people = me.members.filter((m) => (elsewhere ? m.id === owner : me.can('manager') ? m.active || m.id === owner : m.id === me.user.id));
  const time = task?.due_at ? timeOf(task.due_at, tz) : '';
  const choices = deals.data?.deals.filter((d) => (!d.archived_at && !d.closed_at) || d.id === task?.deal_id) ?? [];

  const save = async (f: Record<string, string>) => {
    const contact_id = who?.id ?? null, deal_id = dealId || null;
    const body = {
      title: f.title, notes: f.notes || null, due_at: dueFrom(f.day!, f.time!, tz), assigned_to: f.assigned_to || null,
      ...(task && contact_id === task.contact_id && deal_id === task.deal_id ? {} : { contact_id, deal_id }),
    };
    await (task ? api('PATCH', `/tasks/${task.id}`, body) : api('POST', '/tasks', body));
    onSaved(task ? 'Task saved' : 'Task added');
  };
  const remove = async () => {
    setDeleteError(null);
    try { await api('DELETE', `/tasks/${task!.id}`); onSaved('Task deleted'); } catch (e) { setDeleteError((e as Error).message); }
  };
  return (
    <Dialog title={task ? 'Edit task' : 'Add a task'} onClose={onClose}>
      <Form submit={task ? 'Save task' : 'Add task'} onSubmit={save} extra={task && !sure && <button type="button" className="btn danger" onClick={() => setSure(true)}>Delete task</button>}>
        <Field label="What needs doing"><input name="title" defaultValue={task?.title ?? draft?.title} required maxLength={200} autoFocus={!task} /></Field>
        <div className={css.two}>
          <Field label="Day"><input name="day" type="date" min="2000-01-01" max="2099-12-31" defaultValue={task ? (task.due_at ? dayOf(task.due_at, tz) : '') : draft?.day} /></Field>
          <Field label="Time (optional)"><input name="time" type="time" defaultValue={time === ANY_TIME ? '' : time} /></Field>
        </div>
        <Field label="Who does it">
          <select name="assigned_to" defaultValue={(task ? owner : draft?.assigned_to) ?? ''}>
            {!elsewhere && <option value="">Unassigned</option>}
            {people.map((m) => <option key={m.id} value={m.id}>{m.id === me.user.id ? `${m.name} (you)` : m.name}</option>)}
          </select>
        </Field>
        <CustomerPicker value={who} onPick={(p) => { setWho(p); setDealId(''); }} />
        {who && (choices.length > 0 || dealId) && (
          <Field label="Deal (optional)">
            <select value={dealId} onChange={(e) => setDealId(e.target.value)}>
              <option value="">No deal</option>
              {dealId && !choices.some((d) => d.id === dealId) && <option value={dealId}>{task?.deal_title ?? 'Current deal'}</option>}
              {choices.map((d) => <option key={d.id} value={d.id}>{d.title}</option>)}
            </select>
          </Field>
        )}
        <Field label="Notes (optional)"><textarea name="notes" defaultValue={task?.notes ?? ''} maxLength={4000} /></Field>
      </Form>
      {sure && (
        <div className="stack" role="group" aria-label="Delete task">
          <p>Delete this task for good? To keep a record that it was finished, mark it done instead.</p>
          {deleteError && <p className="error" role="alert">{deleteError}</p>}
          <div className="row"><button className="btn danger" autoFocus onClick={() => void remove()}>Yes, delete it</button><button className="btn" onClick={() => setSure(false)}>Keep it</button></div>
        </div>
      )}
    </Dialog>
  );
}

/** One tap to move a task to another day. A set time of day is kept. */
export function Reschedule({ task, today, onClose, onSaved }: { task: Task; today: string; onClose: () => void; onSaved: (message: string) => void }) {
  const tz = useMe().tenant.timezone;
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const time = task.due_at ? timeOf(task.due_at, tz) : ANY_TIME;
  const move = async (due_at: string | null, message: string) => {
    if (busy) return;
    setBusy(true); setError(null);
    try { await api('PATCH', `/tasks/${task.id}`, { due_at }); onSaved(message); } catch (e) { setError((e as Error).message); setBusy(false); }
  };
  const to = (day: string) => {
    const at = instant(day, time, tz); // today, but that time has passed: any time today
    return move(Date.parse(at) < Date.now() ? instant(day, ANY_TIME, tz) : at, `Moved to ${dayText(day, today)}`);
  };
  const days: [string, string][] = [['Today', today], ['Tomorrow', addDays(today, 1)], ['Next Monday', nextMonday(today)]];
  return (
    <Dialog title="Move to another day" onClose={onClose}>
      <p className="muted">{task.title}</p>
      <div className={css.days}>
        {days.map(([name, day]) => <button key={name} className="btn" disabled={busy} onClick={() => void to(day)}><span>{name}</span><span className="muted">{dayText(day, today)}</span></button>)}
        {task.due_at && <button className="btn" disabled={busy} onClick={() => void move(null, 'Date removed')}><span>No date</span><Icon name="x" /></button>}
      </div>
      {error && <p className="error" role="alert">{error}</p>}
      <Form submit="Move task" onSubmit={async (f) => { await api('PATCH', `/tasks/${task.id}`, { due_at: dueFrom(f.day!, f.time!, tz) }); onSaved(`Moved to ${dayText(f.day!, today)}`); }}>
        <div className={css.two}>
          <Field label="Or pick a day"><input name="day" type="date" min="2000-01-01" max="2099-12-31" required defaultValue={task.due_at ? dayOf(task.due_at, tz) : today} /></Field>
          <Field label="Time (optional)"><input name="time" type="time" defaultValue={time === ANY_TIME ? '' : time} /></Field>
        </div>
      </Form>
    </Dialog>
  );
}
