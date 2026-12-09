import express from 'express';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import { errorHandler, requireSameOrigin } from './http.js';
import me, { authRouter } from './routes/auth.js';
import home from './routes/home.js';
import contacts from './routes/contacts.js';
import deals from './routes/deals.js';
import tasks from './routes/tasks.js';
import reports from './routes/reports.js';
import settings from './routes/settings.js';
import data from './routes/data.js';
import work from './routes/work.js';
import { clientAgents, clientLinks, contracts, meetings } from './routes/client-records.js';
import pictures from './routes/pictures.js';
import previews from './routes/previews.js';
import connections from './routes/connections.js';
import { cameraPeer, trustedProxy } from './trust-proxy.js';
import agents from './routes/agents.js';
import intake from './routes/intake.js';
import agentReport from './routes/agent-report.js';
import twoStep from './routes/two-step.js';
import claudeKeys from './routes/claude-keys.js';
import mcp from './routes/mcp.js';

const CSP = ["default-src 'self'", "style-src 'self' 'unsafe-inline'", "img-src 'self' data: blob: https://tiles.openfreemap.org",
  "connect-src 'self' https://tiles.openfreemap.org", "worker-src 'self' blob:",
  "frame-ancestors 'none'", "base-uri 'self'", "form-action 'self'", "object-src 'none'"].join('; ');

export function buildApp() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', trustedProxy().trust);
  const camera = cameraPeer();
  app.use((req, res, next) => { if (camera.is(req.socket.remoteAddress)) return void res.status(403).end(); next(); });
  app.use((_req, res, next) => {
    res.set({ 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'same-origin', 'Content-Security-Policy': CSP });
    if (config.prod) res.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    next();
  });
  app.use('/api', (_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  app.get('/api/health', (_req, res) => void res.json({ ok: true }));

  // Machine caller with its own key; no cookie, so no same-origin rule.
  app.use('/api/intake', express.json({ limit: '50kb' }), intake);
  app.use('/api/agent-report', express.json({ limit: '20kb' }), agentReport);
  // A person's own AI assistant, with their personal key (Settings → My account).
  app.use('/mcp', (_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); }, express.json({ limit: '64kb' }), mcp);

  app.use('/api/auth', requireSameOrigin, express.json({ limit: '10kb' })); // before anyone is signed in, only small bodies
  app.use('/api/contacts/import', requireSameOrigin, express.json({ limit: '4mb' })); // the spreadsheet import is the only big one
  app.use('/api', requireSameOrigin, express.json({ limit: '256kb' }));
  app.use('/api/auth', authRouter);
  app.use('/api/me', me);
  app.use('/api/home', home);
  app.use('/api/contacts', contacts);
  app.use('/api/deals', deals);
  app.use('/api/tasks', tasks);
  app.use('/api/work', work);
  app.use('/api/meetings', meetings);
  app.use('/api/contracts', contracts);
  app.use('/api/client-agents', clientAgents);
  app.use('/api/client-links', clientLinks);
  app.use('/api/pictures', pictures);
  app.use('/api/previews', previews);
  app.use('/api/reports', reports);
  app.use('/api/settings/account/two-step', twoStep);
  app.use('/api/settings/connections', connections);
  app.use('/api/settings/claude-keys', claudeKeys);
  app.use('/api/settings', settings);
  app.use('/api/data', data);
  app.use('/api/agents', agents);
  app.use('/api', (_req, res) => void res.status(404).json({ error: 'not_found', message: 'Not found.' }));
  // No sign-in flow here: answer plainly instead of sending the page.
  app.use('/.well-known', (_req, res) => void res.status(404).json({ error: 'not_found', message: 'Not found.' }));

  const web = path.join(process.cwd(), 'dist', 'web');
  if (existsSync(web)) {
    app.use(express.static(web));
    app.get('/{*any}', (_req, res) => res.sendFile(path.join(web, 'index.html')));
  }
  app.use(errorHandler);
  return app;
}
