import { useState } from 'react';
import { NavLink, Navigate, Route, Routes } from 'react-router-dom';
import { api, useMe } from '../api';
import { Field, Form, Icon, useToast } from '../ui/kit';
import DataPanel from './DataPanel';
import Activity from './settings/Activity';
import Connections from './settings/Connections';
import { Details, Stages } from './settings/Dealership';
import { useAct } from './settings/parts';
import css from './settings/settings.module.css';
import Team, { ROLE } from './settings/Team';
import TwoStep from './settings/TwoStep';
import ClaudeKeys from './settings/ClaudeKeys';
import Website from './settings/Website';

export default function Settings({ signOut }: { signOut: () => void }) {
  const { can, user } = useMe();
  const owner = can('owner');
  const tabs = [
    { to: 'account', label: 'My account', show: true, page: <Account signOut={signOut} /> },
    { to: 'team', label: 'Team', show: user.role !== 'rep', page: <Team /> }, // support may look
    { to: 'dealership', label: 'Business', show: owner, page: <Details /> },
    { to: 'stages', label: 'Pipeline stages', show: owner, page: <Stages /> },
    { to: 'website', label: 'Website leads', show: owner, page: <Website /> },
    { to: 'connections', label: 'Connections', show: owner, page: <Connections /> },
    { to: 'data', label: 'Your data', show: owner, page: <DataPanel /> },
    { to: 'activity', label: 'Activity log', show: owner, page: <Activity /> },
  ].filter((t) => t.show);
  return (
    <div className={`stack ${css.page}`} style={{ gap: 16 }}>
      {tabs.length > 1 && (
        <nav className="row" style={{ gap: 6 }} aria-label="Settings">
          {tabs.map((t) => <NavLink key={t.to} to={`/settings/${t.to}`} className={({ isActive }) => `btn${isActive ? ' primary' : ''}`}>{t.label}</NavLink>)}
        </nav>
      )}
      <Routes>
        {tabs.map((t) => <Route key={t.to} path={t.to} element={t.page} />)}
        <Route path="*" element={<Navigate to="/settings/account" replace />} />
      </Routes>
    </div>
  );
}

function Account({ signOut }: { signOut: () => void }) {
  const { user, tenant, support, dealerships } = useMe(), say = useToast(), act = useAct();
  const [round, setRound] = useState(0); // a fresh form after saving, so no password stays on screen
  return (
    <>
      <section className="card stack" aria-labelledby="me-title">
        <h2 id="me-title">{user.name}</h2>
        <p className="muted" style={{ overflowWrap: 'anywhere' }}>{user.email} · {support ? 'support access, look only' : `${ROLE[user.role].toLowerCase()} at ${tenant.name}`}</p>
        <div className="row">
          <button className="btn" onClick={signOut}><Icon name="out" />Sign out</button>
          {!support && <button className="btn" disabled={act.busy} onClick={() => act.run(async () => { await api('POST', '/settings/account/sign-out-everywhere', {}); signOut(); })}>Sign out everywhere</button>}
        </div>
        {!support && <p className="muted">Sign out everywhere if you lost a phone or used a shared computer.</p>}
      </section>
      {!support && (
        <section className="card" aria-labelledby="pw-title">
          <Form key={round} submit="Change password" onSubmit={async (f) => {
            if (f.password !== f.again) throw new Error('The two new passwords do not match.');
            await api('POST', '/settings/account/password', { current: f.current, password: f.password });
            say('Password changed. Your other devices are signed out.');
            setRound((n) => n + 1);
          }}>
            <h2 id="pw-title">Change your password</h2>
            <input type="text" name="username" value={user.email} readOnly autoComplete="username" hidden />
            <Field label="Current password"><input name="current" type="password" autoComplete="current-password" required maxLength={200} /></Field>
            <div className="cols">
              <Field label="New password (at least 10 characters)"><input name="password" type="password" autoComplete="new-password" required minLength={10} maxLength={200} /></Field>
              <Field label="New password again"><input name="again" type="password" autoComplete="new-password" required minLength={10} maxLength={200} /></Field>
            </div>
            {dealerships.length > 1 && <p className="muted">You use the same password for all {dealerships.length} of your accounts.</p>}
          </Form>
        </section>
      )}
      {!support && <TwoStep />}
      {!support && <ClaudeKeys />}
    </>
  );
}
