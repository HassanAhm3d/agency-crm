/*
 * What the client's website looks like: a laptop-sized picture with the phone
 * picture in front of it. Taken by a background job, so after "Refresh" we
 * check back every few seconds until it is done.
 */
import { useEffect, useRef, useState } from 'react';
import { ago, api, useLoad, useMe } from '../api';
import { useToast } from '../ui/kit';
import { isLink, linkLabel } from './links';
import css from './clients.module.css';

type Shot = { id: string; url: string; view: 'wide' | 'phone'; taken_at: string | null; error: string | null; tries: number; waiting: boolean; has_image: boolean };
type List = { on: boolean; urls: string[]; pictures: Shot[] };
const STOP_AFTER = 3 * 60_000;

export default function Pictures({ contactId, website, may }: { contactId: string; website: string | null; may: boolean }) {
  const me = useMe(), say = useToast();
  const { data, reload } = useLoad<List>(`/pictures/contacts/${contactId}`);
  const [polling, setPolling] = useState<number | null>(null), [busy, setBusy] = useState(false);
  const waiting = !!data?.pictures.some((p) => p.waiting);
  const reloadRef = useRef(reload); reloadRef.current = reload;

  useEffect(() => { // while something is waiting, or just after Refresh, look again
    if (!polling && !waiting) return;
    const t = setInterval(() => { if (polling && Date.now() - polling > STOP_AFTER) setPolling(null); else reloadRef.current(); }, 10_000);
    return () => clearInterval(t);
  }, [polling, waiting]);
  useEffect(() => { if (polling && data && !waiting && Date.now() - polling > 12_000) setPolling(null); }, [data, waiting, polling]);

  if (!data?.on || !data.urls.length) return null;
  const url = website && data.urls.includes(website) ? website : data.urls[0]!;
  const wide = data.pictures.find((p) => p.url === url && p.view === 'wide'), phone = data.pictures.find((p) => p.url === url && p.view === 'phone');
  const src = (p: Shot | undefined) => (p?.has_image ? `/api/pictures/${p.id}/image?dealership=${me.tenant.id}&v=${encodeURIComponent(p.taken_at ?? '')}` : null);
  const sees = src(wide), phoneSrc = src(phone), host = isLink(url) ? linkLabel(url) : url;
  const wait = !!(wide?.waiting || phone?.waiting) || (!!polling && !sees);
  const error = !sees && (wide?.error || phone?.error);
  const text = wait ? 'Taking the picture…' : sees && wide?.taken_at ? `Taken ${ago(wide.taken_at)}` : error ? error : 'No picture yet';
  const refresh = async () => {
    setBusy(true);
    try { await api('POST', `/pictures/contacts/${contactId}/refresh`); say('Taking a new picture. This takes a minute or two.'); setPolling(Date.now()); reload(); }
    catch (e) { say((e as Error).message, true); } finally { setBusy(false); }
  };
  const frame = (s: string | null, cls: string, alt: string) => s ? <img className={cls} src={s} alt={alt} loading="lazy" /> : <span className={`${cls} ${css.blank}`} />;
  return (
    <section className={css.pictures} aria-label="Picture of their website">
      <a className={css.shots} href={isLink(url) ? url : undefined} target="_blank" rel="noopener noreferrer" aria-label={`Open ${host}`}>
        {frame(sees, css.wide!, `Picture of ${host}`)}
        {(phoneSrc || !sees) && frame(phoneSrc, css.phone!, `Phone picture of ${host}`)}
      </a>
      <div className={css.caption}>
        <span className={error && !wait ? 'error' : 'muted'} role="status">{text}</span>
        {may && <button className="btn small" disabled={busy || wait} onClick={() => void refresh()}>Refresh picture</button>}
      </div>
    </section>
  );
}
