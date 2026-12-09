/* Gives the sample accounts a past for the Agents page by letting the real agents do real practice work, once. */
import { decide, markSent } from '../server/agents/approvals.js';
import { AgentError } from '../server/agents/model.js';
import { createWorker } from '../server/agents/worker.js';
import { withPlatform, withTenant } from '../server/db.js';
import { listMembers } from '../server/platform/core.js';

export async function seedAgents() {
  if (process.env.ANTHROPIC_API_KEY) return; // sample work must never cost money
  for (const { id } of await withPlatform(async (db) => (await db.query(`SELECT id FROM tenants WHERE is_demo AND status = 'active' ORDER BY created_at`)).rows)) {
    if (await withTenant(id, (db) => db.one(`SELECT 1 AS x FROM agent_runs LIMIT 1`))) continue;
    let failed = false;
    await createWorker({
      pace: 0, anytime: true, onlyTenant: id,
      think: (a, usual) => {
        if (failed || a.agent !== 'followup') return usual();
        failed = true;
        throw new AgentError('This is a made-up failure, to show what one looks like. A manager can press try again.', { retry: false });
      },
    }).drain();
    const boss = (await listMembers(id)).find((m) => m.role === 'manager')!;
    const drafts = (await withTenant(id, (db) => db.query(`SELECT id, draft FROM approvals WHERE status = 'waiting' ORDER BY created_at LIMIT 4`))).rows;
    for (const [i, d] of drafts.entries()) await withTenant(id, async (db) => {
      const c = { db, user: { id: boss.id, name: boss.name, email: boss.email, role: boss.role } } as Parameters<typeof decide>[0];
      if (i === 2) return decide(c, d.id, { decision: 'reject', note: 'I will call them instead.' });
      await decide(c, d.id, { decision: 'approve', text: i ? d.draft : d.draft.replace('Which day suits you?', 'Would Thursday suit you?') });
      if (i < 2) await markSent(c, d.id);
    });
  }
}
