import pg from 'pg';
import { config } from './config.js';

pg.types.setTypeParser(20, Number); // bigint cents fit a JS number (checked in the schema)

const pools: Record<string, pg.Pool> = {};
function pool(name: 'app' | 'platform'): pg.Pool {
  if (!pools[name]) {
    const p = new pg.Pool({
      connectionString: name === 'app' ? config.appDbUrl : config.platformDbUrl,
      max: Number(process.env.CRM_POOL_MAX ?? (name === 'app' ? 12 : 6)),
      connectionTimeoutMillis: 8000, statement_timeout: 15000, idle_in_transaction_session_timeout: 20000,
    });
    p.on('error', (e) => console.error(`[db] idle ${name} connection: ${e.message}`));
    pools[name] = p;
  }
  return pools[name]!;
}
export async function closePools() {
  await Promise.all(Object.keys(pools).map(async (k) => { const p = pools[k]!; delete pools[k]; await p.end(); }));
}

type Row = Record<string, any>;
/** Transaction handle. Throws if used after its transaction ended, so a stray
 *  un-awaited query can never run inside somebody else's. */
export class Db {
  #c: pg.PoolClient | null;
  constructor(c: pg.PoolClient) { this.#c = c; }
  async query<T extends Row = Row>(text: string, params?: unknown[]): Promise<{ rows: T[]; rowCount: number }> {
    if (!this.#c) throw new Error('database handle used after its transaction ended');
    const r = await this.#c.query(text, params);
    return { rows: r.rows as T[], rowCount: r.rowCount ?? 0 };
  }
  async one<T extends Row = Row>(text: string, params?: unknown[]): Promise<T | null> {
    return (await this.query<T>(text, params)).rows[0] ?? null;
  }
  /** @internal */ close() { this.#c = null; }
}

async function transaction<T>(which: 'app' | 'platform', tenantId: string | null, fn: (db: Db) => Promise<T>): Promise<T> {
  const c = await pool(which).connect();
  const db = new Db(c);
  let broken: Error | undefined;
  // While a connection is in use the pool does not listen for its errors, and an unheard one ends the process.
  const lost = (e: Error) => { broken = e; console.error(`[db] ${which} connection lost in use: ${e.message}`); };
  c.on('error', lost);
  try {
    await c.query('BEGIN');
    if (tenantId) await c.query(`SELECT set_config('app.tenant_id', $1, true)`, [tenantId]);
    const out = await fn(db);
    db.close();
    await c.query('COMMIT');
    return out;
  } catch (e) {
    db.close();
    await c.query('ROLLBACK').catch((x: Error) => { broken ??= x; });
    throw e;
  } finally {
    c.off('error', lost);
    c.release(broken); // a connection we could not roll back is destroyed, not reused
  }
}
/** The ONLY way to reach dealership data: one transaction, one dealership. No network calls inside. */
export const withTenant = <T>(tenantId: string, fn: (db: Db) => Promise<T>) => transaction('app', tenantId, fn);
/** Logins, sessions, dealerships. Only files in server/platform/ may call this. */
export const withPlatform = <T>(fn: (db: Db) => Promise<T>, tenantId: string | null = null) => transaction('platform', tenantId, fn);

export const PLATFORM_TABLES = ['tenants', 'users', 'memberships', 'sessions', 'auth_links', 'api_keys', 'agent_spend', 'agent_spend_total', 'schema_migrations', 'recovery_codes', 'sign_in_tickets', 'claude_keys'];
/** Refuse to start unless the database protections are really in force. */
export async function assertProtected() {
  for (const which of ['app', 'platform'] as const) {
    const { rows: [r] } = await pool(which).query(`
      SELECT current_user AS who, rolsuper OR rolbypassrls AS bypass,
        EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                WHERE n.nspname = 'public' AND pg_has_role(current_user, c.relowner, 'USAGE')) AS owner,
        (SELECT string_agg(c.relname, ', ') FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public' AND c.relkind IN ('r','p') AND NOT c.relrowsecurity AND NOT c.relname = ANY ($1)) AS open_tables,
        (SELECT string_agg(c.relname, ', ') FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public' AND c.relkind IN ('v','m')) AS views,
        (SELECT string_agg(c.relname, ', ') FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public' AND c.relkind IN ('r','p') AND NOT c.relname = ANY ($1)
            AND (SELECT array_agg(concat_ws(' ', permissive, cmd, roles::text, qual, with_check)) FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename = c.relname)
              IS DISTINCT FROM ARRAY['PERMISSIVE ALL {public} (tenant_id = app_tenant()) (tenant_id = app_tenant())']) AS odd_policies,
        (SELECT string_agg(t, ', ') FROM unnest($1::text[]) t WHERE to_regclass(t) IS NOT NULL AND has_table_privilege(current_user, t, 'SELECT')) AS platform_readable,
        (SELECT string_agg(c.relname, ', ') FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public' AND c.relkind IN ('r','p') AND (has_table_privilege(current_user, c.oid, 'TRUNCATE') OR has_table_privilege(current_user, c.oid, 'REFERENCES'))) AS truncatable,
        (SELECT string_agg(p.proname, ', ') FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.prosecdef) AS definer_functions
      FROM pg_roles WHERE rolname = current_user`, [PLATFORM_TABLES]);
    const bad = r.bypass ? 'can bypass row-level security' : r.owner ? 'owns tables' : r.open_tables ? `tables without row-level security: ${r.open_tables}`
      : r.truncatable ? `can empty or reference tables past row-level security: ${r.truncatable}` : r.definer_functions ? `functions run as their owner, past row-level security: ${r.definer_functions}`
      : r.odd_policies ? `is let through by an unexpected policy on: ${r.odd_policies}` : r.views ? `views bypass row-level security: ${r.views}` : which === 'app' && r.platform_readable ? `can read ${r.platform_readable}` : null;
    if (bad) throw new Error(`refusing to start: database role ${r.who} ${bad}`);
  }
}
