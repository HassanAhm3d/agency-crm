/*
 * Refuses passwords that are easy to guess. Used wherever a password is SET:
 * a new login from an invite, a reset link, My account, and staff logins in the CLI.
 *
 * server/common-passwords.txt is lower-case, one per line: all of SecLists'
 * "10k-most-common.txt" plus every entry of 10+ characters from its
 * "xato-net-10-million-passwords-100000.txt" (github.com/danielmiessler/SecLists,
 * MIT licence, fetched 2026-12-08).
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { PASSWORD_MIN } from './platform/core.js';

let common: Set<string> | null = null;
function list(): Set<string> {
  // Read once, on first use. Missing file = refuse to go on, never silently accept everything.
  common ??= new Set(readFileSync(path.join(process.cwd(), 'server', 'common-passwords.txt'), 'utf8').split('\n').map((l) => l.trim()).filter(Boolean));
  return common;
}
/** Loads the list now, so a missing file stops the app at start-up instead of at someone's first sign-up. */
export const loadPasswordList = () => list().size;

/** Why this password is refused, as a sentence for the person, or null if it is fine. */
export function weakPassword(password: string, email?: string | null): string | null {
  if (password.length < PASSWORD_MIN) return `Use at least ${PASSWORD_MIN} characters.`;
  const lower = password.toLowerCase();
  if (lower.includes('password')) return 'Leave the word "password" out of your password.';
  const name = (email ?? '').toLowerCase().split('@')[0]!.split('+')[0]!;
  const parts = [name, ...name.split(/[._-]+/)].filter((p) => p.length >= 4);
  if (parts.some((p) => lower.includes(p))) return 'Leave your email name out of your password.';
  const squashed = lower.replace(/\s+/g, '');
  if (list().has(lower) || list().has(squashed)) return 'That password is on a list of passwords many people use. Choose another.';
  return null;
}
