import { useState } from 'react';
import { api, useLoad, useMe, when } from '../../api';
import { Empty, Loaded } from '../../ui/kit';
import { count, useAct } from './parts';

type Entry = { id: string; actor: string; action: string; target: string | null; detail: Record<string, any> | null; created_at: string };
type Page = { entries: Entry[]; names: Record<string, string>; more: boolean };

const ROLE: Record<string, string> = { owner: 'an owner', manager: 'a manager', rep: 'a member' };
const FIELD: Record<string, string> = { name: 'name', city: 'city', timezone: 'timezone', mailing_address: 'mailing address' };
const CHANNEL: Record<string, string> = { email: 'email', sms: 'text', phone: 'phone' };
const and = (l: string[]) => (l.length > 1 ? `${l.slice(0, -1).join(', ')} and ${l.at(-1)}` : l[0] ?? '');
const channels = (l: unknown) => and((Array.isArray(l) ? l : []).map((c) => CHANNEL[c] ?? String(c)));

/** What happened, following the person's name. `who` is the target's name, when it still has one. */
const SAYS: Record<string, (d: Record<string, any>, who: string | undefined, name: (id: string) => string) => string> = {
  dealership_created: () => 'set up this account',
  dealership_updated: (d) => `changed the business’s ${and((d.fields ?? []).map((f: string) => FIELD[f] ?? f)) || 'details'}`,
  dealership_suspended: () => 'suspended this account',
  dealership_resumed: () => 'switched this account back on',
  invite_created: (d, who) => `invited ${who ?? 'someone'} as ${ROLE[d.role] ?? d.role}`,
  invite_cancelled: (_, who) => `cancelled the invite for ${who ?? 'someone'}`,
  invite_not_sent: (_, who) => `invited ${who ?? 'someone'}, but the email could not be sent, so the invite was cancelled`,
  link_used_invite: () => 'joined the team',
  link_used_reset: () => 'chose a new password with a link',
  link_used_support: (d) => `opened look-only support access: ${d.reason}`,
  support_link_created: (d) => `made a one-hour support link: ${d.reason}`,
  role_changed: (d, who) => `changed ${who ?? 'someone'} from ${ROLE[d.from] ?? d.from} to ${ROLE[d.to] ?? d.to}`,
  access_off: (_, who) => `switched off ${who ?? 'someone'}’s access`,
  access_on: (_, who) => `switched ${who ?? 'someone'}’s access back on`,
  work_handed_over: (d, who, name) => `moved ${who ?? 'someone'}’s open work to ${d.to ? name(d.to) : 'nobody yet'}: ${count(d.deals, 'deal')}, ${count(d.contacts, 'client')}, ${count(d.tasks, 'task')}${d.jobs ? `, ${count(d.jobs, 'unfinished job')}` : ''}`,
  reset_link_created: (_, who) => `made a password link for ${who ?? 'someone'}`,
  password_changed: () => 'changed their password',
  signed_out_everywhere: () => 'signed out everywhere',
  two_step_on: () => 'turned on two-step sign-in',
  two_step_off: (_, who) => `turned off two-step sign-in for ${who ?? 'someone'}`,
  recovery_codes_replaced: () => 'made new recovery codes',
  stage_added: (_, who) => `added the stage ${who ?? ''}`,
  stage_renamed: (_, who) => `renamed a stage, now ${who ?? ''}`,
  stages_reordered: () => 'changed the order of the pipeline stages',
  stage_archived: (d, who, name) => `archived the stage ${who ?? ''}${d.moved ? ` and moved ${count(d.moved, 'deal')} to ${name(d.to)}` : ''}`,
  key_created: (_, who) => `created the website key ${who ?? ''}`,
  key_revoked: (_, who) => `turned off the website key ${who ?? ''}`,
  contacts_imported: (d) => `imported a client list${typeof d.added === 'number' ? `: ${count(d.added, 'new client')}` : ''}`,
  contacts_merged: (_, who) => `combined two records of ${who ?? 'a client'}`,
  contact_archived: (_, who) => `archived ${who ?? 'a client'}`,
  contact_restored: (_, who) => `brought back ${who ?? 'a client'}`,
  do_not_contact_changed: (d, who) => `updated do-not-contact for ${who ?? 'a client'}${d.on?.length ? `: stop ${channels(d.on)}` : ''}${d.off?.length ? `: allow ${channels(d.off)}` : ''}`,
  contacts_exported: (d) => `downloaded the contact list${typeof d.contacts === 'number' ? ` (${count(d.contacts, 'client')})` : ''}`,
  dealership_exported: () => 'downloaded everything',
  person_exported: (_, who) => `downloaded everything about ${who ?? 'a client'}`,
  person_erased: () => 'permanently erased a client',
  deal_removed: (_, who) => `removed the deal ${who ?? ''}`,
  deal_restored: (_, who) => `brought back the deal ${who ?? ''}`,
  task_deleted: () => 'deleted a task',
  work_deleted: () => 'deleted a job from a client’s work list',
  draft_approved: (_, who) => `approved a draft for ${who ?? 'a client'}`,
  draft_rejected: (_, who) => `rejected a draft for ${who ?? 'a client'}`,
  agent_run_retried: () => 'had an agent try a job again',
  agents_paused: (d) => (d.agent === 'all' ? 'switched all agents off' : `switched the ${d.agent} agent off`),
  agents_resumed: (d) => (d.agent === 'all' ? 'switched all agents on' : `switched the ${d.agent} agent on`),
  meeting_deleted: () => 'deleted a meeting',
  contract_deleted: () => 'deleted a contract',
  client_agent_deleted: () => 'deleted an agent we run for a client',
};

