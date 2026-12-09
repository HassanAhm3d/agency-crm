/* Spreadsheet import: read in the browser, matched by a person, sent in batches. */
import { useMemo, useState, type DragEvent } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../../api';
import { Field, Form, Icon } from '../../ui/kit';
import { FIELDS, decodeCsv, guessColumns, parseCsv, type FieldKey } from './csv';
import { OwnerField } from './parts';
import css from './contacts.module.css';

type Sheet = { file: string; headings: string[]; rows: { line: number; cells: string[] }[] };
type Out = Partial<Record<Exclude<FieldKey, 'first' | 'last'>, string>> & { row: number };
type Result = { row: number; status: 'added' | 'matched' | 'skipped'; name: string; contact_id?: string; reason?: string; notes: string[] };
const MAX_ROWS = 20_000, BATCH = 500, BATCH_CHARS = 1_000_000;

async function read(file: File): Promise<Sheet> {
  if (file.size > 20_000_000) throw new Error('That file is too big. Split it into smaller ones.');
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (/\.(xlsx?|ods|numbers)$/i.test(file.name) || (bytes[0] === 0x50 && bytes[1] === 0x4b)) throw new Error('That is a spreadsheet file. In Excel or Google Sheets, save or download it as CSV, then choose that file.');
  const [head, ...rows] = parseCsv(decodeCsv(bytes));
  if (!head || !rows.length) throw new Error('That file has no rows. It needs a row of headings and at least one client.');
  if (rows.length > MAX_ROWS) throw new Error(`That file has ${rows.length.toLocaleString('en-CA')} rows. Split it into files of ${MAX_ROWS.toLocaleString('en-CA')} or fewer.`);
  return { file: file.name, headings: head.cells, rows };
}

export default function Import({ back }: { back: () => void }) {
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [over, setOver] = useState(false);
  const take = async (f: File | undefined) => {
    if (!f) return;
    setError(null);
    try { setSheet(await read(f)); } catch (e) { setError((e as Error).message); }
  };
  const drop = (e: DragEvent) => { e.preventDefault(); setOver(false); void take(e.dataTransfer.files[0]); };
  return (
    <div className={css.narrow}>
      <div className="row"><button className="btn" onClick={back}><Icon name="back" />All clients</button><h2>Import clients</h2></div>
      {sheet ? <Match key={sheet.file} sheet={sheet} again={() => setSheet(null)} back={back} /> : <>
        <div className={css.drop} data-over={over} onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)} onDrop={drop}>
          <h2>Choose a CSV file</h2>
          <p className="muted">In Excel or Google Sheets, save your list as CSV. The first row should be headings.</p>
          <label className="btn primary">Choose file<input type="file" accept=".csv,.tsv,.txt,text/csv" onChange={(e) => { void take(e.target.files?.[0]); e.target.value = ''; }} /></label>
        </div>
        {error && <p className="error" role="alert">{error}</p>}
        <p className="muted">Clients you already have are recognised by phone or email and left as they are. Importing a list never counts as permission to message anyone.</p>
      </>}
    </div>
  );
}

