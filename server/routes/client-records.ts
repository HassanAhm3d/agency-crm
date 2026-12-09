/* Links, meetings, contracts, and the automations and AI agents we run for a client. Four short lists that work the same way. */
import { z } from 'zod';
import { link, linkIn } from '../domain/clients.js';
import { audit, contactForEdit, logActivity, type ActivityKind } from '../domain/records.js';
import { api, notFound, type Ctx } from '../http.js';
import { cents, required, text } from './sales-shared.js';

const blank = (max: number) => text(max).nullable().transform((s) => s || null);
const moment = z.iso.datetime({ offset: true }).refine((s) => { const y = new Date(s).getUTCFullYear(); return y >= 2000 && y < 2100; }, 'is not a sensible date').nullable();
const day = z.iso.date().refine((s) => s >= '2000' && s < '2100', 'is not a sensible date').nullable();

type Row = Record<string, any>;
type Kind = {
  base: string; table: string; param: string; order: string;
  /** Column -> what is accepted. The only column names that ever reach SQL. */
  fields: z.ZodRawShape; name: 'title' | 'name';
  activity: ActivityKind; deleted: string;
  /** Columns that must be given when adding, besides the name (the table has no default for them). */
  needs?: string[];
  /** What the timeline says about a new row (`was` null) or a change. Null = nothing worth a line. */
  says: (now: Row, was: Row | null) => string | null;
  settle?: (row: Row) => Row;
};
function records({ base, table, param, order, fields, name, activity, deleted, needs = [], says, settle = (r) => r }: Kind) {
  const r = api(base), names = Object.keys(fields), Change = z.object(fields).partial(), New = Change.required(Object.fromEntries([name, ...needs].map((n) => [n, true])) as Record<string, true>);
  const cols = `id, contact_id, ${names.map((n) => (n === 'signed_on' ? 'signed_on::text' : n)).join(', ')}, created_at, updated_at`;
  const log = async (c: Ctx, contactId: string, line: string | null) => { if (line) await logActivity(c.db, contactId, activity, line, c.user.id); };

  r.get('/contacts/:contactId', 'rep', async (c) => {
    if (!(await c.db.one(`SELECT 1 AS x FROM contacts WHERE id = $1`, [c.params.contactId]))) throw notFound();
    return { items: (await c.db.query(`SELECT ${cols} FROM ${table} WHERE contact_id = $1 ORDER BY ${order}, id LIMIT 500`, [c.params.contactId])).rows };
  });
  r.post('/contacts/:contactId', 'rep', async (c) => {
    const b = settle(c.body(New)), contact = await contactForEdit(c, c.params.contactId!);
    const given = names.filter((n) => b[n] !== undefined);
    const item = (await c.db.one(
      `INSERT INTO ${table} (contact_id, created_by, ${given.join(', ')}) VALUES ($1, $2, ${given.map((_, i) => `$${i + 3}`).join(', ')}) RETURNING ${cols}`,
      [contact.id, c.user.id, ...given.map((n) => b[n])]))!;
    await log(c, contact.id, says(item, null));
    return { item };
  });
  /** Whoever may change the client may change these. The client is locked first, as everywhere else. */
  async function forEdit(c: Ctx): Promise<Row> {
    const at = await c.db.one(`SELECT contact_id FROM ${table} WHERE id = $1`, [c.params[param]]);
    if (!at) throw notFound();
    await contactForEdit(c, at.contact_id);
    const row = await c.db.one(`SELECT ${cols} FROM ${table} WHERE id = $1 AND contact_id = $2 FOR UPDATE`, [c.params[param], at.contact_id]);
    if (!row) throw notFound();
    return row;
  }
  r.patch(`/:${param}`, 'rep', async (c) => {
    const b = c.body(Change) as Row, was = await forEdit(c);
    const n = settle({ ...was, ...Object.fromEntries(Object.entries(b).filter(([, v]) => v !== undefined)) });
    const item = (await c.db.one(`UPDATE ${table} SET ${names.map((x, i) => `${x} = $${i + 2}`).join(', ')}, updated_at = now() WHERE id = $1 RETURNING ${cols}`, [was.id, ...names.map((x) => n[x])]))!;
    await log(c, was.contact_id, says(item, was));
    return { item };
  });
  r.delete(`/:${param}`, 'rep', async (c) => {
    const was = await forEdit(c);
    await c.db.query(`DELETE FROM ${table} WHERE id = $1`, [was.id]);
    await log(c, was.contact_id, `Removed: ${was[name]}`);
    await audit(c.db, c.user.id, deleted, was.id, { contact_id: was.contact_id });
  });
  return r.router;
}

/** Drive folders, Figma files, the repo, the live site: anything about the client we want one click away. */
export const clientLinks = records({
  base: '/client-links', table: 'client_links', param: 'clientLinkId', name: 'title', activity: 'link', deleted: 'client_link_deleted', needs: ['url'],
  order: 'created_at',
  fields: {
    title: required(80),
    url: z.string().max(500).transform((s, ctx) => { const u = linkIn(s); if (!u) ctx.addIssue({ code: 'custom', message: 'is required' }); return u ?? ''; }),
  },
  says: (now, was) => (!was ? `Link added: ${now.title}` : null),
});

const PAST = `(starts_at IS NOT NULL AND starts_at < now())`;
export const meetings = records({
  base: '/meetings', table: 'meetings', param: 'meetingId', name: 'title', activity: 'meeting', deleted: 'meeting_deleted',
  order: `${PAST}, CASE WHEN NOT ${PAST} THEN starts_at END NULLS LAST, starts_at DESC`, // next one first, then no date yet, then past, latest first
  fields: { title: required(160), starts_at: moment, place: blank(500), who: blank(300), notes: blank(4000) },
  says: (now, was) => (!was ? `Added: ${now.title}` : +(now.starts_at ?? 0) !== +(was.starts_at ?? 0) ? `New time: ${now.title}` : null),
});

const SIGNED = ['signed', 'done'];
export const contracts = records({
  base: '/contracts', table: 'contracts', param: 'contractId', name: 'title', activity: 'contract', deleted: 'contract_deleted',
  order: `array_position(ARRAY['sent','draft','signed','done'], status), coalesce(signed_on, created_at::date) DESC`,
  fields: { title: required(160), value_cents: cents, status: z.enum(['draft', 'sent', 'signed', 'done']), signed_on: day, url: link, note: blank(2000) },
  settle: (x) => (x.signed_on && !SIGNED.includes(x.status) ? { ...x, signed_on: null } : x), // back to a draft: not signed after all
  says: (now, was) => (now.status === was?.status ? null : `${{ draft: 'Draft', sent: 'Sent', signed: 'Signed', done: 'Finished' }[now.status as string]}: ${now.title}`),
});

export const clientAgents = records({
  base: '/client-agents', table: 'client_agents', param: 'clientAgentId', name: 'name', activity: 'client_agent', deleted: 'client_agent_deleted',
  order: `array_position(ARRAY['live','building','planned'], stage), state <> 'error', name`,
  fields: {
    name: required(120), kind: z.enum(['automation', 'workflow', 'agent']), task: blank(500), stage: z.enum(['live', 'building', 'planned']), state: z.enum(['running', 'idle', 'error', 'unknown']),
    last_run_at: moment, last_error: blank(1000), url: link, notes: blank(4000),
  },
  says: (now, was) => (now.stage === was?.stage ? null : `${{ live: 'Live', building: 'Being built', planned: 'Planned' }[now.stage as string]}: ${now.name}`),
});
