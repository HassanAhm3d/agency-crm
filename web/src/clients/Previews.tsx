/*
 * Their work in our tools: Figma files, Google Drive folders and GitHub repos
 * linked on the client. The server fetches them in the background, so while
 * something is waiting we look again every few seconds.
 */
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ago, api, useLoad, useMe } from '../api';
import { useToast } from '../ui/kit';
import { isLink } from './links';
import css from './clients.module.css';

type Source = 'figma' | 'drive' | 'github';
type Entry = { name: string; url: string | null; updated_at: string | null; kind: string };
type Item = { id: string; source: Source; url: string; title: string | null; updated_at: string | null; summary: string | null; entries: Entry[]; has_image: boolean; fetched_at: string | null; error: string | null; waiting: boolean };
type List = { connected: Record<Source, boolean>; items: Item[] };
const GROUPS: { source: Source; head: string; tool: string }[] = [{ source: 'figma', head: 'Figma', tool: 'Figma' }, { source: 'drive', head: 'Google Drive', tool: 'Google Drive' }, { source: 'github', head: 'Code (GitHub)', tool: 'GitHub' }];
const TAG: Record<string, string> = { doc: 'Doc', sheet: 'Sheet', slide: 'Slides', pdf: 'PDF', image: 'Image', folder: 'Folder' };
const STOP_AFTER = 3 * 60_000;

function Out({ url, children }: { url: string | null; children: React.ReactNode }) {
  return isLink(url) ? <a href={url} target="_blank" rel="noopener noreferrer">{children}</a> : <>{children}</>;
}

export default function Previews({ contactId, may }: { contactId: string; may: boolean }) {
  const me = useMe(), say = useToast();
  const { data, reload } = useLoad<List>(`/previews/contacts/${contactId}`);
  const [polling, setPolling] = useState<number | null>(null), [busy, setBusy] = useState(false);
  const waiting = !!data?.items.some((i) => i.waiting && data.connected[i.source]);
  const reloadRef = useRef(reload); reloadRef.current = reload;

  useEffect(() => {
    if (!polling && !waiting) return;
    const t = setInterval(() => { if (polling && Date.now() - polling > STOP_AFTER) setPolling(null); else reloadRef.current(); }, 8_000);
    return () => clearInterval(t);
  }, [polling, waiting]);
  useEffect(() => { if (polling && data && !waiting && Date.now() - polling > 12_000) setPolling(null); }, [data, waiting, polling]);

  if (!data) return null;
  if (!data.items.length) return <p className="muted" style={{ fontSize: 13 }}>Add a Figma, Google Drive or GitHub link under Links to see it here.</p>;
  const owner = me.can('owner');
  const refresh = async () => {
    setBusy(true);
    try { await api('POST', `/previews/contacts/${contactId}/refresh`); say('Getting the latest. This takes a minute or so.'); setPolling(Date.now()); reload(); }
    catch (e) { say((e as Error).message, true); } finally { setBusy(false); }
  };
  const status = (i: Item) => !data.connected[i.source] ? null : i.waiting ? <span className="muted" role="status">Getting it…</span> : i.error ? <span className="muted">{i.error}</span> : null;
  return (
    <section className={css.previews} aria-label="Their work in our tools">
      <header>
        <h2>Their work in our tools</h2>
        {may && <button className="btn small" disabled={busy || waiting} onClick={() => void refresh()}>Refresh</button>}
      </header>
      {GROUPS.map((g) => {
        const items = data.items.filter((i) => i.source === g.source);
        if (!items.length) return null;
        return (
          <div key={g.source} className={css.tool}>
            <h3>{g.head}</h3>
            {!data.connected[g.source] && (
              <p className="muted">{owner
                ? <>Connect {g.tool} in <Link to="/settings/connections">Settings → Connections</Link></>
                : `Ask an owner to connect ${g.tool}`}</p>
            )}
            {items.map((i) => (
              <div key={i.id} className="stack" style={{ gap: 6 }}>
                {g.source === 'figma' && i.has_image && (
                  <Out url={i.url}><img className={css.thumb} loading="lazy" alt={`Picture of ${i.title ?? 'the Figma file'}`} src={`/api/previews/${i.id}/image?dealership=${me.tenant.id}&v=${encodeURIComponent(i.fetched_at ?? '')}`} /></Out>
                )}
                <b>{i.title ?? g.head}</b>
                {status(i)}
                {g.source === 'figma' && <span className={`muted ${css.meta}`}>{i.updated_at ? `Changed ${ago(i.updated_at)}` : ''}</span>}
                {g.source === 'github' && (
                  <>
                    {i.summary && <span className="muted">{i.summary}</span>}
                    {i.updated_at && <span className={`muted ${css.meta}`}>Last change {ago(i.updated_at)}</span>}
                  </>
                )}
                {g.source === 'drive' && i.updated_at && <span className={`muted ${css.meta}`}>Changed {ago(i.updated_at)}</span>}
                {g.source !== 'figma' && i.entries.length > 0 && (
                  <ul className={css.files}>
                    {i.entries.slice(0, g.source === 'drive' ? 8 : 5).map((e, n) => (
                      <li key={n}>
                        {g.source === 'drive' && <span className={css.tag}>{TAG[e.kind] ?? 'File'}</span>}
                        <Out url={e.url}>{e.name}</Out>
                        {e.updated_at && g.source === 'drive' && <span className={css.when}>changed {ago(e.updated_at)}</span>}
                      </li>
                    ))}
                  </ul>
                )}
                {isLink(i.url) && <div><a href={i.url} target="_blank" rel="noopener noreferrer">{g.source === 'figma' ? 'Open in Figma' : g.source === 'drive' ? 'Open folder' : 'Open on GitHub'}</a></div>}
              </div>
            ))}
          </div>
        );
      })}
    </section>
  );
}
