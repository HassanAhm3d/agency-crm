import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { inOrder } from '../../../server/services';
import { api, money, shortMoney, stageColor, useLoad, useMe } from '../api';
import { spread, type Pin } from '../globe/spread';
import type { Place } from '../globe/Globe';
import WorkPanel from '../work/WorkPanel';
import { Field, Form, Icon, Loaded, Stat, color, useToast } from '../ui/kit';

const Globe = lazy(() => import('../globe/Globe')); // the 3D and map libraries only load here
const CityMap = lazy(() => import('../globe/CityMap'));
/** Always one tap away, clients there or not. */
const TABS = ['Toronto', 'Chicago'];
type Point = {
  id: string; name: string; company: string | null; services: string[]; city: string | null; lat: number | null; lng: number | null; address: string | null; pin_lat: number | null; pin_lng: number | null;
  interest: string | null; assigned_to: string | null; stage: string | null; kind: string | null; position: number | null; value_cents: number;
};
type Spot = { lat: number; lng: number };
type Area = Spot & { name: string; cities: string[]; zoom: number };
type Data = { points: Point[]; numbers: { open_deals: number; open_value: number; waiting: number; overdue: number; won_month: number } };

export default function Home() {
  const { data, error, reload } = useLoad<Data>('/home');
  return <Loaded data={data} error={error} retry={reload}>{(d) => <World {...d} reload={reload} />}</Loaded>;
}
const toPin = (p: Point): Pin => ({ id: p.id, name: p.name, color: stageColor(p), exact: p.pin_lat !== null, ...(p.pin_lat !== null ? { lat: p.pin_lat, lng: p.pin_lng! } : spread(p.id, p.lat!, p.lng!)) });
/** Within about 140 km: one spot as seen from space. */
const near = (a: Spot, b: Spot) => Math.hypot(a.lat - b.lat, (a.lng - b.lng) * Math.cos((a.lat * Math.PI) / 180)) < 1.3;

