/* Made-up agencies and clients for trying things out. Never run against a real database. */
import { createLead, type LeadSource } from '../server/domain/leads.js';
import { logActivity, moveDeal, recordTouch } from '../server/domain/records.js';
import { withPlatform, withTenant } from '../server/db.js';
import { acceptLink, createLink, createTenant, listMembers } from '../server/platform/core.js';

const FIRST = ['Amira', 'Daniel', 'Priya', 'Marco', 'Chloe', 'Yusuf', 'Hannah', 'Victor', 'Mei', 'Omar', 'Sofia', 'Liam', 'Nadia', 'Ethan', 'Grace', 'Ravi', 'Elena', 'Noah', 'Fatima', 'Lucas'];
const LAST = ['Sample', 'Example', 'Testwell', 'Demoor', 'Fictional', 'Madeup'];
const SERVICES: [string, number, [string, string][]][] = [
  ['New website', 4500, [['Plan the pages', 'Website'], ['Design the home page', 'Website'], ['Build and connect the contact form', 'Website'], ['Launch on their domain', 'Website']]],
  ['Booking assistant', 6000, [['Map the questions people ask', 'AI agent'], ['Build the assistant', 'AI agent'], ['Test it with sample chats', 'AI agent'], ['Put it on their website', 'AI agent']]],
  ['Lead follow-up automation', 3200, [['List the tools they use', 'Automation'], ['Build the workflow', 'Automation'], ['Test with sample leads', 'Automation'], ['Hand over with a short guide', 'Automation']]],
  ['Monthly ads', 1800, [['Set up the ad accounts', 'Ads'], ['Make the first three ads', 'Ads'], ['Launch the campaign', 'Ads'], ['First monthly review', 'Marketing']]],
  ['Promo video', 2400, [['Write the script', 'Video'], ['First cut', 'Video'], ['Changes from their feedback', 'Video'], ['Deliver every size', 'Video']]],
  ['Logo and brand kit', 2900, [['Gather references', 'Branding'], ['Three logo directions', 'Branding'], ['Finish the chosen one', 'Branding'], ['Deliver the brand kit', 'Branding']]],
];
const CITIES = ['Vaughan', 'Vaughan', 'Toronto', 'Toronto', 'Maple', 'Markham', 'Brampton', 'Mississauga', 'Richmond Hill', 'Barrie', 'Hamilton', 'Ottawa', 'Montreal', 'Chicago', 'Chicago'];
const SOURCES: LeadSource[] = ['website', 'website', 'facebook', 'instagram', 'phone', 'referral', 'referral'];
const BUSINESSES = ['Bakery', 'Dental Clinic', 'Yoga Studio', 'Bookshop', 'Landscaping', 'Pet Grooming', 'Furniture', 'Tutoring', 'Cafe', 'Cleaning', 'Flower Shop', 'Music School'];
/** What we run for a client who bought each project: name, kind, what it does. */
const RUNS: Record<string, [string, 'automation' | 'workflow' | 'agent', string][]> = {
  'New website': [['Contact form alerts', 'automation', 'Sends every website inquiry to their phone']],
  'Booking assistant': [['Booking assistant', 'agent', 'Answers questions on their website and books visits'], ['Visit reminders', 'automation', 'Texts people the day before']],
  'Lead follow-up automation': [['Lead follow-up', 'workflow', 'Writes to new leads and again after three days'], ['Weekly summary', 'automation', 'Emails them the week’s leads every Monday']],
  'Monthly ads': [['Ad report', 'automation', 'Puts ad results in one sheet every morning']],
};
const ASKS = ['How long would this take?', 'What would this cost for a small business?', 'Can we book a call this week?', 'We already have a site. Can you work with it?', 'Do you also look after it once it is live?'];

