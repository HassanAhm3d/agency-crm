import { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { SOURCE_LABEL, ago, money, phoneText, stageColor, useLoad, useMe } from '../api';
import { Dialog, Empty, Icon, Loaded, color } from '../ui/kit';
import Duplicates from './contacts/Duplicates';
import Import from './contacts/Import';
import { NewCustomerForm, useSettled, type Contact } from './contacts/parts';
import css from './contacts/contacts.module.css';

type Row = Contact & { waiting_since: string | null; deal_title: string | null; value_cents: number | null; stage_id: string | null };
type Page = { contacts: Row[]; total: number; page: number; page_size: number };
const FILTERS = [['', 'Everyone'], ['waiting', 'Waiting for a reply'], ['mine', 'Mine'], ['unassigned', 'Unassigned'], ['archived', 'Archived']] as const;

export default function Contacts() {
  const me = useMe(), go = useNavigate();
  const [url, setUrl] = useSearchParams();
  const view = me.can('manager') ? url.get('view') : null;
  const filter = FILTERS.some(([k]) => k === url.get('filter')) ? url.get('filter')! : '';
  const page = Math.max(1, Number(url.get('page')) || 1), q = url.get('q') ?? '';
  const [text, setText] = useState(q), term = useSettled(text.trim());
  const [adding, setAdding] = useState(false);
  const change = (o: Record<string, string>, replace = false) => setUrl((u) => { const n = new URLSearchParams(u); n.delete('page'); for (const [k, v] of Object.entries(o)) if (v) n.set(k, v); else n.delete(k); return n; }, { replace });
  useEffect(() => { if (term !== q) change({ q: term }, true); }, [term]);
  const list = useLoad<Page>(view ? null : `/contacts?${new URLSearchParams({ search: q, filter, page: String(page) })}`);
  const back = () => { setUrl({}); list.reload(); };

  if (view === 'import') return <Import back={back} />;
  if (view === 'duplicates') return <Duplicates back={back} />;
  return (
    <>
      <div className={css.tools}>
        <input className={`input ${css.search}`} type="search" aria-label="Search clients" placeholder="Search name, company, phone or email" value={text} maxLength={100} onChange={(e) => setText(e.target.value)} />
        <div className={css.push}>
          {me.can('manager') && <button className="btn" onClick={() => setUrl({ view: 'duplicates' })}>Find duplicates</button>}
          {me.can('manager') && <button className="btn" onClick={() => setUrl({ view: 'import' })}>Import</button>}
          {me.can('rep') && <button className="btn primary" onClick={() => setAdding(true)}><Icon name="plus" />Add client</button>}
        </div>
      </div>
      <div className={css.chips} role="group" aria-label="Show">
        {FILTERS.map(([k, label]) => <button key={k} aria-pressed={k === filter} onClick={() => change({ filter: k })}>{label}</button>)}
      </div>
      <Loaded data={list.data} error={list.error} retry={list.reload}>{(d) => d.contacts.length === 0 ? <None q={q} filter={filter} page={page} clear={() => { setText(''); setUrl({}); }} add={me.can('rep') ? () => setAdding(true) : undefined} /> : (
        <>
          <section className="card" style={{ padding: 0, overflow: 'hidden' }} aria-label="Clients">
            <div className={css.headrow} aria-hidden="true"><span>Client</span><span>Contact</span><span>Deal</span><span>Looked after by</span><span>Last activity</span></div>
            <ul className={css.list}>
              {d.contacts.map((c) => {
                const stage = me.stages.find((s) => s.id === c.stage_id);
                const no = [c.dnc_email && 'email', c.dnc_sms && 'texts', c.dnc_phone && 'calls'].filter(Boolean);
                return (
                  <li key={c.id}><Link to={`/contacts/${c.id}`}>
                    <span><span className={css.name}>{c.name}</span>{c.company && <span className={`${css.sub} muted`}>{c.company}</span>}
                      <span className={css.marks}>
                        {c.waiting_since && <span className="pill" style={color('#f2a33c')}>Asked {ago(c.waiting_since)}, no reply yet</span>}
                        {no.length > 0 && <span className="pill" style={color('#ff9aa9')}>No {no.length === 3 ? 'contact' : no.join(' or ')}</span>}
                        {c.archived_at && <span className="pill">Archived</span>}
                        {!c.waiting_since && !no.length && !c.archived_at && !c.company && <span className="muted">{c.city ?? SOURCE_LABEL[c.source]}</span>}
                      </span>
                    </span>
                    <span><span className={`${css.sub} num`}>{phoneText(c.phone) || 'No phone'}</span><span className={`${css.sub} muted`}>{c.email ?? 'No email'}</span></span>
                    <span>{c.deal_title ? <><span className={css.sub}>{c.deal_title}</span><span className="row" style={{ gap: 7, fontSize: 13 }}><span className="dot" style={color(stageColor(stage))} /><span className="muted">{stage?.name}{!!c.value_cents && ` · ${money(c.value_cents)}`}</span></span></> : <span className="muted">No deal</span>}</span>
                    <span className={c.assigned_to ? '' : 'muted'}>{me.nameOf(c.assigned_to)}</span>
                    <span className="muted">{ago(c.last_activity_at)}</span>
                  </Link></li>
                );
              })}
            </ul>
          </section>
          <nav className={css.pager} aria-label="Pages">
            <span className="muted num" role="status">{d.total > d.page_size ? `${(d.page - 1) * d.page_size + 1} to ${Math.min(d.total, d.page * d.page_size)} of ${d.total}` : `${d.total} ${d.total === 1 ? 'client' : 'clients'}`}</span>
            {d.total > d.page_size && <span className="row">
              <button className="btn" disabled={page <= 1} onClick={() => change({ page: page === 2 ? '' : String(page - 1) })}>Previous</button>
              <button className="btn" disabled={page * d.page_size >= d.total} onClick={() => change({ page: String(page + 1) })}>Next</button>
            </span>}
          </nav>
        </>
      )}</Loaded>
      {adding && <Dialog title="Add a client" onClose={() => setAdding(false)}><NewCustomerForm onAdded={(r) => go(`/contacts/${r.contact.id}`)} /></Dialog>}
    </>
  );
}

function None({ q, filter, page, clear, add }: { q: string; filter: string; page: number; clear: () => void; add?: () => void }) {
  if (q || page > 1) return <Empty title="No client matches" action={<button className="btn" onClick={clear}>Show everyone</button>}>{q ? `Nothing found for “${q}”${filter ? ' in this list' : ''}. Try part of a name or the last digits of a phone number.` : 'There is nothing on this page.'}</Empty>;
  if (filter === 'waiting') return <Empty title="Everyone has been answered">New inquiries show up here until somebody logs a call, text, email or visit.</Empty>;
  if (filter === 'mine') return <Empty title="No clients are yours yet">Look under Unassigned and take one.</Empty>;
  if (filter === 'unassigned') return <Empty title="Every client has somebody" />;
  if (filter === 'archived') return <Empty title="Nothing archived" />;
  return <Empty title="No clients yet" action={add && <button className="btn primary" onClick={add}>Add client</button>}>Add your first one, or import a spreadsheet.</Empty>;
}
