import { useState } from 'react';
import { api, stageColor, useLoad, useMe, type Stage } from '../../api';
import { Dialog, Field, Form, Icon, Loaded, color, useToast } from '../../ui/kit';
import { count, focusFirst, useAct } from './parts';

// Canada first, then the US; the rest of the world below them.
const COMMON: [string, string][] = [
  ['America/Toronto', 'Eastern (Toronto, New York)'], ['America/Winnipeg', 'Central (Winnipeg, Chicago)'], ['America/Regina', 'Saskatchewan'], ['America/Edmonton', 'Mountain (Edmonton, Calgary, Denver)'],
  ['America/Vancouver', 'Pacific (Vancouver, Los Angeles)'], ['America/Halifax', 'Atlantic (Halifax)'], ['America/St_Johns', 'Newfoundland'], ['America/Phoenix', 'Arizona'], ['America/Anchorage', 'Alaska'], ['Pacific/Honolulu', 'Hawaii'],
];
const common = new Set(COMMON.map(([z]) => z));
const others = () => Intl.supportedValuesOf('timeZone').filter((z) => !common.has(z));

export function Details() {
  const { tenant, cities, reloadMe } = useMe(), say = useToast();
  const [rest] = useState(others);
  return (
    <section className="card" aria-labelledby="details-title">
      <Form submit="Save details" onSubmit={async (f) => {
        await api('PATCH', '/settings/dealership', { name: f.name, city: f.city || null, timezone: f.timezone, mailing_address: f.mailing_address || null });
        reloadMe(); say('Details saved');
      }}>
        <h2 id="details-title">Your business</h2>
        <Field label="Name"><input name="name" defaultValue={tenant.name} required maxLength={100} autoComplete="organization" /></Field>
        <div className="cols">
          <Field label="City"><select name="city" defaultValue={tenant.city ?? ''}><option value="">Not set</option>{cities.map(([c, r]) => <option key={c} value={c}>{c}, {r}</option>)}</select></Field>
          <Field label="Timezone">
            <select name="timezone" defaultValue={tenant.timezone}>
              <optgroup label="Canada and US">{COMMON.map(([z, label]) => <option key={z} value={z}>{label}</option>)}</optgroup>
              <optgroup label="Everywhere else">{!common.has(tenant.timezone) && !rest.includes(tenant.timezone) && <option>{tenant.timezone}</option>}{rest.map((z) => <option key={z} value={z}>{z.replace(/_/g, ' ')}</option>)}</optgroup>
            </select>
          </Field>
        </div>
        <p className="muted">The timezone decides what counts as today, this week and this month in tasks and reports.</p>
        <Field label="Mailing address"><textarea name="mailing_address" defaultValue={tenant.mailing_address ?? ''} maxLength={300} autoComplete="street-address" /></Field>
        <p className="muted">Canadian law asks for it on marketing emails, so it will be needed when sending from the app arrives.</p>
      </Form>
    </section>
  );
}

type Row = Stage & { deals: number };
const KIND: Record<Stage['kind'], string> = { open: 'In progress', won: 'Won', lost: 'Lost' };
const deals = (n: number) => count(n, 'deal');

export function Stages() {
  const load = useLoad<{ stages: Row[] }>('/settings/stages');
  return (
    <section className="card stack" aria-labelledby="stages-title">
      <h2 id="stages-title">Pipeline stages</h2>
      <p className="muted">The columns on your board, in order. New leads start in the first stage marked in progress.</p>
      <Loaded data={load.data} error={load.error} retry={load.reload}>{(d) => <StageList stages={d.stages} reload={load.reload} />}</Loaded>
    </section>
  );
}

