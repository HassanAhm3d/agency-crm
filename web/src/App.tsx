import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { BrowserRouter, NavLink, Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { ApiError, MeContext, api, showDealership, type Me } from './api';
import { Empty, Field, Form, Icon, Toasts, type IconName } from './ui/kit';
import Home from './pages/Home';
import Board from './pages/Board';
import Contacts from './pages/Contacts';
import ContactPage from './pages/ContactPage';
import Tasks from './pages/Tasks';
import Agents from './pages/Agents';
import Reports from './pages/Reports';
import Settings from './pages/Settings';

export default function App() {
  return <BrowserRouter><Toasts><Routes><Route path="/link" element={<LinkPage />} /><Route path="*" element={<Gate />} /></Routes></Toasts></BrowserRouter>;
}

const Card = ({ title, children }: { title: string; children: ReactNode }) => <main className="gate"><div className="card"><img src="/logo.png" alt="" /><h1>{title}</h1>{children}</div></main>;

/** What the server answers after a right password: signed in, or (two-step on) a ticket for the code step. */
type SignInReply = { ok?: true; step?: 'code'; ticket?: string };
/** The second step, when two-step sign-in is on. `restart` goes back to the password. */
function CodeStep({ ticket, done, restart }: { ticket: string; done: () => void; restart: (why: string) => void }) {
  return (
    <Card title="Enter your code">
      <p>Open your authenticator app and enter the 6-digit code for AI Advanced Gen CRM.</p>
      <Form submit="Sign in" extra={<button type="button" className="btn ghost" onClick={() => restart('')}>Back</button>} onSubmit={async (f) => {
        try { await api('POST', '/auth/login/code', { ticket, code: f.code }); } catch (e) {
          if ((e as ApiError).code === 'ticket_gone') return restart((e as Error).message);
          throw e;
        }
        done();
      }}>
        <Field label="Code"><input name="code" autoComplete="one-time-code" inputMode="numeric" required maxLength={40} autoFocus spellCheck={false} /></Field>
      </Form>
      <p className="muted">Lost your phone? Enter one of your recovery codes instead.</p>
    </Card>
  );
}

function Gate() {
  const [me, setMe] = useState<Me | null>(null);
  const [state, setState] = useState<'loading' | 'out' | 'in' | 'down'>('loading');
  const [ticket, setTicket] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const load = useCallback(() => {
    api<Me>('GET', '/me').then((m) => { showDealership(m.tenant.id); setMe(m); setState('in'); }, (e: ApiError) => setState((s) => (e.status === 401 ? 'out' : s === 'in' ? 'in' : 'down')));
  }, []);
  useEffect(() => {
    load();
    const out = () => { showDealership(null); setMe(null); setState('out'); };
    addEventListener('signed-out', out);
    return () => removeEventListener('signed-out', out);
  }, [load]);
  if (state === 'loading') return <main className="gate"><div className="spin" role="status" aria-label="Loading" /></main>;
  if (state === 'down') return <Card title="Can't connect"><p>The server isn't answering right now.</p><button className="btn" onClick={load}>Try again</button></Card>;
  if ((state === 'out' || !me) && ticket) return <CodeStep ticket={ticket} done={() => { setTicket(null); load(); }} restart={(why) => { setTicket(null); setNote(why); }} />;
  if (state === 'out' || !me) return (
    <Card title="Sign in">
      {note && <p className="error" role="alert">{note}</p>}
      <Form submit="Sign in" onSubmit={async (f) => {
        const r = await api<SignInReply>('POST', '/auth/login', f);
        setNote('');
        if (r.step === 'code' && r.ticket) setTicket(r.ticket); else load();
      }}>
        <Field label="Email"><input name="email" type="email" autoComplete="username" required autoFocus /></Field>
        <Field label="Password"><input name="password" type="password" autoComplete="current-password" required /></Field>
      </Form>
      <p className="muted">Forgot it? Ask your owner for a reset link.</p>
    </Card>
  );
  return <MeContext.Provider value={{ me, reloadMe: load }}><Shell me={me} /></MeContext.Provider>;
}

const NAV: { to: string; label: string; icon: IconName }[] = [
  { to: '/', label: 'Map', icon: 'globe' }, { to: '/board', label: 'Pipeline', icon: 'board' }, { to: '/contacts', label: 'Clients', icon: 'people' },
  { to: '/tasks', label: 'Tasks', icon: 'tasks' }, { to: '/agents', label: 'Agents', icon: 'agents' },
  { to: '/reports', label: 'Reports', icon: 'chart' }, { to: '/settings', label: 'Settings', icon: 'gear' },
];
function Shell({ me }: { me: Me }) {
  const { pathname } = useLocation(), go = useNavigate();
  const title = [...NAV].reverse().find((n) => (n.to === '/' ? true : pathname.startsWith(n.to)))!.label;
  useEffect(() => { document.title = `${title} · ${me.tenant.name}`; }, [title, me.tenant.name]);
  const [elsewhere, setElsewhere] = useState(false);
  useEffect(() => { const on = () => setElsewhere(true); addEventListener('other-dealership', on); return () => removeEventListener('other-dealership', on); }, []);
  const signOut = async () => { await api('POST', '/auth/logout', {}).catch(() => {}); dispatchEvent(new Event('signed-out')); go('/'); };
  const change = async (tenantId: string) => { await api('POST', '/auth/switch', { tenantId }); location.assign('/'); };
  return (
    <div className="frame"><div className="shell">
      <nav className="rail" aria-label="Main">
        <img className="logo" src="/logo.png" alt="" />
        {NAV.map((n) => <NavLink key={n.to} to={n.to} end={n.to === '/'}><Icon name={n.icon} />{n.label}</NavLink>)}
        <span className="grow" />
        <button className="signout" onClick={signOut}><Icon name="out" />Sign out</button>
      </nav>
      <div className="main">
        {elsewhere && <div className="banner" role="alert">You switched account in another tab. This page still shows {me.tenant.name}, so nothing can be saved here. <button className="btn small" onClick={() => location.assign('/')}>Reload</button></div>}
        {me.support && <div className="banner" role="status">Support access, look only: {me.support}. Ends within the hour.</div>}
        <header className="head">
          <div><h1>{title}</h1><span className="muted">{me.tenant.name}{me.tenant.is_demo && ' · sample data'}</span></div>
          <span className="grow" />
          {me.dealerships.length > 1 && <select className="input" style={{ width: 'auto' }} aria-label="Account" value={me.tenant.id} onChange={(e) => void change(e.target.value)}>{me.dealerships.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</select>}
          <span className="muted">{me.user.name}</span>
        </header>
        <main className="page">
          <Routes>
            <Route path="/" element={<Home />} />
            <Route path="/board" element={<Board />} />
            <Route path="/contacts" element={<Contacts />} />
            <Route path="/contacts/:id" element={<ContactPage />} />
            <Route path="/tasks" element={<Tasks />} />
            <Route path="/agents/*" element={<Agents />} />
            <Route path="/reports" element={<Reports />} />
            <Route path="/settings/*" element={<Settings signOut={signOut} />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </main>
      </div>
    </div></div>
  );
}

type Info = { kind: 'invite' | 'reset' | 'support'; dealership: string; email: string; existingAccount: boolean; reason: string | null };
/** /link#<token>: the token sits after #, so it never reaches a server log. */
function LinkPage() {
  const [token] = useState(() => { const t = location.hash.slice(1); history.replaceState(null, '', '/link'); return t; }); // out of the address bar and history at once
  const [info, setInfo] = useState<Info | null>(null);
  const [gone, setGone] = useState<string | null>(null);
  const [ticket, setTicket] = useState<string | null>(null);
  useEffect(() => { api<Info>('POST', '/auth/link', { token }).then(setInfo, (e) => setGone(e.message)); }, [token]);
  // The link did its job (joined, or new password saved); with two-step on, the code comes before the session.
  if (ticket) return <CodeStep ticket={ticket} done={() => location.replace('/')} restart={() => location.replace('/')} />;
  if (gone) return <Card title="This link doesn't work"><Empty title={gone}>Ask the person who sent it for a new one.</Empty></Card>;
  if (!info) return <main className="gate"><div className="spin" role="status" aria-label="Loading" /></main>;
  const choosing = info.kind === 'reset' || (info.kind === 'invite' && !info.existingAccount);
  return (
    <Card title={info.kind === 'reset' ? 'Choose a new password' : info.kind === 'support' ? 'Support access' : `Join ${info.dealership}`}>
      <p className="muted">{info.email}{info.reason && ` · ${info.reason}`}</p>
      {info.kind === 'invite' && info.existingAccount && <p>You already have an account. Enter its password to join this one too.</p>}
      <Form submit="Continue" onSubmit={async (f) => {
        const r = await api<SignInReply>('POST', '/auth/link/accept', { token, ...f });
        if (r.step === 'code' && r.ticket) setTicket(r.ticket); else location.replace('/');
      }}>
        {info.kind === 'invite' && !info.existingAccount && <Field label="Your name"><input name="name" autoComplete="name" required maxLength={100} autoFocus /></Field>}
        <input type="text" name="username" value={info.email} readOnly autoComplete="username" hidden />
        <Field label={choosing ? 'Password (at least 10 characters)' : 'Your current password'}><input name="password" type="password" autoComplete={choosing ? 'new-password' : 'current-password'} minLength={choosing ? 10 : undefined} required /></Field>
      </Form>
    </Card>
  );
}
