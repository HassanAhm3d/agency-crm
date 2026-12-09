import { useState } from 'react';
import { api, useLoad, useMe, when, type Member, type Role } from '../../api';
import { Avatar, Dialog, Field, Form, Loaded, color, useToast } from '../../ui/kit';
import { CopyBox, count, focusFirst, useAct } from './parts';

type Work = { contacts: number; deals: number; tasks: number; jobs: number };
type Person = Member & { open_work: Work };
type Invite = { id: string; email: string; role: Role; expires_at: string };
type Data = { members: Person[]; invites: Invite[]; invites_by_email?: boolean };
type NewLink = { link: string; expires_at: string };
/** With email set up the server sends the link to them and never shows it here. */
type Invited = { sent: true; email: string; expires_at: string } | NewLink;

export const ROLE: Record<Role, string> = { owner: 'Owner', manager: 'Manager', rep: 'Member' };
const ROLE_TINT: Record<Role, string> = { owner: '#f2a33c', manager: '#6d97ff', rep: '#8b93a7' };
const ROLE_HELP: Record<Role, string> = {
  rep: 'Sees everything, changes their own and unassigned clients.',
  manager: 'Also changes and assigns everyone’s work, and invites members.',
  owner: 'Everything, including the team, these settings and downloading or erasing data.',
};
const hasWork = (w: Work) => w.contacts + w.deals + w.tasks + w.jobs > 0;
const workText = (w: Work) => [w.deals && count(w.deals, 'open deal'), w.contacts && count(w.contacts, 'client'), w.tasks && count(w.tasks, 'task'), w.jobs && count(w.jobs, 'unfinished job')].filter(Boolean).join(', ');

export default function Team() {
  const load = useLoad<Data>('/settings/team');
  return <Loaded data={load.data} error={load.error} retry={load.reload}>{(d) => <List {...d} reload={load.reload} />}</Loaded>;
}

function List({ members, invites, invites_by_email: byEmail = false, reload }: Data & { reload: () => void }) {
  const me = useMe(), act = useAct();
  const [inviting, setInviting] = useState<{ email?: string; role?: Role } | null>(null);
  const [managing, setManaging] = useState<string | null>(null);
  const person = members.find((m) => m.id === managing);
  const refresh = () => { reload(); me.reloadMe(); };
  const on = members.filter((m) => m.active), off = members.filter((m) => !m.active);
  const mayTouch = (r: Role) => me.can('owner') || (me.can('manager') && r === 'rep');
  const row = (m: Person) => (
    <li key={m.id} className="row" style={line}>
      <Avatar id={m.id} name={m.name} />
      <div style={grow}>
        <b style={strong}>{m.name}{m.id === me.user.id && ' (you)'}</b>
        <div className="muted" style={wrap}>{m.email}</div>
        {(!m.active || hasWork(m.open_work)) && <div className="muted">{m.active ? workText(m.open_work) : hasWork(m.open_work) ? `Still has ${workText(m.open_work)}` : 'No access'}</div>}
      </div>
      <span className="pill" style={color(ROLE_TINT[m.role])}>{ROLE[m.role]}</span>
      {me.can('owner') && m.id !== me.user.id && <button className="btn small" onClick={() => setManaging(m.id)} aria-label={`Manage ${m.name}`}>Manage</button>}
    </li>
  );
  return (
    <>
      <section className="card stack" aria-labelledby="team-title">
        <header className="row" style={{ justifyContent: 'space-between' }}>
          <h2 id="team-title">{count(on.length, 'person', 'people')} with access</h2>
          {me.can('manager') && <button className="btn primary" onClick={() => setInviting({})}>Invite someone</button>}
        </header>
        <ul style={list}>{on.map(row)}</ul>
        {!me.can('owner') && <p className="muted">Only an owner can change roles or switch someone’s access off.</p>}
      </section>

      <section className="card stack" aria-labelledby="invites-title">
        <h2 id="invites-title">Waiting to join</h2>
        {!invites.length && <p className="muted">No invites waiting.</p>}
        <ul style={list}>
          {invites.map((i) => (
            <li key={i.id} className="row" style={line}>
              <div style={grow}><b style={{ ...strong, ...wrap }}>{i.email}</b><div className="muted">{ROLE[i.role]} · {byEmail ? 'invite' : 'link'} works until {when(i.expires_at, me.tenant.timezone)}</div></div>
              {mayTouch(i.role) && <>
                <button className="btn small" onClick={() => setInviting({ email: i.email, role: i.role })} aria-label={`${byEmail ? 'Send again to' : 'New link for'} ${i.email}`}>{byEmail ? 'Send again' : 'New link'}</button>
                <button className="btn small danger" disabled={act.busy} aria-label={`Cancel the invite for ${i.email}`}
                  onClick={() => act.run(async () => { await api('POST', `/settings/team/invites/${i.id}/cancel`, {}); reload(); return `Invite cancelled. The ${byEmail ? 'invite' : 'link'} for ${i.email} no longer works.`; })}>Cancel invite</button>
              </>}
            </li>
          ))}
        </ul>
      </section>

      {off.length > 0 && <section className="card stack" aria-labelledby="off-title"><h2 id="off-title">Switched off</h2><ul style={list}>{off.map(row)}</ul></section>}

      {inviting && <InviteDialog start={inviting} byEmail={byEmail} onClose={() => setInviting(null)} onDone={reload} />}
      {person && <Manage key={person.id} person={person} colleagues={on.filter((m) => m.id !== person.id)} onClose={() => setManaging(null)} refresh={refresh} />}
    </>
  );
}