export async function seed() {
  if (await withPlatform((db) => db.one(`SELECT 1 AS x FROM tenants LIMIT 1`))) return;
  let s = 7;
  const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
  const pick = <T>(l: readonly T[]) => l[Math.floor(rnd() * l.length)]!;
  for (const [name, domain, count] of [['Sample Agency (demo)', 'sample-agency.test', 46], ['Second Agency (demo)', 'second-agency.test', 9]] as const) {
    const { tenantId, inviteToken } = await createTenant({ name, city: 'Vaughan', ownerEmail: `owner@${domain}`, isDemo: true });
    await acceptLink(inviteToken, { name: 'Olivia Owner', password: 'sample-password' });
    for (const [who, role] of [['manager', 'manager'], ['rep', 'rep'], ['rep2', 'rep']] as const) {
      const l = await withPlatform((db) => createLink(db, { kind: 'invite', tenantId, email: `${who}@${domain}`, role, hours: 1 }));
      await acceptLink(l.token, { name: { manager: 'Max Manager', rep: 'Riley Sample', rep2: 'Sam Example' }[who], password: 'sample-password' });
    }
    const reps = (await listMembers(tenantId)).filter((m) => m.role === 'rep').map((m) => m.id);
    await withTenant(tenantId, async (db) => {
      const stages = (await db.query(`SELECT id, kind FROM stages ORDER BY position`)).rows;
      for (let i = 0; i < count; i++) {
        const [project, price, jobs] = pick(SERVICES), rep = rnd() < 0.85 ? pick(reps) : null, days = Math.floor(rnd() * rnd() * 80);
        const first = FIRST[i % FIRST.length]!, last = LAST[Math.floor(i / FIRST.length) % LAST.length]!;
        const l = await createLead(db, { name: `${first} ${last}`, email: `${first}.${last}${i}@example.test`.toLowerCase(), phone: `416555${String(1000 + i)}`, city: pick(CITIES), source: pick(SOURCES), interest: project, message: pick(ASKS), inquiry: true, assignedTo: rep, valueCents: price * 100 }, null);
        // Most get a made-up exact spot, inland of their city's centre; the rest show the "city only" case.
        if (rnd() < 0.75) await db.query(`UPDATE contacts SET address = $2, pin_lat = lat + $3, pin_lng = lng + $4 WHERE id = $1`, [l.contactId, 'Sample address (made up)', 0.004 + rnd() * 0.03, (rnd() - 0.5) * 0.06]);
        const at = [`now() - make_interval(hours => ${days * 24 + Math.floor(rnd() * 20)})`][0]!;
        await db.query(`UPDATE contacts SET created_at = ${at}, last_activity_at = ${at} WHERE id = $1`, [l.contactId]);
        await db.query(`UPDATE deals SET created_at = ${at}, last_touch_at = ${at} WHERE id = $1`, [l.dealId]);
        await db.query(`UPDATE lead_submissions SET received_at = ${at} WHERE contact_id = $1`, [l.contactId]);
        await db.query(`UPDATE activities SET created_at = ${at} WHERE contact_id = $1`, [l.contactId]);
        const stage = days < 2 ? 0 : Math.min(5, Math.floor(rnd() * 6));
        if (stage > 0) {
          await logActivity(db, l.contactId, 'call', 'Called, talked through options.', rep);
          await recordTouch(db, l.contactId, rep);
          await db.query(`UPDATE lead_submissions SET responded_at = received_at + make_interval(mins => $2) WHERE contact_id = $1`, [l.contactId, 4 + Math.floor(rnd() * rnd() * 900)]);
          await moveDeal(db, l.dealId!, stages[stage]!.id, rep, { lostReason: stage === 5 ? pick(['Price', 'Went with someone else', 'Stopped replying']) : null });
          const stale = Math.floor(rnd() * Math.min(days, 16));
          await db.query(`UPDATE deals SET last_touch_at = now() - make_interval(days => $2), closed_at = CASE WHEN closed_at IS NULL THEN NULL ELSE now() - make_interval(days => $2) END WHERE id = $1`, [l.dealId, stale]);
        }
        // Clients we won have work at every point; a sent proposal has the first steps planned.
        const reached = Math.floor(rnd() * 5);
        for (const [n, [title, service]] of jobs.entries()) {
          const status = stage === 4 ? (n < reached ? 'done' : n === reached ? (rnd() < 0.3 ? 'waiting' : 'doing') : 'planned') : stage === 3 && n < 2 ? 'planned' : null;
          if (status) await db.query(`INSERT INTO work_items (contact_id, title, service, status, next_step, owner_id, done_at, created_at) VALUES ($1,$2,$3,$4,$5,$6, CASE WHEN $4 = 'done' THEN ${at} + interval '1 hour' END, ${at})`, [l.contactId, title, service, status, status === 'doing' ? 'Show them and get their feedback' : null, rep]);
        }
        const business = BUSINESSES[i % BUSINESSES.length]!, host = `sample-${business.toLowerCase().replace(' ', '-')}${i < BUSINESSES.length ? '' : `-${i}`}.test`;
        if (i % 6 !== 5) await db.query(`UPDATE contacts SET company = $2, website = $3, budget = $4 WHERE id = $1`, [l.contactId, `Sample ${business} (made up)`, i % 3 ? `https://${host}` : null, i % 4 ? null : `About $${price.toLocaleString('en-CA')}`]);
        if (stage === 4) { // won: what we have with them
          await db.query(`UPDATE contacts SET services = $2, socials = $3, billing_note = $4 WHERE id = $1`, [l.contactId, [...new Set(jobs.map(([, service]) => service))], i % 2 ? [`https://social.${host}/page`] : [], i % 2 ? 'Half up front, half at launch (sample)' : null]);
          const meet = (title: string, inDays: number, place: string, notes: string | null) => db.query(
            `INSERT INTO meetings (contact_id, title, starts_at, place, who, notes) VALUES ($1, $2, (date_trunc('day', now() AT TIME ZONE 'America/Toronto') + make_interval(days => $3, hours => $4)) AT TIME ZONE 'America/Toronto', $5, $6, $7)`,
            [l.contactId, title, inDays, 10 + (i % 6), place, `${first} and our team`, notes]);
          await meet('Kickoff call', -12 - (i % 9), `https://video.${host}/kickoff`, 'Went through the plan. They will send photos and their logo files. (sample)');
          if (i % 3) await meet(pick(['Review the first version', 'Monthly check-in', 'Plan the launch']), 1 + (i % 8), i % 2 ? `https://video.${host}/review` : 'Their office (made up)', null);
          await db.query(`INSERT INTO contracts (contact_id, title, value_cents, status, signed_on, url) VALUES ($1, $2, $3, $4, CASE WHEN $4 = 'signed' THEN current_date - 14 END, $5)`, [l.contactId, `${project} agreement`, price * 100, i % 4 ? 'signed' : 'sent', `https://files.${host}/agreement`]);
          if (i % 5 === 1) await db.query(`INSERT INTO contracts (contact_id, title, value_cents, note) VALUES ($1, 'Monthly care plan', 15000, 'Waiting for their yes on the price (sample)')`, [l.contactId]);
          for (const [k, [name, kind, task]] of (RUNS[project] ?? []).entries()) {
            const live = !k && reached > 1, bad = live && i % 4 === 2;
            await db.query(`INSERT INTO client_agents (contact_id, name, kind, task, stage, state, last_run_at, last_error) VALUES ($1, $2, $3, $4, $5, $6, CASE WHEN $5 = 'live' THEN now() - make_interval(hours => $7) END, $8)`,
              [l.contactId, name, kind, task, live ? 'live' : 'building', !live ? 'unknown' : bad ? 'error' : pick(['running', 'idle']), 1 + (i % 20), bad ? 'Their email login expired (sample)' : null]);
          }
        }
        if (rnd() < 0.4) await db.query(`INSERT INTO tasks (contact_id, deal_id, title, due_at, assigned_to) VALUES ($1, $2, $3, now() + make_interval(hours => $4), $5)`, [l.contactId, l.dealId, pick(['Call back', 'Send the proposal', 'Confirm the call', 'Ask for their logo files']), Math.floor(rnd() * 120) - 48, rep]);
      }
    });
  }
}

