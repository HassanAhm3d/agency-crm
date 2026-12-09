/*
 * The stand-in used on sample accounts when there is no AI key. Plain rules,
 * no AI, cost nothing. It gets the same facts as the model and its answers go
 * through the same checks. The worker never uses it on a real account.
 */
import { BUSINESS } from '../config.js';
import type { LeadAnswer, LeadFacts, ManagerAnswer, ManagerFacts, WriteAnswer, WriteFacts } from './jobs.js';

type Service = keyof typeof BUSINESS.services;
const SIGNS: [Service, RegExp][] = [
  ['website', /\b(web ?sites?|landing pages?|web ?pages?|online (store|shop)|redesign)\b/i], ['ai_agent', /\b(chat ?bots?|ai (agent|assistant|receptionist)s?|voice agent)\b/i],
  ['automation', /\b(automat\w*|workflows?|follow-?ups?|reminders?|crm|booking)\b/i], ['ads', /\b(ads?|advertis\w*|google|facebook|instagram|campaigns?)\b/i],
  ['video', /\b(videos?|reels?|filming)\b/i], ['branding', /\b(brand\w*|logos?)\b/i],
];
const list = (l: string[]) => (l.length > 1 ? `${l.slice(0, -1).join(', ')} and ${l.at(-1)}` : l[0] ?? '');

export function practiceLead(f: LeadFacts): LeadAnswer {
  const text = f.inquiries.map((i) => `${i.asked_about ?? ''} ${i.message ?? ''}`).join(' '), found = SIGNS.filter(([, re]) => re.test(text)).map(([s]) => s);
  const asked = f.inquiries.find((i) => i.asked_about)?.asked_about, named = list(found.map((s) => BUSINESS.services[s]));
  return {
    services: found.length ? found : ['other'],
    need: (asked || named || 'Not clear yet').replace(/^[a-z]/, (c) => c.toUpperCase()),
    size: found.length > 2 ? 'large' : found.length === 2 ? 'medium' : found.length ? 'small' : 'unknown',
    timing: /\b(asap|today|tomorrow|this week|urgent\w*|right away|ready to start)\b/i.test(text) ? 'now'
      : /\b(this month|next month|soon|weeks)\b/i.test(text) ? 'soon' : /\b(later|next year|just looking|no rush|eventually)\b/i.test(text) ? 'later' : 'unknown',
  };
}

export function practiceWrite(f: WriteFacts): WriteAnswer {
  const hi = `Hi ${f.customer_first_name || 'there'},`, about = f.need && !/[.@/]/.test(f.need) ? ` about “${f.need.slice(0, 80)}”` : '';
  if (f.quiet_for_days !== null) return {
    message: `${hi} I wanted to check in${about}. Is this still something you are looking at? If it is, I am happy to set up a short call and go through any questions. If the timing is not right, just tell me and I will leave it there.`,
    why: 'Checks whether they are still interested and makes it easy to say no.',
  };
  const cost = /\b(price|pricing|cost|how much|budget|quote)\b|\$/i.test(f.inquiries.map((i) => i.message ?? '').join(' '));
  return {
    message: `${hi} thanks for getting in touch${about}.${cost ? ' What it costs depends on what you need, so I would rather ask a few questions first than guess.' : ''} Could we have a short call, so I can hear how things work at your business today and what you would like to change? Which day suits you?`,
    why: `Thanks them and asks for a call.${cost ? ' They asked about cost; the draft leaves that for the call.' : ''}`,
  };
}

export function practiceManager(f: ManagerFacts): ManagerAnswer {
  const n = (x: number, one: string, many = `${one}s`) => `${x} ${x === 1 ? one : many}`;
  return { summary: [
    `${n(f.new_inquiries, 'new inquiry', 'new inquiries')} since yesterday; ${f.inquiries_unanswered} still without an answer.`,
    f.quiet_proposals ? `${n(f.quiet_proposals, 'proposal or conversation has', 'proposals and conversations have')} gone quiet.` : 'No proposal has gone quiet.',
    f.work_waiting.length ? `Client work waiting or stuck: ${list(f.work_waiting.map((w) => `${w.who} (${n(w.days, 'day')})`))}.` : 'No client work is waiting or stuck.',
    f.drafts_to_approve || f.tasks_overdue ? `To do: ${n(f.drafts_to_approve, 'draft')} to check and ${n(f.tasks_overdue, 'overdue task')}.` : '',
    f.who_to_call.length ? `Call first: ${list(f.who_to_call.map((w) => `${w.who} (${w.why})`))}.` : 'Nobody is waiting for a call.',
  ].filter(Boolean).join('\n') };
}
