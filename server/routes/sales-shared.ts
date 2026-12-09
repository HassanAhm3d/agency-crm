// Small rules shared by the contacts and deals routes.
import { z } from 'zod';
import type { Db } from '../db.js';
import { atLeast, forbidden, invalid, type Ctx } from '../http.js';
import { listMembers } from '../platform/core.js';

/** Trimmed text with a length cap. NUL is removed because Postgres cannot store it. */
export const text = (max: number) => z.string().max(max).transform((s) => s.replaceAll('\0', '').trim());
export const required = (max: number) => text(max).refine((s) => s.length > 0, 'this is needed');
/** Optional text: missing stays missing, blank or null clears. */
export const optional = (max: number) => text(max).nullable().optional().transform((s) => (s === undefined ? undefined : s || null));
export const cents = z.number().int().min(0).max(100_000_000_000);
/** No characters that could add recipients or text to a mailto: link. */
export const looksLikeEmail = (s: string) => s.length <= 200 && /^[^\s@,;:<>()"\\?&%#/]+@[^\s@,;:<>()"\\?&%#/]+\.[^\s@,;:<>()"\\?&%#/.]+$/.test(s);

/** The caller may already change the record; this decides who it may be given to. */
export async function assertCanAssign(c: Ctx, from: string | null, to: string | null) {
  if (to === from || to === null || to === c.user.id) return;
  if (!atLeast(c.user.role, 'manager')) throw forbidden('Only a manager can give this to someone else.');
  if (!(await listMembers(c.tenant.id)).some((m) => m.id === to && m.active)) throw invalid('Pick someone on your team.');
}
export const nameOf = async (c: Ctx, id: string | null) => (id ? (await listMembers(c.tenant.id)).find((m) => m.id === id)?.name ?? 'a teammate' : 'nobody');

/** Imports and merges touch many records, so they take turns. Take this before any other lock. */
export const lockBulk = (db: Db) => db.query(`SELECT pg_advisory_xact_lock(hashtextextended(app_tenant()::text || 'bulk', 0))`);
/** The same locks, in the same order, as createLead: nobody can add or match these people until we commit. */
export async function lockPeople(db: Db, people: { email: string | null; phone: string | null }[]) {
  const keys = new Set(people.flatMap((p) => [p.email && `e:${p.email}`, p.phone && `p:${p.phone}`]).filter((k): k is string => !!k));
  await db.query(`SELECT pg_advisory_xact_lock(hashtextextended(app_tenant()::text || k, 0)) FROM unnest($1::text[]) k`, [[...keys].sort()]);
}
export const likeText = (s: string) => `%${s.replace(/[\\%_]/g, '\\$&')}%`;
/** Without "ext. 12". Only for text already cut to a sane length: the pattern is slow on long runs of spaces. */
export const withoutExtension = (s: string) => s.replace(/\s*(x|ext\.?|extension)\s*\d+\s*$/i, '');
/** Digits to look for when what was typed is (part of) a phone number, in any format. */
export function phoneDigits(s: string): string | null {
  const t = withoutExtension(s.slice(0, 100));
  const d = t.replace(/\D/g, '');
  return d.length >= 3 && /^[\d\s()+.\-/]+$/.test(t) ? d : null;
}