const SAMPLE_RUNS = ['Checked new inquiries (sample)', 'Sent 2 reminder texts (sample)', 'Booked a visit (sample)', 'Updated the weekly sheet (sample)', 'Answered a website question (sample)'];
/**
 * Today's runs for a few of the sample agency's client agents, as if they had
 * reported them: one working now, some idle, one in trouble. Once per database,
 * and only the sample agency. Times stay inside today, Toronto time.
 */
export async function seedClientRuns() {
  const t = await withPlatform((db) => db.one(`SELECT id FROM tenants WHERE is_demo AND name = 'Sample Agency (demo)'`));
  if (!t) return;
  await withTenant(t.id, async (db) => {
    if (await db.one(`SELECT 1 AS x FROM client_agent_runs LIMIT 1`)) return;
    const agents = (await db.query(`SELECT a.id FROM client_agents a JOIN contacts c ON c.id = a.contact_id AND c.archived_at IS NULL ORDER BY a.stage = 'live' DESC, c.name, a.name LIMIT 5`)).rows;
    // [done today, failed today, running now]
    const plans: [number, number, boolean][] = [[3, 0, true], [4, 0, false], [1, 1, false], [2, 0, false], [0, 0, false]];
    const AT = (mins: number) => `greatest((date_trunc('day', now() AT TIME ZONE 'America/Toronto') AT TIME ZONE 'America/Toronto') + interval '1 minute', now() - make_interval(mins => ${mins}))`;
    for (const [i, a] of agents.entries()) {
      const [done, failed, running] = plans[i]!;
      const run = (status: string, mins: number, title: string, error: string | null = null) => db.query(
        `INSERT INTO client_agent_runs (client_agent_id, external_id, status, title, error, started_at, finished_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, ${AT(mins)}, CASE WHEN $3 <> 'running' THEN least(${AT(mins)} + interval '2 minutes', now()) END, now())`, [a.id, `sample-${i}-${mins}`, status, title, error]);
      await run('done', 60 * 26 + i, 'Weekly check (sample)'); // yesterday, so not counted today
      await db.query(`UPDATE client_agent_runs SET started_at = now() - interval '26 hours', finished_at = now() - interval '26 hours' + interval '2 minutes' WHERE external_id = $1`, [`sample-${i}-${60 * 26 + i}`]);
      for (let n = 0; n < done; n++) await run('done', 40 + n * 75 + i * 7, SAMPLE_RUNS[(i + n) % SAMPLE_RUNS.length]!);
      if (failed) await run('failed', 25, 'Could not send the reminders (sample)', 'Their email login expired (sample)');
      if (running) await run('running', 1, 'Reading new messages (sample)');
      await db.query(`UPDATE client_agents SET stage = 'live', state = $2, last_error = $3, last_run_at = (SELECT max(updated_at) FROM client_agent_runs WHERE client_agent_id = $1) WHERE id = $1`,
        [a.id, running ? 'running' : failed ? 'error' : 'idle', failed ? 'Their email login expired (sample)' : null]);
    }
  });
}
