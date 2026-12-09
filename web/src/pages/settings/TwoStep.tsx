// My account → two-step sign-in. Off until the person turns it on.
import { useState } from 'react';
import { api, useLoad, useMe } from '../../api';
import { Field, Form, Loaded, color } from '../../ui/kit';
import { CopyBox, useAct } from './parts';

type Status = { enabled: boolean; since: string | null; recovery_left: number };
type Setup = { secret: string; uri: string };
const P = '/settings/account/two-step';
const mono = { fontFamily: 'ui-monospace, Consolas, monospace' } as const;

const CodeField = ({ label = '6-digit code from your app' }: { label?: string }) => (
  <Field label={label}><input name="code" autoComplete="one-time-code" inputMode="numeric" required maxLength={40} spellCheck={false} /></Field>
);

/** Shown once, straight after turning it on or making new ones. */
function RecoveryCodes({ codes, done }: { codes: string[]; done: () => void }) {
  return (
    <div className="stack">
      <h3>Your recovery codes</h3>
      <p>If you lose your phone, each of these lets you sign in once instead of a code. Keep them somewhere safe, like a password manager. They are shown only now.</p>
      <CopyBox value={codes.join('\n')} label="Recovery codes" block />
      <div className="row"><button className="btn primary" onClick={done}>I saved them</button></div>
    </div>
  );
}

export default function TwoStep() {
  const { user } = useMe(), act = useAct();
  const { data, error, reload } = useLoad<Status>(P);
  const [setup, setSetup] = useState<Setup | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null);
  const [mode, setMode] = useState<'off' | 'new-codes' | null>(null);
  const finish = () => { setCodes(null); setSetup(null); setMode(null); reload(); };
  return (
    <section className="card stack" aria-labelledby="two-step-title">
      <h2 id="two-step-title">Two-step sign-in</h2>
      <p className="muted">After your password, enter the 6-digit code from your phone's authenticator app (Google Authenticator, Microsoft Authenticator, 1Password and others). Someone who learns your password still can't get in.</p>
      <Loaded data={data} error={error} retry={reload}>{(s) => {
        if (codes) return <RecoveryCodes codes={codes} done={finish} />;
        if (setup) return (
          <div className="stack">
            <p><b>1.</b> In your authenticator app, add an account. On a phone, you can <a href={setup.uri}>open it in your app</a>. Otherwise choose "enter a setup key" and type:</p>
            <p style={{ ...mono, fontSize: 17, letterSpacing: 1, overflowWrap: 'anywhere' }} aria-label="Setup key">{setup.secret.match(/.{1,4}/g)!.join(' ')}</p>
            <p className="muted">Account: {user.email}. Type of key: time based.</p>
            <Form submit="Turn on" extra={<button type="button" className="btn" onClick={() => setSetup(null)}>Cancel</button>} onSubmit={async (f) => {
              setCodes((await api<{ codes: string[] }>('POST', `${P}/confirm`, { code: f.code })).codes);
            }}>
              <p><b>2.</b> Enter the code the app shows now.</p>
              <CodeField />
            </Form>
          </div>
        );
        if (!s.enabled) return (
          <div className="row"><button className="btn primary" disabled={act.busy} onClick={() => act.run(async () => setSetup(await api<Setup>('POST', `${P}/start`, {})))}>Turn on two-step sign-in</button></div>
        );
        return (
          <div className="stack">
            <p><span className="pill" style={color('#4ec26a')}>On</span> {s.recovery_left} of 10 recovery codes left.{s.recovery_left <= 3 && ' Make new ones soon.'}</p>
            {mode === 'off' && (
              <Form submit="Turn off" extra={<button type="button" className="btn" onClick={() => setMode(null)}>Cancel</button>} onSubmit={async (f) => {
                await api('POST', `${P}/off`, { password: f.password, code: f.code });
                finish();
              }}>
                <input type="text" name="username" value={user.email} readOnly autoComplete="username" hidden />
                <Field label="Your password"><input name="password" type="password" autoComplete="current-password" required maxLength={200} /></Field>
                <CodeField label="Code from your app, or a recovery code" />
              </Form>
            )}
            {mode === 'new-codes' && (
              <Form submit="Make new codes" extra={<button type="button" className="btn" onClick={() => setMode(null)}>Cancel</button>} onSubmit={async (f) => {
                setCodes((await api<{ codes: string[] }>('POST', `${P}/recovery-codes`, { code: f.code })).codes);
              }}>
                <p className="muted">Your old recovery codes stop working.</p>
                <CodeField />
              </Form>
            )}
            {!mode && <div className="row"><button className="btn" onClick={() => setMode('new-codes')}>New recovery codes</button><button className="btn" onClick={() => setMode('off')}>Turn off</button></div>}
          </div>
        );
      }}</Loaded>
      {act.error && <p className="error" role="alert">{act.error}</p>}
    </section>
  );
}