function Match({ sheet, again, back }: { sheet: Sheet; again: () => void; back: () => void }) {
  const [map, setMap] = useState(() => guessColumns(sheet.headings));
  const [deals, setDeals] = useState(false);
  const [sent, setSent] = useState<number | null>(null);
  const [results, setResults] = useState<Result[]>([]);
  const rows = useMemo(() => sheet.rows.map(({ line, cells }): Out => {
    const at = (k: FieldKey) => (map[k] === undefined ? undefined : cells[map[k]!] || undefined);
    const name = at('name') ?? [at('first'), at('last')].filter(Boolean).join(' ');
    return { row: line, name, company: at('company'), email: at('email'), phone: at('phone'), city: at('city'), address: at('address'), interest: at('interest'), notes: at('notes'), opted_out: at('opted_out'), value: deals ? at('value') : undefined };
  }), [sheet, map, deals]);
  const ready = (map.name !== undefined || map.first !== undefined || map.last !== undefined) && (map.phone !== undefined || map.email !== undefined);
  const shown = FIELDS.filter(([k]) => k !== 'first' && k !== 'last' && (k === 'name' || (map[k] !== undefined && (k !== 'value' || deals)))) as readonly (readonly [keyof Out, string, RegExp])[];
  const done = sent === rows.length;

  const run = async (f: Record<string, string>) => {
    let i = 0;
    const all: Result[] = [];
    setResults([]); setSent(0);
    while (i < rows.length) {
      const batch: Out[] = [];
      let chars = 0;
      while (i + batch.length < rows.length && batch.length < BATCH) {
        const r = rows[i + batch.length]!, size = JSON.stringify(r).length;
        if (batch.length && chars + size > BATCH_CHARS) break;
        chars += size; batch.push(r);
      }
      try {
        const r = await api<{ results: Result[] }>('POST', '/contacts/import', { rows: batch, open_deals: deals, assigned_to: f.assigned_to || null });
        all.push(...r.results);
      } catch (e) {
        setSent(null);
        throw new Error(`${(e as Error).message} ${i ? `The first ${i} rows are saved. ` : ''}Press Import again to carry on: nobody is added twice.`);
      }
      i += batch.length;
      setResults([...all]); setSent(i);
    }
  };

  if (done) return <Report results={results} again={again} back={back} />;
  return (
    <Form submit={`Import ${rows.length.toLocaleString('en-CA')} ${rows.length === 1 ? 'row' : 'rows'}`} extra={<button type="button" className="btn" disabled={sent !== null} onClick={again}>Choose another file</button>}
      onSubmit={async (f) => { if (!ready) throw new Error('Match a name, and a phone or email, so people can be recognised.'); await run(f); }}>
      <section className={css.card}>
        <header><h2>Match the columns</h2><span className="muted">{sheet.file}</span></header>
        <div className={css.columns}>
          {FIELDS.map(([k, label]) => (
            <Field key={k} label={label}>
              <select value={map[k] ?? ''} disabled={sent !== null} onChange={(e) => setMap((m) => ({ ...m, [k]: e.target.value === '' ? undefined : Number(e.target.value) }))}>
                <option value="">Not in my file</option>
                {sheet.headings.map((h, i) => <option key={i} value={i}>{h || `Column ${i + 1}`}</option>)}
              </select>
            </Field>
          ))}
        </div>
        {map.opted_out !== undefined && <p className="muted">In the do not contact column, anything except blank, “no”, “false” or “0” counts as yes.</p>}
      </section>
      <section className={css.card}>
        <header><h2>How the first rows will look</h2></header>
        <div className="scroll-x" tabIndex={0} aria-label="Preview">
          <table className={`table ${css.preview}`}>
            <thead><tr>{shown.map(([k, label]) => <th key={k}>{label}</th>)}</tr></thead>
            <tbody>{rows.slice(0, 5).map((r) => <tr key={r.row}>{shown.map(([k]) => <td key={k}>{r[k] || <span className="muted">blank</span>}</td>)}</tr>)}</tbody>
          </table>
        </div>
      </section>
      <section className={css.card}>
        <OwnerField value={null} label="Who looks after the new ones" />
        <label className="check"><input type="checkbox" checked={deals} disabled={sent !== null} onChange={(e) => setDeals(e.target.checked)} />Also put a deal on the board for each new client</label>
      </section>
      {sent !== null && <div role="status" className="stack" style={{ gap: 6 }}><div className={css.bar}><i style={{ width: `${(sent / rows.length) * 100}%` }} /></div><span className="muted num">{sent} of {rows.length} rows</span></div>}
    </Form>
  );
}

function Report({ results, again, back }: { results: Result[]; again: () => void; back: () => void }) {
  const count = (s: Result['status']) => results.filter((r) => r.status === s).length;
  const look = results.filter((r) => r.status !== 'added' || r.notes.length);
  const SHOW = 500;
  return (
    <>
      <section className={css.card} role="status">
        <h2>Import finished</h2>
        <p>{count('added')} added, {count('matched')} already here, {count('skipped')} skipped.</p>
        <div className="row"><button className="btn primary" onClick={back}>See clients</button><button className="btn" onClick={again}>Import another file</button></div>
      </section>
      {look.length > 0 && (
        <section className={css.card}>
          <header><h2>Worth a look</h2><span className="muted num">{look.length}</span></header>
          <div className={css.report} tabIndex={0} aria-label="Rows worth a look">
            <table className="table">
              <thead><tr><th>Line</th><th>Name</th><th>What happened</th></tr></thead>
              <tbody>{look.slice(0, SHOW).map((r) => (
                <tr key={r.row}>
                  <td className="num">{r.row}</td>
                  <td>{r.contact_id ? <Link to={`/contacts/${r.contact_id}`}>{r.name}</Link> : r.name || 'No name'}</td>
                  <td>{[r.status === 'skipped' ? `Skipped: ${r.reason}` : r.status === 'matched' ? r.reason : 'Added', ...r.notes].join('. ')}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
          {look.length > SHOW && <p className="muted">Showing the first {SHOW}.</p>}
        </section>
      )}
    </>
  );
}
