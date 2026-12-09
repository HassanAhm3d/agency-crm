// Removes a dealership that has left. Never run from a request.
import pg from 'pg';

const q = pg.escapeIdentifier;
export type PurgePlan = { id: string; name: string; status: string; rows: Record<string, number> };

/** Every table with a tenant_id, ordered so that nothing is deleted while another table still points at it. */
async function tables(c: pg.Client): Promise<string[]> {
  const all = (await c.query(
    `SELECT c.relname AS name FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'tenant_id' AND NOT a.attisdropped
     WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r','p') AND NOT c.relispartition ORDER BY 1`)).rows.map((r) => r.name as string);
  const links = (await c.query(
    `SELECT DISTINCT a.relname AS child, b.relname AS parent FROM pg_constraint k JOIN pg_class a ON a.oid = k.conrelid JOIN pg_class b ON b.oid = k.confrelid
     WHERE k.contype = 'f' AND k.conrelid <> k.confrelid`)).rows as { child: string; parent: string }[];
  const order: string[] = [], left = new Set(all);
  while (left.size) {
    const free = [...left].filter((t) => !links.some((l) => l.parent === t && left.has(l.child)));
    if (!free.length) throw new Error(`these tables point at each other, so they need an order here: ${[...left].join(', ')}`);
    for (const t of free) { order.push(t); left.delete(t); }
  }
  return order;
}
async function connect(ownerUrl: string) {
  const c = new pg.Client({ connectionString: ownerUrl });
  await c.connect();
  return c;
}
const count = async (c: pg.Client, names: string[], id: string) => {
  const rows: Record<string, number> = {};
  for (const t of names) rows[t] = (await c.query(`SELECT count(*)::int AS n FROM ${q(t)} WHERE tenant_id = $1`, [id])).rows[0].n;
  return rows;
};

/** Read-only: what a purge would remove. */
export async function purgePlan(ownerUrl: string, id: string): Promise<PurgePlan | null> {
  const c = await connect(ownerUrl);
  try {
    const t = (await c.query(`SELECT id, name, status FROM tenants WHERE id = $1`, [id])).rows[0];
    return t ? { ...t, rows: await count(c, await tables(c), id) } : null;
  } finally { await c.end(); }
}

/**
 * Deletes everything of one dealership in one transaction, including the logins
 * of people who worked only there. It must be suspended, and `typedName` must be
 * its exact name. `ownerUrl` is crm_owner: the app's own roles cannot do this.
 */
export async function purgeDealership(ownerUrl: string, id: string, typedName: string): Promise<Record<string, number>> {
  const c = await connect(ownerUrl);
  try {
    await c.query('BEGIN');
    await c.query(`SET LOCAL lock_timeout = '15s'`);
    const t = (await c.query(`SELECT name, status FROM tenants WHERE id = $1 FOR UPDATE`, [id])).rows[0];
    if (!t) throw new Error('There is no dealership with that id.');
    if (t.status !== 'suspended') throw new Error(`"${t.name}" is still active. Suspend it first.`);
    if (typedName !== t.name) throw new Error('That is not the exact name. Nothing was deleted.');
    const people = (await c.query(`SELECT user_id FROM memberships WHERE tenant_id = $1`, [id])).rows.map((r) => r.user_id);

    const names = await tables(c), gone: Record<string, number> = {};
    for (const n of names) gone[n] = (await c.query(`DELETE FROM ${q(n)} WHERE tenant_id = $1`, [id])).rowCount ?? 0;
    await c.query(`DELETE FROM sign_in_tickets WHERE tenant_id = $1`, [id]); // half-finished sign-ins point at the account
    gone.tenants = (await c.query(`DELETE FROM tenants WHERE id = $1`, [id])).rowCount ?? 0;
    const only = `id = ANY ($1) AND NOT is_staff AND NOT EXISTS (SELECT 1 FROM memberships m WHERE m.user_id = users.id)`;
    for (const t of ['sessions', 'auth_links', 'sign_in_tickets', 'recovery_codes']) await c.query(`DELETE FROM ${t} WHERE user_id IN (SELECT id FROM users WHERE ${only})`, [people]);
    gone.users = (await c.query(`DELETE FROM users WHERE ${only}`, [people])).rowCount ?? 0;

    const left = Object.entries(await count(c, names, id)).filter(([, n]) => n);
    if (left.length || gone.tenants !== 1) throw new Error(`rows were left behind (${left.map(([t]) => t).join(', ')}), so nothing was deleted`);
    await c.query('COMMIT');
    return gone;
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    throw e;
  } finally { await c.end(); }
}
