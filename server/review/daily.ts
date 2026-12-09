/*
 * Sends the end-of-day email at 18:00 in each account's own timezone. The day
 * is written down (daily_reviews) BEFORE the email goes out, in a statement
 * only one server can win, so a restart or a second server never sends it
 * twice. A failed send is tried again later that evening.
 */
import nodemailer from 'nodemailer';
import { config } from '../config.js';
import { withTenant } from '../db.js';
import { ownerEmails, reviewTenants, type ReviewTenant } from '../platform/review.js';
import { buildReview, type Review } from './build.js';

export const HOUR = 18, MAX_TRIES = 3, RETRY_MINUTES = 15;
export type Mail = { from: { name: string; address: string }; to: string[]; subject: string; text: string; html: string };
export type Transport = { sendMail(m: Mail): Promise<unknown> };

/** Gmail over SMTP from the CRM_SMTP_* settings, or null when they are not set. */
export function smtpTransport(): Transport | null {
  const s = config.mail.smtp;
  if (!s) return null;
  return nodemailer.createTransport({ host: s.host, port: s.port, secure: s.port === 465, requireTLS: s.port !== 465, auth: { user: s.user, pass: s.pass }, connectionTimeout: 20_000, greetingTimeout: 20_000, socketTimeout: 30_000 });
}

/** Never an address, a password or the server's raw answer: they can quote both. */
function plainError(e: unknown): string {
  const code = (e as { code?: string })?.code ?? '';
  if (code === 'EAUTH') return 'The email login was refused. Check CRM_SMTP_USER and the app password.';
  if (['ECONNECTION', 'ETIMEDOUT', 'ESOCKET', 'EDNS', 'ECONNREFUSED'].includes(code)) return 'Could not reach the email server.';
  if (code === 'EENVELOPE') return 'The email server refused the addresses.';
  if (code === 'EMESSAGE') return 'The email server refused the message.';
  return 'The email could not be sent.';
}

/** Sends one review to the account's owners. Returns how many it went to. */
export async function sendReview(tenant: ReviewTenant, transport: Transport, review?: Review): Promise<number> {
  const to = await ownerEmails(tenant.id);
  if (!to.length) throw Object.assign(new Error('nobody to send to'), { code: 'NO_OWNERS' });
  const r = review ?? (await buildReview(tenant));
  await transport.sendMail({ from: { name: config.mail.fromName, address: config.mail.from ?? '' }, to, subject: r.subject, text: r.text, html: r.html });
  return to.length;
}

export type ReviewOptions = {
  /** null = no email settings. Defaults to Gmail from the environment. */
  transport?: Transport | null;
  /** Ignore the hour, for tests. */ anytime?: boolean;
  onlyTenant?: string;
};

export function createReviews(o: ReviewOptions = {}) {
  const transport = o.transport === undefined ? smtpTransport() : o.transport;
  let said = '', timer: NodeJS.Timeout | null = null, ticking: Promise<unknown> = Promise.resolve(), stopped = false;

  /** Takes today's turn for this account, or null when it is not time, already done, or another server has it. */
  const claim = (t: ReviewTenant) => withTenant(t.id, async (db) => {
    const first = await db.one(
      `INSERT INTO daily_reviews (day) SELECT (now() AT TIME ZONE $1)::date WHERE $2 OR extract(hour FROM now() AT TIME ZONE $1) >= $3
       ON CONFLICT (tenant_id, day) DO NOTHING RETURNING day::text`, [t.timezone, !!o.anytime, HOUR]);
    if (first) return first.day as string;
    const again = await db.one(
      `UPDATE daily_reviews SET status = 'sending', tries = tries + 1, last_try_at = now(), error = NULL
       WHERE day = (now() AT TIME ZONE $1)::date AND status = 'failed' AND tries < $2 AND last_try_at < now() - make_interval(mins => $3) RETURNING day::text`, [t.timezone, MAX_TRIES, RETRY_MINUTES]);
    return (again?.day as string | undefined) ?? null;
  });

  async function one(t: ReviewTenant, mail: Transport): Promise<'sent' | 'failed' | null> {
    const day = await claim(t);
    if (!day) return null;
    try {
      const n = await sendReview(t, mail);
      await withTenant(t.id, (db) => db.query(`UPDATE daily_reviews SET status = 'sent', sent_at = now(), recipients = $2 WHERE day = $1::date`, [day, n]));
      return 'sent';
    } catch (e) {
      const none = (e as { code?: string }).code === 'NO_OWNERS';
      const why = none ? 'There is no owner to send it to.' : plainError(e);
      console.error(`[review] not sent for ${t.id}: ${why}`);
      // No owner will not fix itself tonight: no more tries.
      await withTenant(t.id, (db) => db.query(`UPDATE daily_reviews SET status = 'failed', error = $2, tries = CASE WHEN $3 THEN ${MAX_TRIES} ELSE tries END WHERE day = $1::date`, [day, why, none]));
      return 'failed';
    }
  }

  async function tick(): Promise<Record<string, 'sent' | 'failed'>> {
    const done: Record<string, 'sent' | 'failed'> = {};
    if (!transport) {
      const today = new Date().toISOString().slice(0, 10);
      if (said !== today) { said = today; console.log('[review] CRM_SMTP_USER / CRM_SMTP_PASS are not set, so the end-of-day email is not sent.'); }
      return done;
    }
    for (const t of (await reviewTenants()).filter((x) => !o.onlyTenant || x.id === o.onlyTenant)) {
      if (stopped) break;
      // One account's trouble must not stop the others.
      try { const r = await one(t, transport); if (r) done[t.id] = r; } catch (e) { console.error(`[review] ${t.id}: ${(e as { code?: string }).code ?? (e as Error).name}`); }
    }
    return done;
  }

  return {
    tick: () => { const p = ticking.then(tick); ticking = p.catch(() => {}); return p; },
    start(everyMs = 5 * 60_000) {
      const go = async () => { await this.tick().catch((e) => console.error(`[review] ${(e as Error).name}`)); if (!stopped) timer = setTimeout(go, everyMs); };
      timer = setTimeout(go, 15_000);
    },
    async stop() { stopped = true; if (timer) clearTimeout(timer); await ticking; },
  };
}
