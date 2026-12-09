/* Reading a spreadsheet saved as CSV. No DOM, so the tests run it directly. */

/** UTF-8 (with or without a marker), UTF-16, or the old Windows encoding Excel still writes. */
export function decodeCsv(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes);
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { return new TextDecoder('windows-1252').decode(bytes); }
}

/** Comma, semicolon or tab: whichever the first line uses most, ignoring anything in quotes. */
function separatorOf(text: string): string {
  const n: Record<string, number> = { ',': 0, ';': 0, '\t': 0 };
  let quoted = false;
  for (const ch of text) {
    if (ch === '"') quoted = !quoted;
    else if (!quoted && (ch === '\n' || ch === '\r')) break;
    else if (!quoted && ch in n) n[ch]!++;
  }
  return Object.entries(n).sort((a, b) => b[1] - a[1])[0]![0];
}

/** Rows of cells. `line` is where the row starts in the file, for pointing at problems. Blank rows are dropped. */
export function parseCsv(input: string): { line: number; cells: string[] }[] {
  let text = input.replace(/^﻿/, ''), line = 1;
  const hint = /^sep=(.)\r?\n/i.exec(text); // Excel's own first-line note
  if (hint) { text = text.slice(hint[0].length); line = 2; }
  const sep = hint ? hint[1]! : separatorOf(text);
  const rows: { line: number; cells: string[] }[] = [];
  let cells: string[] = [], cell = '', quoted = false, wasQuoted = false, start = line;
  const endCell = () => { cells.push(wasQuoted ? cell : cell.trim()); cell = ''; wasQuoted = false; };
  const endRow = () => { endCell(); if (cells.some((x) => x.trim())) rows.push({ line: start, cells }); cells = []; };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === '\r' && text[i + 1] === '\n') continue; // treated as one newline
    const newline = ch === '\n' || ch === '\r';
    if (newline) line++;
    if (quoted) {
      if (ch !== '"') cell += newline ? '\n' : ch;
      else if (text[i + 1] === '"') { cell += '"'; i++; }
      else quoted = false;
    } else if (ch === '"' && !wasQuoted && !cell.trim()) { quoted = wasQuoted = true; cell = ''; }
    else if (ch === sep) endCell();
    else if (newline) { endRow(); start = line; }
    else if (!wasQuoted || ch.trim()) cell += ch;
  }
  if (cell || cells.length) endRow();
  return rows;
}

export const FIELDS = [
  ['name', 'Full name', /^(full ?name|name|customer( name)?|contact( name)?|client( name)?|nom( complet)?)$/],
  ['first', 'First name', /^(first ?name|first|given ?name|prenom|prénom)$/],
  ['last', 'Last name', /^(last ?name|last|surname|family ?name|nom de famille)$/],
  ['company', 'Company', /^(company|business|organi[sz]ation|firm|entreprise)( name)?$/],
  ['email', 'Email', /^(e-?mail( address)?|courriel)( 1)?$/],
  ['phone', 'Phone', /^((cell|mobile|home|primary|main)( ?phone)?|phone( ?number)?|tel(ephone)?|téléphone)( 1)?$/],
  ['city', 'City', /^(city|town|ville)$/],
  ['address', 'Address', /^((street|home|mailing) ?)?address( 1| line 1)?$|^street$|^adresse$/],
  ['interest', 'What they need', /^(services?( interested in)?|project( type)?|needs?|interest(ed in)?|looking for|what they need)$/],
  ['value', 'Price', /^(price|value|deal value|amount)$/],
  ['notes', 'Notes', /^(notes?|comments?|remarks?)$/],
  ['opted_out', 'Do not contact', /^(do not (contact|call|email)|dnc|opt(ed)?[ -]?out|unsubscribed?)$/],
] as const;
export type FieldKey = (typeof FIELDS)[number][0];
/** Field -> column number, guessed from the headings. */
export function guessColumns(headings: string[]): Partial<Record<FieldKey, number>> {
  const clean = headings.map((h) => h.trim().toLowerCase().replace(/[_.]+/g, ' ').replace(/\s+/g, ' '));
  const out: Partial<Record<FieldKey, number>> = {};
  for (const [key, , like] of FIELDS) {
    const i = clean.findIndex((h, n) => like.test(h) && !Object.values(out).includes(n));
    if (i >= 0) out[key] = i;
  }
  return out;
}