function StageList({ stages, reload }: { stages: Row[]; reload: () => void }) {
  const me = useMe(), say = useToast(), act = useAct();
  const [open, setOpen] = useState<{ what: 'add' } | { what: 'rename' | 'archive'; id: string } | null>(null);
  const close = () => setOpen(null);
  const done = (text: string) => { say(text); reload(); me.reloadMe(); close(); };
  const s = open && open.what !== 'add' ? stages.find((x) => x.id === open.id) : undefined;
  const move = (i: number, by: number) => act.run(async () => {
    const ids = stages.map((x) => x.id), [id] = ids.splice(i, 1);
    ids.splice(i + by, 0, id!);
    await api('POST', '/settings/stages/order', { ids });
    reload(); me.reloadMe();
    return `${stages[i]!.name} is now number ${i + by + 1}`;
  });
  const targets = s ? stages.filter((x) => x.kind === s.kind && x.id !== s.id) : [];
  return (
    <>
      <ol style={{ listStyle: 'none', margin: 0, padding: 0 }}>
        {stages.map((x, i) => (
          <li key={x.id} className="row" style={{ padding: '10px 0', borderTop: '1px solid var(--line)' }}>
            <span className="row" style={{ gap: 4 }}>
              <button className="btn small" style={square} disabled={act.busy || i === 0} onClick={() => move(i, -1)} aria-label={`Move ${x.name} up`}><span style={up}><Icon name="back" /></span></button>
              <button className="btn small" style={square} disabled={act.busy || i === stages.length - 1} onClick={() => move(i, 1)} aria-label={`Move ${x.name} down`}><span style={down}><Icon name="back" /></span></button>
            </span>
            <div className="row" style={{ flex: '1 1 160px', minWidth: 0, flexWrap: 'nowrap' }}>
              <span className="dot" style={color(stageColor({ ...x, position: i }))} />
              <div style={{ minWidth: 0 }}><b style={{ color: 'var(--text)', overflowWrap: 'anywhere' }}>{x.name}</b><div className="muted">{KIND[x.kind]} · {deals(x.deals)}</div></div>
            </div>
            <button className="btn small" onClick={() => setOpen({ what: 'rename', id: x.id })} aria-label={`Rename ${x.name}`}>Rename</button>
            <button className="btn small" onClick={() => setOpen({ what: 'archive', id: x.id })} aria-label={`Archive ${x.name}`}>Archive</button>
          </li>
        ))}
      </ol>
      <div><button className="btn" onClick={() => setOpen({ what: 'add' })}><Icon name="plus" />Add a stage</button></div>

      {open?.what === 'add' && (
        <Dialog title="Add a stage" onClose={close}>
          <Form submit="Add stage" onSubmit={async (f) => { await api('POST', '/settings/stages', f); done(`${f.name!.trim()} added`); }}>
            <Field label="Name"><input name="name" required maxLength={40} ref={focusFirst} autoComplete="off" /></Field>
            <Field label="Deals in this stage are"><select name="kind">{(['open', 'won', 'lost'] as const).map((k) => <option key={k} value={k}>{KIND[k]}</option>)}</select></Field>
            <p className="muted">This can’t be changed later, because your reports count sales by it.</p>
          </Form>
        </Dialog>
      )}
      {open?.what === 'rename' && s && (
        <Dialog title={`Rename ${s.name}`} onClose={close}>
          <Form submit="Save name" onSubmit={async (f) => { await api('PATCH', `/settings/stages/${s.id}`, { name: f.name }); done('Stage renamed'); }}>
            <Field label="Name"><input name="name" defaultValue={s.name} required maxLength={40} ref={focusFirst} autoComplete="off" /></Field>
          </Form>
        </Dialog>
      )}
      {open?.what === 'archive' && s && (
        <Dialog title={`Archive ${s.name}`} onClose={close}>
          {targets.length === 0 ? <><p>This is your only “{KIND[s.kind].toLowerCase()}” stage, and a pipeline needs at least one. Add another first, then archive this one.</p><div><button className="btn" onClick={close}>OK</button></div></> : (
            <Form submit={s.deals ? `Move ${deals(s.deals)} and archive` : 'Archive stage'} onSubmit={async (f) => {
              const r = await api<{ moved: number }>('POST', `/settings/stages/${s.id}/archive`, { move_to: f.move_to || null });
              done(r.moved ? `${s.name} archived, ${deals(r.moved)} moved` : `${s.name} archived`);
            }}>
              <p>It leaves the board for good. Past history and reports keep it.</p>
              {s.deals > 0 && <Field label={`Move its ${deals(s.deals)} to`}><select name="move_to" required defaultValue=""><option value="" disabled>Choose a stage</option>{targets.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></Field>}
            </Form>
          )}
        </Dialog>
      )}
    </>
  );
}
const square = { padding: '0 10px' } as const;
const up = { display: 'grid', transform: 'rotate(90deg)' } as const;
const down = { display: 'grid', transform: 'rotate(-90deg)' } as const;
