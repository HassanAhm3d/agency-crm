// My account: a personal key so your own AI assistant can work in the CRM as you.
import { useState } from 'react';
import { ago, api, useLoad, useMe } from '../../api';
import { Dialog, Field, Form, Loaded, color, useToast } from '../../ui/kit';
import { CopyBox, focusFirst } from './parts';

type Key = { id: string; name: string; hint: string; user_id: string; user_name: string; expires_at: string; last_used_at: string | null; revoked_at: string | null; created_at: string };
const P = '/settings/claude-keys';
const command = (endpoint: string, key: string) => `claude mcp add -s user --transport http crm ${endpoint} --header "Authorization: Bearer ${key}"`;

export default function ClaudeKeys() {
  const { user } = useMe(), say = useToast();
  const load = useLoad<{ keys: Key[]; endpoint: string }>(P);
  const [adding, setAdding] = useState(false);
  const [made, setMade] = useState<{ key: string; endpoint: string } | null>(null);
  const [ending, setEnding] = useState<Key | null>(null);
  const close = () => { setAdding(false); setMade(null); };
  return (
    <section className="card stack" aria-labelledby="claude-title">
      <header className="row" style={{ justifyContent: 'space-between' }}>
        <h2 id="claude-title">Claude</h2>
        <button className="btn primary" onClick={() => setAdding(true)}>Connect my Claude</button>
      </header>
      <p className="muted">Lets your own Claude find clients, read their page, and log work, notes, tasks and meetings here. It can do only what you can do, and everything it does shows under your name. Use one key per computer.</p>
      <Loaded data={load.data} error={load.error} retry={load.reload}>{({ keys }) => (
        <>
          {!keys.length && <p>No Claude connected yet.</p>}
          <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
            {keys.map((k) => {
              const expired = new Date(k.expires_at) < new Date();
              return (
                <li key={k.id} className="row" style={{ padding: '11px 0', borderTop: '1px solid var(--line)' }}>
                  <div style={{ flex: '1 1 200px', minWidth: 0 }}>
                    <b style={{ color: 'var(--text)', overflowWrap: 'anywhere' }}>{k.name}</b>{k.user_id !== user.id && <span className="muted"> · {k.user_name}</span>}
                    <div className="muted">Ends in <span className="num">{k.hint}</span> · {k.last_used_at ? `last used ${ago(k.last_used_at)}` : 'never used'} · made {ago(k.created_at)}{!k.revoked_at && !expired && ` · stops working ${new Date(k.expires_at).toLocaleDateString()}`}</div>
                  </div>
                  {k.revoked_at ? <span className="pill">Turned off</span> : expired ? <span className="pill">Expired</span>
                    : <><span className="pill" style={color('#4ec26a')}>On</span><button className="btn small danger" onClick={() => setEnding(k)} aria-label={`Turn off ${k.name}`}>Turn off</button></>}
                </li>
              );
            })}
          </ul>
        </>
      )}</Loaded>

      {adding && (
        <Dialog title={made ? 'Run this on that computer' : 'Connect my Claude'} onClose={close}>
          {made ? <>
            <p>Paste this into a terminal on the computer where you use Claude Code, then restart Claude. It contains your key, so treat it like a password: don't send it in a chat or email. It's shown only now.</p>
            <CopyBox block value={command(made.endpoint, made.key)} label="Command" />
            <p className="muted">To check: in Claude, type /mcp and look for "crm".</p>
            <div><button className="btn" onClick={close}>Done</button></div>
          </> : (
            <Form submit="Make the key" onSubmit={async (f) => { setMade(await api<{ key: string; endpoint: string }>('POST', P, f)); load.reload(); }}>
              <Field label="Which computer is it for?"><input name="name" required maxLength={60} placeholder="My laptop" ref={focusFirst} autoComplete="off" /></Field>
            </Form>
          )}
        </Dialog>
      )}
      {ending && (
        <Dialog title={`Turn off ${ending.name}`} onClose={() => setEnding(null)}>
          <Form submit="Turn off" onSubmit={async () => { await api('POST', `${P}/${ending.id}/revoke`, {}); say(`${ending.name} turned off`); load.reload(); setEnding(null); }}>
            <p>Claude on that computer stops reaching the CRM right away. It can't be turned back on; you'd connect again.</p>
          </Form>
        </Dialog>
      )}
    </section>
  );
}
