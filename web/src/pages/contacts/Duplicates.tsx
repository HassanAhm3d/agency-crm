/* People who share a phone or email. */
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ago, phoneText, useLoad, useMe } from '../../api';
import { Empty, Icon, Loaded } from '../../ui/kit';
import { MergeDialog, type Person } from './parts';
import css from './contacts.module.css';

type P = Person & { city: string | null; created_at: string; deals: number; activities: number };
export default function Duplicates({ back }: { back: () => void }) {
  const me = useMe();
  const { data, error, reload } = useLoad<{ groups: P[][] }>('/contacts/duplicates');
  const [pair, setPair] = useState<[P, P] | null>(null);
  return (
    <div className={css.narrow}>
      <div className="row"><button className="btn" onClick={back}><Icon name="back" />All clients</button><h2>Possible duplicates</h2></div>
      <Loaded data={data} error={error} retry={reload}>{({ groups }) => groups.length === 0
        ? <Empty title="No duplicates">No two clients share a phone or email. To merge two you know are the same person, open one and choose Merge.</Empty>
        : <>
          <p className="muted">These clients share a phone or email. Families do too, so check before merging.</p>
          {groups.map((g) => (
            <section key={g[0]!.id} className="card" aria-label={g.map((p) => p.name).join(', ')}>
              <ul className={css.items}>
                {g.map((p, i) => (
                  <li key={p.id}>
                    <span className={css.grow}>
                      <Link to={`/contacts/${p.id}`}><b>{p.name}</b></Link>{p.company && ` · ${p.company}`}<br />
                      <span className="num">{phoneText(p.phone) || 'No phone'}</span> · {p.email ?? 'No email'}<br />
                      <span className="muted">{p.deals} {p.deals === 1 ? 'deal' : 'deals'} · {me.nameOf(p.assigned_to)} · added {ago(p.created_at)}</span>
                    </span>
                    {i > 0 && <button className="btn" onClick={() => setPair([g[0]!, p])}>Merge with {g[0]!.name.split(' ')[0]}</button>}
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </>}</Loaded>
      {pair && <MergeDialog pair={pair} onClose={() => setPair(null)} onMerged={() => { setPair(null); reload(); }} />}
    </div>
  );
}
