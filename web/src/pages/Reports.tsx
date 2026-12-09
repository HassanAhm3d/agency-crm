import { useState, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { SOURCE_LABEL, money, stageColor, useLoad, useMe } from '../api';
import { Avatar, Empty, Field, Form, Loaded } from '../ui/kit';
import { dayOf } from './work/time';
import css from './work/work.module.css';

type Source = { source: string; inquiries: number; customers: number; won: number; won_value_cents: number };
type Reply = {
  inquiries: number; answered: number; median_minutes: number | null; had_15: number; within_15: number; had_60: number; within_60: number;
  took_15: number; took_60: number; took_day: number; took_longer: number; waiting: number; archived_unanswered: number;
  waiting_hour: number; waiting_day: number; waiting_longer: number; oldest_waiting_at: string | null;
};
type Closed = { won: number; lost: number; won_value_cents: number; days_to_close: number | null; lost_reasons: { reason: string | null; deals: number }[] };
type Part = { sources: Source[]; customers: number; reply: Reply; closed: Closed };
type Person = { user_id: string | null; answered: number; median_minutes: number | null; won: number; won_value_cents: number; open_deals: number };
type Data = {
  period: { key: string; from: string; to: string; days: number; previous_from: string; previous_to: string; so_far: boolean };
  current: Part; previous: Part; people: Person[]; everyone: boolean;
  pipeline: { stage_id: string; name: string; kind: 'open'; position: number; deals: number; value_cents: number; stale: number }[];
};

const PERIODS: [string, string][] = [['last_30', 'Last 30 days'], ['this_month', 'This month'], ['last_month', 'Last month'], ['last_90', 'Last 90 days'], ['custom', 'Pick dates']];
/** Below this many, a percentage says more than the numbers do, so only the counts are shown. */
const ENOUGH = 10;
const many = (n: number, one: string, more = `${one}s`) => `${n} ${n === 1 ? one : more}`;
const inquiries = (n: number) => many(n, 'inquiry', 'inquiries');
const share = (n: number, of: number): { value: string; of: string } => (of === 0 ? { value: '–', of: 'none yet' } : of < ENOUGH ? { value: `${n} of ${of}`, of: 'too few for a percentage' } : { value: `${Math.round((n / of) * 100)}%`, of: `${n} of ${of}` });
const shareText = (n: number, of: number) => { const s = share(n, of); return of < ENOUGH ? (of ? s.value : 'none') : `${s.value} (${s.of})`; };
function lasted(minutes: number | null) {
  if (minutes === null) return '–';
  if (minutes < 1) return 'under 1 min';
  const m = Math.round(minutes);
  if (m < 60) return `${m} min`;
  if (m < 1440) return m % 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m / 60} h`;
  return many(Number((m / 1440).toFixed(1)), 'day');
}
const days = (n: number | null) => (n === null ? '–' : n < 1 ? 'under a day' : many(Number(n.toFixed(n < 10 ? 1 : 0)), 'day'));
const date = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-CA', { timeZone: 'UTC', month: 'short', day: 'numeric', year: 'numeric' });
const range = (a: string, b: string) => (a === b ? date(a) : `${date(a)} to ${date(b)}`);

export default function Reports() {
  const me = useMe();
  const [params, setParams] = useSearchParams();
  const key = PERIODS.some(([k]) => k === params.get('period')) ? params.get('period')! : 'last_30';
  const from = params.get('from') ?? '', to = params.get('to') ?? '';
  const [picking, setPicking] = useState(false);
  const custom = key === 'custom';
  const path = custom ? (from && to ? `/reports?${new URLSearchParams({ period: key, from, to })}` : null) : `/reports?period=${key}`;
  const { data, error, reload } = useLoad<Data>(path);
  const today = dayOf(new Date(), me.tenant.timezone);
  const open = picking || custom;
  return (
    <>
      <div className="stack">
        <div className={css.chips} role="group" aria-label="Period">
          {PERIODS.map(([k, name]) => <button key={k} className={css.chip} aria-pressed={k === 'custom' ? open : !open && key === k} onClick={() => { if (k === 'custom') setPicking(true); else { setPicking(false); setParams({ period: k }, { replace: true }); } }}>{name}</button>)}
        </div>
        {open && (
          <Form submit="Show these dates" onSubmit={async (f) => {
            if (f.from! > f.to!) throw new Error('The first day has to come before the last day.');
            setParams({ period: 'custom', from: f.from!, to: f.to! }, { replace: true });
          }}>
            <div className={css.two} style={{ maxWidth: 420 }}>
              <Field label="First day"><input name="from" type="date" required min="2000-01-01" max={today} defaultValue={from || data?.period.from} /></Field>
              <Field label="Last day"><input name="to" type="date" required min="2000-01-01" max={today} defaultValue={to || today} /></Field>
            </div>
          </Form>
        )}
      </div>
      {path ? <Loaded data={data} error={error} retry={reload}>{(d) => <Pages d={d} />}</Loaded> : <Empty title="Pick a first and last day" />}
    </>
  );
}

const Report = ({ title, means, wide, children }: { title: string; means: ReactNode; wide?: boolean; children: ReactNode }) => (
  <section className={`card ${css.report} ${wide ? css.wide : ''}`} aria-label={title}><div><h2>{title}</h2><details className={css.means}><summary>How this is counted</summary><p>{means}</p></details></div>{children}</section>
);
const Figures = ({ children }: { children: ReactNode }) => <dl className={css.figures}>{children}</dl>;
const Figure = ({ label, value, note, before }: { label: string; value: ReactNode; note?: string; before?: string }) => (
  <div><dt>{label}</dt><dd><b className="num">{value}</b>{note && <span>{note}</span>}{before !== undefined && <span>Before: {before}</span>}</dd></div>
);

/** Bars on a shared scale. Every value is written out, so the bar itself is hidden from screen readers. */
function Bars({ rows }: { rows: { key: string; name: string; value: number; text: string; note?: string; fill?: string }[] }) {
  const max = Math.max(...rows.map((r) => r.value), 1);
  return (
    <ul className={css.bars}>
      {rows.map((r) => (
        <li key={r.key}>
          <div className={css.top}><b>{r.name}</b><span className="num">{r.text}</span></div>
          <svg className={css.track} aria-hidden="true">
            <rect width="100%" height="10" rx="4" fill="rgba(255,255,255,.05)" />
            {r.value > 0 && <rect width={`${Math.max((r.value / max) * 100, 1)}%`} height="10" rx="4" fill={r.fill ?? '#3b6ef5'} />}
          </svg>
          {r.note && <small className="num">{r.note}</small>}
        </li>
      ))}
    </ul>
  );
}

function Pages({ d }: { d: Data }) {
  const me = useMe();
  const { current: now, previous: was, period: p } = d;
  const q = now.reply, w = was.reply, c = now.closed, l = was.closed;
  const total = (s: Source[], k: 'inquiries' | 'won' | 'won_value_cents') => s.reduce((n, x) => n + x[k], 0);
  const gone = was.sources.filter((s) => !now.sources.some((x) => x.source === s.source)).map((s) => ({ ...s, inquiries: 0, customers: 0, won: 0, won_value_cents: 0 }));
  const openDeals = d.pipeline.reduce((n, s) => n + s.deals, 0), openValue = d.pipeline.reduce((n, s) => n + s.value_cents, 0), stale = d.pipeline.reduce((n, s) => n + s.stale, 0);
  const oldest = q.oldest_waiting_at ? (Date.now() - Date.parse(q.oldest_waiting_at)) / 60000 : null;
  const reasons = c.lost_reasons.slice(0, 7), rest = c.lost_reasons.slice(7).reduce((n, x) => n + x.deals, 0);
  return (
    <>
      <p className="muted"><b style={{ color: 'var(--text)' }}>{range(p.from, p.to)}</b>{p.so_far && ', up to now'}. "Before" is the {p.days === 1 ? 'day' : `${p.days} days`} right before: {range(p.previous_from, p.previous_to)}{p.so_far && ', up to the same time of day'}.</p>
      <div className={css.grid}>
        <Report title="New inquiries by source" means={'Every time a client contacted you in this period; someone who wrote twice counts twice. Imported lists do not count. "Won" means the deal from that inquiry is won as of today, whenever it closed. Each sale counts once, for the client\'s first inquiry about it.'}>
          <Figures>
            <Figure label="Inquiries" value={total(now.sources, 'inquiries')} note={`from ${many(now.customers, 'client')}`} before={String(total(was.sources, 'inquiries'))} />
            <Figure label="Won from them" value={total(now.sources, 'won')} before={String(total(was.sources, 'won'))} />
            <Figure label="Value won" value={money(total(now.sources, 'won_value_cents'))} before={money(total(was.sources, 'won_value_cents'))} />
          </Figures>
          {now.sources.length + gone.length === 0 ? <p className="muted">No inquiries in either period.</p> : (
            <Bars rows={[...now.sources, ...gone].map((s) => ({
              key: s.source, name: SOURCE_LABEL[s.source] ?? s.source, value: s.inquiries, text: inquiries(s.inquiries),
              note: `${s.won ? `${s.won} won, ${money(s.won_value_cents)}` : 'None won yet'}. Before: ${was.sources.find((x) => x.source === s.source)?.inquiries ?? 0}`,
            }))} />
          )}
        </Report>

        <Report title="Reply speed" means="Counts the same inquiries. The clock runs from the moment one arrives to the first call, text, email or visit logged after it, nights and weekends included. The typical time is the middle one: half were faster, half slower. Unanswered inquiries are not in it.">
          <Figures>
            <Figure label="Typical reply time" value={lasted(q.median_minutes)} note={q.answered ? `across ${q.answered} answered` : 'none answered yet'} before={w.answered ? lasted(w.median_minutes) : 'none'} />
            <Figure label="Answered within 15 min" value={share(q.within_15, q.had_15).value} note={share(q.within_15, q.had_15).of} before={shareText(w.within_15, w.had_15)} />
            <Figure label="Answered within 1 hour" value={share(q.within_60, q.had_60).value} note={share(q.within_60, q.had_60).of} before={shareText(w.within_60, w.had_60)} />
            <Figure label="Still unanswered" value={q.waiting} note={oldest === null ? 'nobody is waiting' : `longest wait ${lasted(oldest)}`} before={String(w.waiting)} />
          </Figures>
          {q.inquiries === 0 ? <p className="muted">No inquiries in this period.</p> : (
            <Bars rows={[
              { key: 'a', name: 'Within 15 min', value: q.took_15, text: String(q.took_15) },
              { key: 'b', name: '15 min to 1 hour', value: q.took_60, text: String(q.took_60) },
              { key: 'c', name: '1 to 24 hours', value: q.took_day, text: String(q.took_day) },
              { key: 'd', name: 'Over 24 hours', value: q.took_longer, text: String(q.took_longer) },
              { key: 'e', name: 'Not answered yet', value: q.waiting, text: String(q.waiting), fill: '#f2a33c', note: q.waiting ? `Waiting under 1 hour: ${q.waiting_hour}. 1 to 24 hours: ${q.waiting_day}. Over 24 hours: ${q.waiting_longer}.` : undefined },
            ]} />
          )}
          <p className={css.means}>The 15 minute and 1 hour shares leave out inquiries that arrived more recently than that.{q.archived_unanswered > 0 && ` ${q.archived_unanswered} more never got a reply, but the client has been archived.`}</p>
          {q.waiting > 0 && <div><Link className="btn" to="/contacts?filter=waiting">See everyone waiting for a reply</Link></div>}
        </Report>

        <Report title="Pipeline now" means="Open deals at this moment, whatever period is picked. Stale means nobody has logged a call, text, email or visit for 5 days or more.">
          <Figures>
            <Figure label="Open deals" value={openDeals} />
            <Figure label="Value" value={money(openValue)} />
            <Figure label="Stale" value={stale} note={openDeals ? `of ${openDeals}` : undefined} />
          </Figures>
          {openDeals === 0 ? <p className="muted">No open deals.</p>
            : <Bars rows={d.pipeline.map((s) => ({ key: s.stage_id, name: s.name, value: s.value_cents, text: money(s.value_cents), note: `${many(s.deals, 'deal')}${s.stale ? `, ${s.stale} stale` : ''}`, fill: stageColor(s) }))} />}
        </Report>

        <Report title="Win rate" means="Deals closed in this period, by where they stand today: won ÷ (won + lost). A deal that was reopened is not counted until it closes again. Days to win runs from opening the deal to closing it, for sold deals only.">
          <Figures>
            <Figure label="Win rate" value={share(c.won, c.won + c.lost).value} note={share(c.won, c.won + c.lost).of} before={shareText(l.won, l.won + l.lost)} />
            <Figure label="Value won" value={money(c.won_value_cents)} before={money(l.won_value_cents)} />
            <Figure label="Average days to win" value={days(c.days_to_close)} note={c.won ? `across ${many(c.won, 'deal')}` : 'none won yet'} before={l.won ? days(l.days_to_close) : 'none'} />
          </Figures>
          {c.won + c.lost === 0 ? <p className="muted">No deals closed in this period.</p> : (
            <Bars rows={[
              { key: 'w', name: 'Won', value: c.won, text: many(c.won, 'deal'), fill: '#4ec26a' },
              { key: 'l', name: 'Lost', value: c.lost, text: many(c.lost, 'deal'), fill: '#e0576b' },
            ]} />
          )}
          {c.lost > 0 && <><h3>Why deals were lost</h3><Bars rows={[...reasons.map((x) => ({ key: x.reason ?? '', name: x.reason ?? 'No reason given', value: x.deals, text: many(x.deals, 'deal'), fill: '#8b93a7' })), ...(rest ? [{ key: '…', name: 'Other reasons', value: rest, text: many(rest, 'deal'), fill: '#8b93a7' }] : [])]} /></>}
        </Report>

        <Report wide title={d.everyone ? 'Per person' : 'Your results'} means="Inquiries answered: those from this period where this person replied first. Deals won: closed in this period and assigned to them. Open deals: assigned to them right now.">
          <table className={`table num ${css.people}`}>
            <thead><tr><th scope="col">Person</th><th scope="col">Inquiries answered</th><th scope="col">Typical reply time</th><th scope="col">Deals won</th><th scope="col">Value won</th><th scope="col">Open deals</th></tr></thead>
            <tbody>
              {d.people.map((x) => {
                const name = x.user_id ? me.nameOf(x.user_id) : 'No one named';
                return (
                  <tr key={x.user_id ?? 'none'}>
                    <td><span>{x.user_id && <Avatar id={x.user_id} name={name} />}{name}</span></td>
                    <td data-label="Inquiries answered">{x.answered}</td>
                    <td data-label="Typical reply time">{lasted(x.median_minutes)}</td>
                    <td data-label="Deals won">{x.won}</td>
                    <td data-label="Value won">{money(x.won_value_cents)}</td>
                    <td data-label="Open deals">{x.open_deals}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </Report>
      </div>
    </>
  );
}