function InviteDialog({ start, byEmail, onClose, onDone }: { start: { email?: string; role?: Role }; byEmail: boolean; onClose: () => void; onDone: () => void }) {
  const me = useMe();
  const [role, setRole] = useState<Role>(start.role ?? 'rep');
  const [made, setMade] = useState<(Invited & { email: string }) | null>(null);
  if (made && 'sent' in made) return (
    <Dialog title={`Invite sent to ${made.email}`} onClose={onClose}>
      <p>We emailed an invite to <b style={wrap}>{made.email}</b>. They open the link in it to choose their password.</p>
      <p className="muted">It works once, until {when(made.expires_at, me.tenant.timezone)}<br />If it doesn’t arrive, ask them to check their spam folder, or use Send again.</p>
      <div><button className="btn" onClick={onClose}>Done</button></div>
    </Dialog>
  );
  if (made) return (
    <Dialog title="Send them this link" onClose={onClose}>
      <p>Copy it and send it to <b style={wrap}>{made.email}</b> yourself, by text or email. The app does not send it for you.</p>
      <CopyBox value={made.link} label="Invite link" />
      <p className="muted">Works once, until {when(made.expires_at, me.tenant.timezone)}<br />It is only shown here. If you lose it, make a new one.</p>
      <div><button className="btn" onClick={onClose}>Done</button></div>
    </Dialog>
  );
  return (
    <Dialog title={start.email ? (byEmail ? 'Send the invite again' : 'Make a new link') : 'Invite someone'} onClose={onClose}>
      <Form submit={byEmail ? 'Send invite' : 'Make invite link'} onSubmit={async (f) => { const r = await api<Invited>('POST', '/settings/team/invites', { email: f.email, role }); setMade({ ...r, email: 'sent' in r ? r.email : f.email! }); onDone(); }}>
        <Field label="Their email"><input name="email" type="email" required maxLength={200} defaultValue={start.email} readOnly={!!start.email} autoComplete="off" ref={start.email ? undefined : focusFirst} /></Field>
        {me.can('owner') ? <RolePicker value={role} onChange={setRole} /> : <p className="muted">They join as a member. {ROLE_HELP.rep}</p>}
        {byEmail && !start.email && <p className="muted">We email them a link to join. You won’t see the link yourself.</p>}
        {start.email && <p className="muted">{byEmail ? 'We email them a fresh invite. The earlier one stops working.' : 'The earlier link stops working.'}</p>}
      </Form>
    </Dialog>
  );
}

const RolePicker = ({ value, onChange }: { value: Role; onChange: (r: Role) => void }) => (
  <div className="stack" style={{ gap: 6 }}>
    <Field label="Role"><select value={value} onChange={(e) => onChange(e.target.value as Role)}>{(['rep', 'manager', 'owner'] as const).map((r) => <option key={r} value={r}>{ROLE[r]}</option>)}</select></Field>
    <p className="muted">{ROLE_HELP[value]}</p>
  </div>
);

