import { isLink } from '../clients/links';
/* Everything done, under way and planned for one client. Used on the map card and the client page. */
import { useState } from 'react';
import { SERVICES, serviceOf } from '../../../server/services';
import { api, useLoad, useMe } from '../api';
import { Dialog, Field, Form, Icon, Loaded, color, useToast } from '../ui/kit';

type Status = 'planned' | 'doing' | 'waiting' | 'done';
type Work = { id: string; title: string; service: string | null; status: Status; summary: string | null; next_step: string | null; url: string | null; owner_id: string | null; done_at: string | null; created_at: string };
const LABEL: Record<Status, [string, string]> = { doing: ['In progress', '#38bdf8'], waiting: ['Waiting', '#f2a33c'], planned: ['Planned', '#a77bf3'], done: ['Done', '#4ec26a'] };
const ORDER = Object.keys(LABEL) as Status[];

/** `assignedTo` is the client's lead on our side, which decides who may add work. `changed` runs after a save: a job also adds its service to the client. */
export default function WorkPanel({ contactId, assignedTo, changed }: { contactId: string; assignedTo: string | null; changed?: () => void }) {
  const me = useMe();
  const { data, error, reload } = useLoad<{ work: Work[] }>(`/work/contacts/${contactId}`);
  const [editing, setEditing] = useState<Work | 'new' | null>(null);
  const may = me.canEdit(assignedTo);
  const { data: pics } = useLoad<{ pictures: { id: string; url: string; view: string; taken_at: string | null; has_image: boolean }[] }>(`/pictures/contacts/${contactId}`);
  const shots = new Map((pics?.pictures ?? []).filter((p) => p.view === 'wide' && p.has_image).map((p) => [p.url, p]));
  return (
    <section className="work" aria-label="Work">
      <header><h3>Work</h3>{may && <button className="btn small" onClick={() => setEditing('new')}><Icon name="plus" />Add work</button>}</header>
      <Loaded data={data} error={error} retry={reload}>{({ work }) => (
        <>
          {new Set(work.map((w) => w.status)).size > 1 && <p className="row tally">{ORDER.filter((s) => work.some((w) => w.status === s)).map((s) => <span key={s} className="pill" style={color(LABEL[s][1])}><span className="num">{work.filter((w) => w.status === s).length}</span> {LABEL[s][0].toLowerCase()}</span>)}</p>}
          {work.length === 0 && <p className="muted">Nothing here yet.{may ? ' Add what you have done or plan to do for them.' : ''}</p>}
          {ORDER.map((s) => {
            const list = work.filter((w) => w.status === s);
            return list.length > 0 && (
              <details key={s} open={s !== 'done' || list.length <= 3 || list.length === work.length}>
                <summary style={color(LABEL[s][1])}><span className="dot" />{LABEL[s][0]} <span className="num muted">{list.length}</span></summary>
                <ul>{list.map((w) => <Item key={w.id} w={w} shot={w.url ? shots.get(w.url) : undefined} may={may || (!me.support && w.owner_id === me.user.id)} edit={() => setEditing(w)} />)}</ul>
              </details>
            );
          })}
        </>
      )}</Loaded>
      {editing && <WorkDialog contactId={contactId} w={editing === 'new' ? null : editing} close={() => setEditing(null)} saved={() => { setEditing(null); reload(); changed?.(); }} />}
    </section>
  );
}

function Item({ w, may, edit, shot }: { w: Work; may: boolean; edit: () => void; shot?: { id: string; taken_at: string | null } }) {
  const me = useMe();
  const day = new Date(w.done_at ?? w.created_at).toLocaleDateString('en-CA', { timeZone: me.tenant.timezone, month: 'short', day: 'numeric' });
  return (
    <li>
      <div className="top"><b>{w.title}</b>{may && <button className="btn small ghost" onClick={edit} aria-label={`Change ${w.title}`}>Change</button>}</div>
      <p className="muted">{[w.service, me.nameOf(w.owner_id), `${w.done_at ? 'done' : 'added'} ${day}`].filter(Boolean).join(' · ')}</p>
      {w.summary && <p>{w.summary}</p>}
      {w.next_step && w.status !== 'done' && <p><b>Next:</b> {w.next_step}</p>}
      {isLink(w.url) && shot && <a className="shot" href={w.url} target="_blank" rel="noopener noreferrer" tabIndex={-1} aria-hidden="true"><img src={`/api/pictures/${shot.id}/image?dealership=${me.tenant.id}&v=${encodeURIComponent(shot.taken_at ?? '')}`} alt="" loading="lazy" width="160" height="100" style={{ display: 'block', width: 160, maxWidth: '100%', aspectRatio: '16 / 10', objectFit: 'cover', objectPosition: 'top', borderRadius: 8, border: '1px solid var(--line-2)', margin: '4px 0' }} /></a>}
      {isLink(w.url) && <a href={w.url} target="_blank" rel="noopener noreferrer">Open link</a>}
    </li>
  );
}

function WorkDialog({ contactId, w, close, saved }: { contactId: string; w: Work | null; close: () => void; saved: () => void }) {
  const me = useMe(), say = useToast();
  const remove = async () => {
    if (!w || !confirm(`Delete "${w.title}"? This cannot be undone.`)) return;
    try { await api('DELETE', `/work/${w.id}`); say('Work deleted'); saved(); } catch (e) { say((e as Error).message, true); }
  };
  return (
    <Dialog title={w ? 'Change work' : 'Add work'} onClose={close}>
      <Form submit={w ? 'Save work' : 'Add work'} extra={w && <button type="button" className="btn danger" onClick={remove}>Delete</button>}
        onSubmit={async (f) => {
          const body = { ...f, owner_id: f.owner_id || null };
          await (w ? api('PATCH', `/work/${w.id}`, body) : api('POST', `/work/contacts/${contactId}`, body));
          say(w ? 'Work saved' : 'Work added'); saved();
        }}>
        <Field label="What is it?"><input name="title" required maxLength={160} defaultValue={w?.title} autoComplete="off" /></Field>
        <Field label="Status"><select name="status" defaultValue={w?.status ?? 'planned'}>{ORDER.map((s) => <option key={s} value={s}>{LABEL[s][0]}</option>)}</select></Field>
        <Field label="Service"><select name="service" defaultValue={serviceOf(w?.service) ?? w?.service ?? ''}><option value="">Not set</option>{[...SERVICES, ...(w?.service && !serviceOf(w.service) ? [w.service] : [])].map((s) => <option key={s}>{s}</option>)}</select></Field>
        <Field label="Who is doing it?"><select name="owner_id" defaultValue={w ? w.owner_id ?? '' : me.user.id}><option value="">Nobody yet</option>{me.members.filter((m) => m.active || m.id === w?.owner_id).map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</select></Field>
        <Field label="Details"><textarea name="summary" rows={3} maxLength={2000} defaultValue={w?.summary ?? ''} /></Field>
        <Field label="Next step"><input name="next_step" maxLength={500} defaultValue={w?.next_step ?? ''} autoComplete="off" /></Field>
        <Field label="Link"><input name="url" type="url" maxLength={500} placeholder="https://" defaultValue={w?.url ?? ''} autoComplete="off" /></Field>
      </Form>
    </Dialog>
  );
}
