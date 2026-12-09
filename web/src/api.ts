import { createContext, useCallback, useContext, useEffect, useState } from 'react';

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string) { super(message); }
}
/** The dealership this tab shows. Tabs share one sign-in, so every request says which one it means. */
let showing: string | null = null;
export const showDealership = (id: string | null) => { showing = id; };
export const dealershipHeader = (): Record<string, string> => (showing ? { 'X-Dealership': showing } : {});
/** Throws ApiError with a message that is fine to show to the person. */
export async function api<T = any>(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api${path}`, { method, headers: { ...dealershipHeader(), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch { throw new ApiError(0, 'offline', 'Could not reach the server. Check your connection.'); }
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    if (res.status === 401 && data?.error === 'signed_out') window.dispatchEvent(new Event('signed-out'));
    if (data?.error === 'other_dealership') window.dispatchEvent(new Event('other-dealership'));
    throw new ApiError(res.status, data?.error ?? 'error', data?.message ?? 'Something went wrong. Please try again.');
  }
  return data as T;
}
/** Loads on mount and when `path` changes. `reload` refetches without blanking the page. */
export function useLoad<T = any>(path: string | null) {
  const [state, set] = useState<{ path: string | null; data: T | null; error: string | null }>({ path, data: null, error: null });
  const [n, bump] = useState(0);
  useEffect(() => {
    if (!path) return;
    let live = true;
    api<T>('GET', path).then((data) => live && set({ path, data, error: null }), (e) => live && set((s) => ({ path, data: s.path === path ? s.data : null, error: e.message })));
    return () => { live = false; };
  }, [path, n]);
  const reload = useCallback(() => bump((x) => x + 1), []);
  return { data: state.path === path ? state.data : null, error: state.path === path ? state.error : null, reload };
}

export type Role = 'owner' | 'manager' | 'rep';
export type Stage = { id: string; name: string; position: number; kind: 'open' | 'won' | 'lost' };
export type Member = { id: string; name: string; email: string; role: Role; active: boolean };
export type Me = {
  user: { id: string; name: string; email: string; role: Role };
  tenant: { id: string; name: string; timezone: string; city: string | null; mailing_address: string | null; is_demo: boolean };
  support: string | null;
  members: Member[];
  dealerships: { id: string; name: string }[];
  stages: Stage[];
  cities: [string, string, number, number][];
};
export const MeContext = createContext<{ me: Me; reloadMe: () => void } | null>(null);
export function useMe() {
  const c = useContext(MeContext);
  if (!c) throw new Error('useMe outside the signed-in app');
  const rank = { rep: 1, manager: 2, owner: 3 };
  return {
    ...c.me, reloadMe: c.reloadMe,
    can: (role: Role) => !c.me.support && rank[c.me.user.role] >= rank[role],
    /** Mirrors the server rule: reps change only their own and unassigned records. */
    canEdit: (assignedTo: string | null) => !c.me.support && (c.me.user.role !== 'rep' || assignedTo === null || assignedTo === c.me.user.id),
    nameOf: (id: string | null | undefined) => (id ? c.me.members.find((m) => m.id === id)?.name ?? 'Former teammate' : 'Unassigned'),
  };
}

/* ── formatting ─────────────────────────────────────────────────────────── */
const cad = new Intl.NumberFormat('en-CA', { style: 'currency', currency: 'CAD', maximumFractionDigits: 0 });
export const money = (cents: number) => cad.format(cents / 100);
export const shortMoney = (cents: number) => { const d = cents / 100; return d >= 1e6 ? `$${(d / 1e6).toFixed(1)}M` : d >= 1e3 ? `$${Math.round(d / 1e3)}k` : `$${Math.round(d)}`; };
export function ago(iso: string) {
  const m = Math.round((Date.now() - +new Date(iso)) / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  if (m < 1440) return `${Math.round(m / 60)} h ago`;
  const d = Math.round(m / 1440);
  return d === 1 ? 'yesterday' : d < 30 ? `${d} days ago` : new Date(iso).toLocaleDateString('en-CA', { month: 'short', day: 'numeric', year: 'numeric' });
}
export const when = (iso: string, timeZone: string) => new Date(iso).toLocaleString('en-CA', { timeZone, weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
export const phoneText = (p: string | null) => p?.replace(/^\+1(\d{3})(\d{3})(\d{4})$/, '($1) $2-$3') ?? '';
export const SOURCE_LABEL: Record<string, string> = { website: 'Website', phone: 'Phone', facebook: 'Facebook', instagram: 'Instagram', walk_in: 'In person', referral: 'Referral', import: 'Import', manual: 'Added by hand' };
/** One colour per stage everywhere: board, globe, map, reports. */
export function stageColor(s: { kind: string | null; position?: number | null } | null | undefined) {
  if (!s?.kind) return '#8b93a7';
  if (s.kind === 'won') return '#4ec26a';
  if (s.kind === 'lost') return '#e0576b';
  return ['#f2a33c', '#38bdf8', '#3b6ef5', '#a77bf3'][(s.position ?? 0) % 4]!;
}
const PEOPLE = ['#3263e6', '#2f8f49', '#a8650f', '#b23c50', '#7d4fd0', '#1580ab'];
export const personColor = (id: string) => PEOPLE[[...id].reduce((n, ch) => (n * 31 + ch.charCodeAt(0)) >>> 0, 7) % PEOPLE.length]!;