function Manage({ person, colleagues, onClose, refresh }: { person: Person; colleagues: Person[]; onClose: () => void; refresh: () => void }) {
  const me = useMe(), say = useToast(), act = useAct();
  const [view, setView] = useState<'main' | 'off'>('main');
  const [role, setRole] = useState<Role>(person.role);
  const [link, setLink] = useState<NewLink | null>(null);
  const at = `/settings/team/${person.id}`, first = person.name.split(' ')[0];
  const done = (text: string) => { say(text); refresh(); onClose(); };

  if (link) return (
    <Dialog title={`New password for ${person.name}`} onClose={onClose}>
      <p>Send this link to {first} yourself. They choose the new password, so you never see it.</p>
      <CopyBox value={link.link} label="Password link" />
      <p className="muted">Works once, until {when(link.expires_at, me.tenant.timezone)}<br />Their old password keeps working until they use it.</p>
      <div><button className="btn" onClick={onClose}>Done</button></div>
    </Dialog>
  );

  if (view === 'off' || (!person.active && hasWork(person.open_work))) {
    const w = person.open_work, busyPerson = hasWork(w);
    return (
      <Dialog title={person.active ? `Switch off ${person.name}’s access` : `${person.name} has no access`} onClose={onClose}>
        {person.active && <p>{first} is signed out of {me.tenant.name} right away and can’t sign back in. Their history stays.</p>}
        <Form submit={person.active ? 'Switch off access' : 'Move their work'} onSubmit={async (f) => {
          const r = await api<{ moved: Work }>('POST', `${at}/disable`, { hand_to: f.hand_to === 'none' || !f.hand_to ? null : f.hand_to });
          const to = f.hand_to && f.hand_to !== 'none' ? `moved to ${me.nameOf(f.hand_to)}` : 'left unassigned';
          done([person.active && `${person.name} no longer has access.`, hasWork(r.moved) && `${workText(r.moved)} ${to}.`].filter(Boolean).join(' '));
        }} extra={person.active ? <button type="button" className="btn" onClick={() => setView('main')}>Back</button> : <Enable person={person} done={done} />}>
          {busyPerson ? (
            <Field label={`${first} has ${workText(w)}. Who takes over?`}>
              <select name="hand_to" required defaultValue="">
                <option value="" disabled>Choose</option>
                {colleagues.map((c) => <option key={c.id} value={c.id}>{c.name} ({ROLE[c.role].toLowerCase()})</option>)}
                <option value="none">Nobody yet, leave it unassigned</option>
              </select>
            </Field>
          ) : <p className="muted">They have no open work to hand over.</p>}
        </Form>
      </Dialog>
    );
  }

  return (
    <Dialog title={person.name} onClose={onClose}>
      <p className="muted" style={wrap}>{person.email}</p>
      {!person.active ? <><p>{first} can’t sign in to {me.tenant.name}. Switching access back on brings them back as {person.role === 'owner' ? 'an' : 'a'} {person.role}, with the same password.</p><div><Enable person={person} done={done} /></div></> : <>
        <Form submit="Save role" onSubmit={async () => { if (role !== person.role) await api('POST', `${at}/role`, { role }); done(`${person.name} is ${role === 'owner' ? 'an' : 'a'} ${role}.`); }}>
          <RolePicker value={role} onChange={setRole} />
        </Form>
        <section className="stack" style={part}>
          <b style={strong}>Forgot their password?</b>
          {act.error && <p className="error" role="alert">{act.error}</p>}
          <div><button className="btn" disabled={act.busy} onClick={() => act.run(async () => setLink(await api<NewLink>('POST', `${at}/reset-link`, {})), true)}>Make a password link</button></div>
        </section>
        <section className="stack" style={part}>
          <b style={strong}>Left the team?</b>
          <div><button className="btn danger" onClick={() => setView('off')}>Switch off access…</button></div>
        </section>
      </>}
    </Dialog>
  );
}
function Enable({ person, done }: { person: Person; done: (t: string) => void }) {
  const act = useAct();
  return <button type="button" className="btn" disabled={act.busy} onClick={() => act.run(async () => { await api('POST', `/settings/team/${person.id}/enable`, {}); done(`${person.name} can sign in again.`); })}>Switch access back on</button>;
}
const list = { listStyle: 'none', margin: 0, padding: 0 } as const;
const line = { padding: '11px 0', borderTop: '1px solid var(--line)' } as const;
const grow = { flex: '1 1 180px', minWidth: 0 } as const;
const wrap = { overflowWrap: 'anywhere' } as const;
const strong = { color: 'var(--text)' } as const;
const part = { borderTop: '1px solid var(--line)', paddingTop: 14 } as const;
