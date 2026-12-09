import { useState } from 'react';
import { ago, api, useLoad } from '../../api';
import { Dialog, Form, Loaded, color, useToast } from '../../ui/kit';
import { CopyBox } from './parts';

type Kind = 'figma' | 'github' | 'drive';
type Conn = { kind: Kind; connected: boolean; label: string | null; last_ok_at: string | null; last_error: string | null; created_at: string | null };
type Data = { items: Conn[]; drive_share_with: string | null };

const STEPS: Record<'figma' | 'github', string[]> = {
  figma: [
    'In Figma, click your name (top left) → Settings → Security.',
    'Under Personal access tokens, Generate new token. Name it “CRM”, give it File content: Read-only (nothing else), and the longest expiry.',
    'Copy it and paste it here.',
  ],
  github: [
    'On GitHub: your picture → Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token.',
    'Name it “CRM”, expiry 1 year, Repository access: All repositories (or only client repos).',
    'Permissions → Repository: Contents Read-only and Metadata Read-only. Nothing else.',
    'Generate, copy, paste here.',
  ],
};

function Status({ c }: { c: Conn | undefined }) {
  if (!c?.connected) return <span className="muted">Not connected</span>;
  return <span className="muted">Connected{c.label ? ` as ${c.label}` : ''}{c.last_ok_at ? ` · last worked ${ago(c.last_ok_at)}` : ''}</span>;
}

function TokenCard({ kind, name, c, reload }: { kind: 'figma' | 'github'; name: string; c: Conn | undefined; reload: () => void }) {
  const say = useToast();
  const [round, setRound] = useState(0); // a fresh form after saving, so the key never stays on screen
  const [removing, setRemoving] = useState(false);
  return (
    <section className="card stack" aria-labelledby={`c-${kind}`}>
      <header className="row" style={{ justifyContent: 'space-between' }}>
        <h2 id={`c-${kind}`}>{name}</h2>
        {c?.connected ? <span className="pill" style={color('#4ec26a')}>On</span> : <span className="pill">Off</span>}
      </header>
      <Status c={c} />
      {c?.last_error && <p className="muted" style={{ color: '#e07a6a' }}>{c.last_error}</p>}
      <Form key={round} submit="Save" onSubmit={async (f) => {
        const r = await api<{ label: string | null }>('PUT', `/settings/connections/${kind}`, { token: f.token });
        say(`${name} connected${r.label ? ` as ${r.label}` : ''}`);
        setRound((n) => n + 1); reload();
      }}>
        <label className="field"><span>Paste your {name} key</span><input name="token" type="password" required maxLength={500} autoComplete="off" spellCheck={false} /></label>
      </Form>
      {c?.connected && <div><button className="btn small danger" onClick={() => setRemoving(true)}>Remove</button></div>}
      <ol className="muted" style={{ margin: 0, paddingLeft: 20, display: 'grid', gap: 4 }}>{STEPS[kind].map((s) => <li key={s}>{s}</li>)}</ol>
      {removing && (
        <Dialog title={`Remove ${name}`} onClose={() => setRemoving(false)}>
          <Form submit="Remove" onSubmit={async () => { await api('DELETE', `/settings/connections/${kind}`); say(`${name} removed`); setRemoving(false); reload(); }}>
            <p>The saved key is deleted. Client pages stop showing {name} until you connect it again.</p>
          </Form>
        </Dialog>
      )}
    </section>
  );
}

export default function Connections() {
  const load = useLoad<Data>('/settings/connections');
  return (
    <Loaded data={load.data} error={load.error} retry={load.reload}>{({ items, drive_share_with }) => {
      const by = (k: Kind) => items.find((i) => i.kind === k);
      const drive = by('drive');
      return (
        <>
          <p className="muted">Connect our tools so each client page can show their work. We only ever read. Keys are never shown again after you save them.</p>
          <TokenCard kind="figma" name="Figma" c={by('figma')} reload={load.reload} />
          <TokenCard kind="github" name="GitHub" c={by('github')} reload={load.reload} />
          <section className="card stack" aria-labelledby="c-drive">
            <h2 id="c-drive">Google Drive</h2>
            {drive_share_with ? (
              <>
                <p>Share each client’s Drive folder with this address as Viewer:</p>
                <CopyBox value={drive_share_with} label="Address" />
                <span className="muted">{drive?.last_ok_at ? `Last worked ${ago(drive.last_ok_at)}` : 'Not used yet'}</span>
                {drive?.last_error && <p className="muted" style={{ color: '#e07a6a' }}>{drive.last_error}</p>}
              </>
            ) : <p className="muted">Not set up yet. AI Advanced Gen sets this up for you.</p>}
          </section>
        </>
      );
    }}</Loaded>
  );
}
