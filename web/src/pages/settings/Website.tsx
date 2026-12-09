import { useState } from 'react';
import { ago, api, useLoad } from '../../api';
import { Dialog, Field, Form, Loaded, color, useToast } from '../../ui/kit';
import { CopyBox, focusFirst } from './parts';

type Key = { id: string; name: string; hint: string; last_used_at: string | null; revoked_at: string | null; created_at: string };

const guide = (endpoint: string) => `Please connect our website's contact form to our CRM.

Send each form submission from the website's SERVER (the code that handles
the form), never from the visitor's browser. The key is a password: keep it
in a server setting such as CRM_API_KEY, not in page code or a public repo.

POST ${endpoint}
Headers:
  Content-Type: application/json
  X-Api-Key: <the key we send you separately>
Body (name is required, and an email or a phone number):
  {
    "name": "Jordan Smith",
    "email": "jordan@example.com",
    "phone": "416 555 0100",
    "city": "Vaughan",
    "interest": "New website",
    "message": "We need a new site with online booking.",
    "page": "/contact",
    "idempotency_key": "a unique id for this submission"
  }

Example (Node.js):
  await fetch("${endpoint}", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Api-Key": process.env.CRM_API_KEY },
    body: JSON.stringify({ name, email, phone, message, idempotency_key: submissionId }),
  });

Answer 200 means the lead is saved. On 429, 500 or no answer, try again later
with the same idempotency_key: the lead is never added twice. Answer 400 says
what to fix. Keep your current email notification until we have both seen a
test lead arrive.`;

export default function Website() {
  const load = useLoad<{ keys: Key[]; endpoint: string }>('/settings/keys');
  const say = useToast();
  const [adding, setAdding] = useState(false);
  const [made, setMade] = useState<string | null>(null);
  const [ending, setEnding] = useState<Key | null>(null);
  return (
    <Loaded data={load.data} error={load.error} retry={load.reload}>{({ keys, endpoint }) => (
      <>
        <section className="card stack" aria-labelledby="keys-title">
          <header className="row" style={{ justifyContent: 'space-between' }}><h2 id="keys-title">Website leads</h2><button className="btn primary" onClick={() => setAdding(true)}>Create a key</button></header>
          <p className="muted">With a key, your website’s form puts each lead straight on your board. Use one key per website, so you can turn one off without stopping the others.</p>
          {!keys.length && <p>No keys yet. Create one, then send it and the instructions below to whoever runs your website.</p>}
          <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
            {keys.map((k) => (
              <li key={k.id} className="row" style={{ padding: '11px 0', borderTop: '1px solid var(--line)' }}>
                <div style={{ flex: '1 1 200px', minWidth: 0 }}>
                  <b style={{ color: 'var(--text)', overflowWrap: 'anywhere' }}>{k.name}</b>
                  <div className="muted">Ends in <span className="num">{k.hint}</span> · {k.last_used_at ? `last used ${ago(k.last_used_at)}` : 'never used'} · made {ago(k.created_at)}</div>
                </div>
                {k.revoked_at ? <span className="pill">Turned off</span> : <><span className="pill" style={color('#4ec26a')}>On</span><button className="btn small danger" onClick={() => setEnding(k)} aria-label={`Turn off ${k.name}`}>Turn off</button></>}
              </li>
            ))}
          </ul>
        </section>
        <section className="card stack" aria-labelledby="guide-title">
          <h2 id="guide-title">For the person who runs your website</h2>
          <p className="muted">Send them this. Send the key separately, not in the same message.</p>
          <CopyBox block value={guide(endpoint)} label="Instructions" />
        </section>

        {adding && (
          <Dialog title={made ? 'Copy this key now' : 'Create a key'} onClose={() => { setAdding(false); setMade(null); }}>
            {made ? <>
              <p>This is the only time it’s shown. Treat it like a password.</p>
              <CopyBox value={made} label="Key" />
              <div><button className="btn" onClick={() => { setAdding(false); setMade(null); }}>I’ve copied it</button></div>
            </> : (
              <Form submit="Create key" onSubmit={async (f) => { const r = await api<{ key: string }>('POST', '/settings/keys', f); setMade(r.key); load.reload(); }}>
                <Field label="Which website is it for?"><input name="name" required maxLength={60} placeholder="Main website" ref={focusFirst} autoComplete="off" /></Field>
              </Form>
            )}
          </Dialog>
        )}
        {ending && (
          <Dialog title={`Turn off ${ending.name}`} onClose={() => setEnding(null)}>
            <Form submit="Turn off key" onSubmit={async () => { await api('POST', `/settings/keys/${ending.id}/revoke`, {}); say(`${ending.name} turned off`); load.reload(); setEnding(null); }}>
              <p>Leads sent with the key ending in {ending.hint} stop arriving right away. It can’t be turned back on; you’d create a new one.</p>
            </Form>
          </Dialog>
        )}
      </>
    )}</Loaded>
  );
}