function World({ points, numbers, reload }: Data & { reload: () => void }) {
  const me = useMe();
  const [area, setArea] = useState<Area | null>(null);
  const [mapOn, setMapOn] = useState(false);
  const [noGlobe, setNoGlobe] = useState(false);
  const [noMap, setNoMap] = useState(false);
  const [chosen, setChosen] = useState<string | null>(null);
  const [placing, setPlacing] = useState(false);
  const [spot, setSpot] = useState<Spot | null>(null);

  const groups = useMemo(() => {
    const m = new Map<string, Point[]>();
    for (const p of points) if (p.city && p.lat !== null) m.set(p.city, [...(m.get(p.city) ?? []), p]);
    return [...m].sort((a, b) => b[1].length - a[1].length);
  }, [points]);
  const areas = useMemo(() => {
    const at = (n: string) => { const c = me.cities.find(([x]) => x === n)!; return { lat: c[2], lng: c[3] }; };
    const out: Area[] = TABS.map((name) => ({ name, ...at(name), cities: [name], zoom: 10.5 }));
    for (const [name, list] of groups) {
      const here = { lat: list[0]!.lat!, lng: list[0]!.lng! }, home = out.find((a) => near(a, here));
      if (!home) out.push({ name, ...here, cities: [name], zoom: 10.5 });
      else if (!home.cities.includes(name)) { home.cities.push(name); home.zoom = 8.7; }
    }
    return out;
  }, [groups, me.cities]);
  const inCities = useCallback((names: string[]) => groups.filter(([n]) => names.includes(n)).flatMap(([, l]) => l), [groups]);
  const places = useMemo<Place[]>(() => areas.flatMap((a) => {
    const list = inCities(a.cities);
    return list.length ? [{ key: a.name, label: `${a.name}${a.cities.length > 1 ? ' area' : ''} · ${list.length}`, lat: a.lat, lng: a.lng, color: stageColor(list.find((p) => p.kind === 'open') ?? list[0]) }] : [];
  }), [areas, inCities]);
  const here = useMemo(() => (area ? inCities(area.cities) : noGlobe ? points.filter((p) => p.lat !== null) : []), [area, inCities, noGlobe, points]);
  const pins = useMemo(() => here.map(toPin), [here]);
  const person = here.find((p) => p.id === chosen) ?? null;
  const at = useMemo(() => (area ? { lat: area.lat, lng: area.lng } : null), [area]);

  const timer = useRef(0);
  const choose = useCallback((id: string | null) => { setChosen(id); setPlacing(false); setSpot(null); }, []);
  const openArea = useCallback((a: Area) => {
    choose(null); setArea(a); clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setMapOn(true), matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 900);
  }, [choose]);
  const openNamed = useCallback((key: string) => { const a = areas.find((x) => x.name === key); if (a) openArea(a); }, [areas, openArea]);
  const toGlobe = () => { clearTimeout(timer.current); choose(null); setMapOn(false); setArea(null); };

  // "Show on map" from a client's page: /?person=<id>
  const [query, setQuery] = useSearchParams();
  const wanted = query.get('person');
  useEffect(() => {
    if (!wanted) return;
    const p = points.find((x) => x.id === wanted), a = p?.city ? areas.find((x) => x.cities.includes(p.city!)) : undefined;
    if (a) { openArea(a); setChosen(wanted); }
    setQuery({}, { replace: true });
  }, [wanted, points, areas, openArea, setQuery]);

  const home = me.cities.find(([n]) => n === (me.tenant.city ?? 'Toronto')) ?? me.cities[0]!;
  // A chosen client: down to the street when we know the spot, their city when that is all we know.
  const view = person
    ? person.pin_lat !== null ? { center: { lat: person.pin_lat, lng: person.pin_lng! }, zoom: 16.5 } : { center: { lat: person.lat!, lng: person.lng! }, zoom: 12 }
    : { center: at ?? { lat: home[2], lng: home[3] }, zoom: area?.zoom ?? 8.7 };
  const showMap = !noMap && (noGlobe || (mapOn && area));

  return (
    <>
      <div className="stats">
        <Link to="/board" className="card"><Stat icon="dollar" tint="#3b6ef5" label={`${numbers.open_deals} open deals`} value={money(numbers.open_value)} /></Link>
        <Link to="/contacts?filter=waiting" className="card"><Stat icon="clock" tint="#c97a14" label="waiting for a reply" value={numbers.waiting} /></Link>
        <Link to="/tasks" className="card"><Stat icon="alert" tint="#e0576b" label="your overdue tasks" value={numbers.overdue} /></Link>
        <Link to="/reports" className="card"><Stat icon="star" tint="#2f9a4c" label="won this month" value={numbers.won_month} /></Link>
      </div>
      <div className="stage">
        <Suspense fallback={null}>
          {!noGlobe && <Globe places={places} focus={at} onPick={openNamed} onUnavailable={() => setNoGlobe(true)} />}
          {showMap && <CityMap {...view} pins={pins} selected={chosen} onPick={choose} placing={spot} onPlace={placing ? setSpot : null} onUnavailable={() => setNoMap(true)} />}
        </Suspense>
        <div className="float views" role="group" aria-label="Map view">
          <button aria-pressed={!area} onClick={toGlobe}>World</button>
          {TABS.map((t) => <button key={t} aria-pressed={area?.name === t} onClick={() => openNamed(t)}>{t}</button>)}
        </div>
        {!person && <div className="float row legend">{me.stages.map((s) => <span key={s.id}><span className="dot" style={color(stageColor(s))} />{s.name}</span>)}</div>}
        {person ? <PersonCard key={person.id} p={person} placing={placing} spot={spot} setPlacing={(on) => { setPlacing(on); setSpot(null); }} close={() => choose(null)} saved={() => { setPlacing(false); setSpot(null); reload(); }} reload={reload} /> : (
          <section className="float side" aria-label={area?.name ?? 'Where your clients are'}>
            <header className="row"><h2>{area ? `${area.name}${area.cities.length > 1 ? ' area' : ''}` : 'Your clients'}</h2><span className="muted num">{area ? here.length : points.length}</span></header>
            <div className="list">
              {area && here.length === 0 && <p className="muted" style={{ padding: 8 }}>No clients here yet.</p>}
              {groups.length === 0 && !area && <p className="muted" style={{ padding: 8 }}>Add a client with a city and they show up here.</p>}
              {!area && groups.map(([name, list]) => (
                <button key={name} className="btn ghost" onClick={() => openArea({ name, cities: [name], lat: list[0]!.lat!, lng: list[0]!.lng!, zoom: 10.5 })}>
                  <span className="who"><span className="dot" style={color(stageColor(list.find((p) => p.kind === 'open') ?? list[0]))} />{name}</span><span className="num muted">{list.length}</span>
                </button>
              ))}
              {area && here.map((p) => (
                <button key={p.id} className="btn ghost" onClick={() => choose(p.id)}>
                  <span className="who"><span className="dot" style={color(stageColor(p))} /><span className="names">{p.name}{p.company && <small>{p.company}</small>}</span></span>
                  <span className="num muted">{p.value_cents ? shortMoney(p.value_cents) : p.stage}</span>
                </button>
              ))}
            </div>
          </section>
        )}
      </div>
    </>
  );
}

