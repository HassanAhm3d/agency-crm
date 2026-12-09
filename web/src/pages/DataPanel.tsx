// Shown to owners inside Settings.
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ApiError, dealershipHeader, useMe } from '../api';
import { useToast } from '../ui/kit';

/** Saves a file, or throws with a message fit to show (a plain link would open the error as a page). */
async function download(path: string) {
  let res: Response, blob: Blob;
  try { res = await fetch(`/api${path}`, { headers: dealershipHeader() }); blob = await res.blob(); } catch { throw new ApiError(0, 'offline', 'Could not reach the server. Check your connection.'); }
  if (!res.ok) {
    const e = await blob.text().then(JSON.parse).catch(() => null);
    if (res.status === 401) window.dispatchEvent(new Event('signed-out'));
    throw new ApiError(res.status, e?.error ?? 'error', e?.message ?? 'The download did not work. Please try again.');
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? 'download';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
  return a.download;
}

function Download({ path, title, button, children }: { path: string; title: string; button: string; children: string }) {
  const say = useToast();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const go = async () => {
    setBusy(true); setError(null);
    try { say(`Saved ${await download(path)}`); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <div className="stack">
      <b>{title}</b>
      <p className="muted">{children}</p>
      {error && <p className="error" role="alert">{error}</p>}
      <div><button type="button" className="btn" onClick={go} disabled={busy}>{busy ? 'Preparing the file…' : button}</button></div>
    </div>
  );
}

export default function DataPanel() {
  const { can } = useMe();
  if (!can('owner')) return null;
  return (
    <section className="card stack" aria-labelledby="data-title" style={{ gap: 22 }}>
      <div className="stack" style={{ gap: 4 }}>
        <h2 id="data-title">Your data</h2>
        <p className="muted">It belongs to your business. Every download and every erasure is written in your log, with who did it.</p>
      </div>
      <Download path="/data/contacts.csv" title="Contacts as a spreadsheet" button="Download contacts">
        One row per client, archived ones included: name, email, phone, address, map pin, where they came from and who looks after them. Opens in Excel or Google Sheets.
      </Download>
      <Download path="/data/everything.json" title="Everything in one file" button="Download everything">
        Clients, deals, notes, tasks, work, inquiries, consent records and your log. It's a JSON file, made for moving to another system rather than for reading.
      </Download>
      <p className="muted">These files hold your clients' personal details. Keep them somewhere private, and delete them when you are done.</p>
      <div className="stack">
        <b>When one client asks about their data</b>
        <p className="muted">Open them in <Link to="/contacts">Contacts</Link>. Managers and owners can download everything held about that person, to give to them.</p>
        <p className="muted">Owners can also erase them. That can't be undone. Their name, contact details, address, map pin, notes, tasks, work list, messages and consent records go, and any open deal comes off the board. Dates, sources and deal values stay in your reports, with nothing that says who it was.</p>
        <p className="muted">Backups keep erased data for up to 35 days, then it's gone from there too. Files you downloaded earlier don't change, so delete the person from those yourself. Their do-not-contact choice is erased as well: take them off any list you might import again.</p>
      </div>
    </section>
  );
}