export default function Activity() {
  const load = useLoad<Page>('/settings/activity');
  return <Loaded data={load.data} error={load.error} retry={load.reload}>{(d) => <Log first={d} />}</Loaded>;
}
function Log({ first }: { first: Page }) {
  const { tenant } = useMe(), act = useAct();
  const [older, setOlder] = useState<Page[]>([]);
  const pages = [first, ...older], last = pages.at(-1)!;
  const names = Object.assign({}, ...pages.map((p) => p.names)) as Record<string, string>;
  const name = (id: string) => (id === 'agency' ? 'AI Advanced Gen' : id === 'system' ? 'The app' : names[id] ?? 'Former teammate');
  const entries = pages.flatMap((p) => p.entries);
  return (
    <section className="card stack" aria-labelledby="log-title">
      <h2 id="log-title">Activity log</h2>
      <p className="muted">Who changed access, settings and data, newest first. Entries can’t be changed or removed in the app.</p>
      {!entries.length && <Empty title="Nothing yet" />}
      <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
        {entries.map((e) => (
          <li key={e.id} className="row" style={{ padding: '10px 0', borderTop: '1px solid var(--line)', justifyContent: 'space-between', alignItems: 'baseline', gap: '2px 16px' }}>
            <span style={{ flex: '1 1 260px', minWidth: 0, overflowWrap: 'anywhere' }}>
              <b style={{ color: 'var(--text)' }}>{name(e.actor)}</b> {(SAYS[e.action] ?? (() => e.action.replace(/_/g, ' ')))(e.detail ?? {}, e.target ? names[e.target] : undefined, name)}
            </span>
            <time className="muted num" dateTime={e.created_at}>{when(e.created_at, tenant.timezone)}</time>
          </li>
        ))}
      </ul>
      {last.more && <div><button className="btn" disabled={act.busy} onClick={() => act.run(async () => { const p = await api<Page>('GET', `/settings/activity?before=${last.entries.at(-1)!.id}`); setOlder((o) => [...o, p]); })}>{act.busy ? 'Loading…' : 'Show older'}</button></div>}
    </section>
  );
}
