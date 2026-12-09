/*
 * npm run dev: a local Postgres in .devdb, sample dealerships, the server on
 * 4100 and the website on 5173. Everything in it is made up and labelled so.
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import EmbeddedPostgres from 'embedded-postgres';

/* DEV_SLOT=1..9 runs an extra independent copy (own database and ports) beside the main one. */
const slot = Number(process.env.DEV_SLOT ?? 0);
const PG = 55432 + slot, API = 4100 + slot, WEB = 5173 + slot;
const dir = `./.devdb/data${slot || ''}`;
process.env.CRM_PORT = String(API);
process.env.CRM_PUBLIC_URL = `http://localhost:${WEB}`;
const db = new EmbeddedPostgres({ databaseDir: dir, user: 'postgres', password: 'dev', port: PG, persistent: true, onLog: () => {}, onError: (e) => console.error(String(e)), initdbFlags: ['--encoding=UTF8', '--locale=C'] });
if (!existsSync(`${dir}/PG_VERSION`)) await db.initialise();
await db.start();
const url = (u: string, p: string, name = 'crm') => `postgres://${u}:${p}@127.0.0.1:${PG}/${name}`;
process.env.CRM_APP_DATABASE_URL = url('crm_app', 'a');
process.env.CRM_PLATFORM_DATABASE_URL = url('crm_platform', 'p');
process.env.CRM_OWNER_DATABASE_URL = url('crm_owner', 'o');

const { bootstrap, migrate } = await import('../server/migrate.js');
await bootstrap(url('postgres', 'dev', 'postgres'), 'crm', { owner: 'o', app: 'a', platform: 'p' });
await migrate(url('crm_owner', 'o'));
const { seed, seedClientRuns } = await import('./seed.js');
await seed();
await seedClientRuns();
if (process.env.CRM_DEV_LIVE !== '1') delete process.env.ANTHROPIC_API_KEY; // practice, unless you ask for the real AI
const { seedAgents } = await import('./seed-agents.js');
await seedAgents();
await import('../server/index.js');

const vite = spawn(process.execPath, ['node_modules/vite/bin/vite.js'], { stdio: 'inherit', env: { ...process.env, WEB_PORT: String(WEB), API_PORT: String(API) } });
console.log(`\n  open http://localhost:${WEB}   sign in: owner@sample-agency.test / sample-password\n`);
const stop = async () => { vite.kill(); await db.stop(); process.exit(0); };
process.on('SIGINT', () => void stop());
process.on('SIGTERM', () => void stop());
