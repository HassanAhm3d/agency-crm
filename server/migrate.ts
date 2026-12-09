import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import pg from 'pg';

/** Superuser step, once per database server: the three roles and the database. */
export async function bootstrap(superUrl: string, dbName: string, pw: { owner: string; app: string; platform: string }) {
  const c = new pg.Client({ connectionString: superUrl });
  await c.connect();
  try {
    for (const [role, secret] of [['crm_owner', pw.owner], ['crm_app', pw.app], ['crm_platform', pw.platform]] as const) {
      const exists = (await c.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [role])).rowCount;
      await c.query(`${exists ? 'ALTER' : 'CREATE'} ROLE ${role} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS PASSWORD ${c.escapeLiteral(secret)}`);
    }
    if (!(await c.query('SELECT 1 FROM pg_database WHERE datname = $1', [dbName])).rowCount) {
      await c.query(`CREATE DATABASE ${c.escapeIdentifier(dbName)} OWNER crm_owner`);
    }
    await c.query(`REVOKE ALL ON DATABASE ${c.escapeIdentifier(dbName)} FROM PUBLIC`);
    await c.query(`GRANT CONNECT ON DATABASE ${c.escapeIdentifier(dbName)} TO crm_app, crm_platform`);
  } finally { await c.end(); }
}

/** Applies server/migrations/*.sql in name order, each once, as crm_owner. */
export async function migrate(ownerUrl: string) {
  const c = new pg.Client({ connectionString: ownerUrl });
  await c.connect();
  try {
    await c.query('SELECT pg_advisory_lock(727001)');
    await c.query('CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, at timestamptz NOT NULL DEFAULT now())');
    const dir = path.join(process.cwd(), 'server', 'migrations');
    for (const name of readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
      if ((await c.query('SELECT 1 FROM schema_migrations WHERE name = $1', [name])).rowCount) continue;
      await c.query('BEGIN');
      try {
        await c.query(readFileSync(path.join(dir, name), 'utf8'));
        await c.query('INSERT INTO schema_migrations (name) VALUES ($1)', [name]);
        await c.query('COMMIT');
      } catch (e) { await c.query('ROLLBACK'); throw new Error(`migration ${name}: ${(e as Error).message}`); }
    }
  } finally { await c.end(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const url = process.env.CRM_OWNER_DATABASE_URL;
  if (!url) throw new Error('CRM_OWNER_DATABASE_URL is required');
  await migrate(url);
  console.log('migrations applied');
}
