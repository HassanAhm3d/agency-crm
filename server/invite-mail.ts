/*
 * Invites go to the invited address by email, never back to the person who made
 * them: otherwise a manager could invite an address they do not own, open the
 * link themselves and set that login's password. Without email settings (dev,
 * tests) the route still hands the link back, so a setup works without mail.
 */
import { config } from './config.js';
import { smtpTransport, type Transport } from './review/daily.js';

/** Tests set this to capture mail instead of sending it. undefined = the real settings. */
let override: Transport | null | undefined;
export function setInviteTransport(t: Transport | null | undefined) { override = t; }
/** null = no email settings: the link is returned to the inviter as before. */
export const inviteTransport = (): Transport | null => (override === undefined ? smtpTransport() : override);
export const invitesByEmail = () => (override === undefined ? !!config.mail.smtp : !!override);

const ROLE = { owner: 'an owner', manager: 'a manager', rep: 'a member' } as const;
const NAVY = '#182742', GOLD = '#B8973F', SOFT = '#5d6880', LINE = '#ece6d6', CREAM = '#faf7ef';
const esc = (v: unknown) => String(v ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!);
/** One line, no control characters: for the subject and the plain text. */
const flat = (v: string) => v.replace(/[\p{Cc}\u2028\u2029]+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 100);

export type InviteMail = { to: string; link: string; expiresAt: Date; inviter: string; account: string; role: keyof typeof ROLE; timezone: string };

export function buildInvite(i: InviteMail) {
  const account = flat(i.account), inviter = flat(i.inviter), role = ROLE[i.role];
  const until = new Intl.DateTimeFormat('en-CA', { timeZone: i.timezone, dateStyle: 'long', timeStyle: 'short' }).format(i.expiresAt);
  const zone = i.timezone.replace(/_/g, ' ');
  const subject = `You're invited to ${account} on the AI Advanced Gen CRM`;
  const lead = `${inviter} invited you to join ${account} as ${role}.`;
  const text = [
    lead, '',
    'Open this link to choose your password and sign in:', i.link, '',
    `It works once, until ${until} (${zone} time).`, '',
    "If you didn't expect this, ignore it. Nothing happens unless you open the link.",
  ].join('\n');
  const html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light"><title>${esc(subject)}</title></head>`
    + `<body style="margin:0;padding:0;background:${CREAM};">`
    + `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${CREAM};"><tr><td align="center" style="padding:24px 12px;">`
    + `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:600px;background:#ffffff;border:1px solid ${LINE};border-top:4px solid ${GOLD};font-family:Helvetica,Arial,sans-serif;color:${NAVY};">`
    + `<tr><td style="padding:28px 32px 0 32px;"><div style="font-size:12px;letter-spacing:2px;text-transform:uppercase;color:${GOLD};font-weight:700;">AI Advanced Gen CRM</div>`
    + `<h1 style="margin:8px 0 6px 0;font-size:24px;line-height:30px;color:${NAVY};font-weight:700;">You're invited to ${esc(account)}</h1>`
    + `<p style="margin:0;font-size:15px;line-height:22px;color:${NAVY};">${esc(lead)}</p></td></tr>`
    + `<tr><td style="padding:22px 32px 8px 32px;"><a href="${esc(i.link)}" style="display:inline-block;background:${GOLD};color:${NAVY};font-weight:700;font-size:15px;text-decoration:none;padding:12px 22px;border-radius:6px;">Choose your password</a></td></tr>`
    + `<tr><td style="padding:8px 32px 0 32px;font-size:13px;line-height:19px;color:${SOFT};">Or copy this link: <span style="word-break:break-all;">${esc(i.link)}</span></td></tr>`
    + `<tr><td style="padding:12px 32px 0 32px;font-size:14px;line-height:20px;color:${NAVY};">It works once, until ${esc(until)} (${esc(zone)} time).</td></tr>`
    + `<tr><td style="padding:16px 32px 28px 32px;font-size:12px;line-height:18px;color:${SOFT};">If you didn't expect this, ignore it. Nothing happens unless you open the link.</td></tr>`
    + `</table></td></tr></table></body></html>`;
  return { subject, text, html };
}

export async function sendInvite(t: Transport, i: InviteMail) {
  const m = buildInvite(i);
  await t.sendMail({ from: { name: config.mail.fromName, address: config.mail.from ?? '' }, to: [i.to], ...m });
}