function PersonCard({ p, placing, spot, setPlacing, close, saved, reload }: { p: Point; placing: boolean; spot: Spot | null; setPlacing: (on: boolean) => void; close: () => void; saved: () => void; reload: () => void }) {
  const me = useMe(), say = useToast(), exact = p.pin_lat !== null;
  return (
    <section className="float side person" aria-label={p.name}>
      <header className="row"><h2>{p.name}{p.company && <small>{p.company}</small>}</h2><button className="btn small" onClick={close}><Icon name="back" />List</button></header>
      <div className="stack" style={{ padding: '4px 14px 14px', overflowY: 'auto' }}>
        <div className="row">{p.stage && <span className="pill" style={color(stageColor(p))}>{p.stage}</span>}{p.value_cents > 0 && <span className="num">{money(p.value_cents)}</span>}</div>
        {p.services.length > 0 ? <p>{inOrder(p.services).join(', ')}</p> : p.interest && <p>{p.interest}</p>}
        {!placing && <p className={exact ? '' : 'muted'}>{exact ? p.address || 'Exact spot set' : `Only the city is known (${p.city}).`}</p>}
        {placing ? (
          <Form submit="Save spot" extra={<button type="button" className="btn" onClick={() => setPlacing(false)}>Cancel</button>}
            onSubmit={async (f) => {
              if (!spot && !exact) throw new Error('Tap the map where they are first.');
              await api('PATCH', `/home/contacts/${p.id}/location`, { address: f.address!.trim() || null, ...(spot ?? { lat: p.pin_lat, lng: p.pin_lng }) });
              say('Spot saved'); saved();
            }}>
            <p>{spot ? 'Drag the white pin or tap again to adjust it.' : 'Zoom in and tap the map where they are.'}</p>
            <Field label="Address"><input name="address" defaultValue={p.address ?? ''} maxLength={200} autoComplete="off" placeholder="Street and unit" /></Field>
          </Form>
        ) : (
          <div className="row">
            <Link className="btn primary" to={`/contacts/${p.id}`}>Open client</Link>
            {me.canEdit(p.assigned_to) && <button className="btn" onClick={() => setPlacing(true)}>{exact ? 'Move pin' : 'Set exact spot'}</button>}
          </div>
        )}
        {!placing && <WorkPanel contactId={p.id} assignedTo={p.assigned_to} changed={reload} />}
      </div>
    </section>
  );
}
