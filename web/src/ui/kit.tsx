import { createContext, useCallback, useContext, useEffect, useRef, useState, type CSSProperties, type FormEvent, type ReactNode } from 'react';
import { personColor } from '../api';

export const color = (c: string) => ({ '--c': c }) as CSSProperties;

/** Line icons, one style throughout. */
const PATHS = {
  globe: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18ZM3 12h18M12 3c2.5 2.6 3.8 5.6 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.6-3.8-9S9.500 5.600 12 3Z',
  board: 'M4 5h4v14H4zM10 5h4v9h-4zM16 5h4v11h-4z',
  people: 'M9 11a3.500 3.500 0 1 0 0-7 3.500 3.500 0 0 0 0 7ZM2.500 20c.5-3.600 3-5.500 6.500-5.500s6 1.900 6.500 5.500M16 4.500a3.500 3.500 0 0 1 0 6.200M18 14.800c2 .7 3.200 2.500 3.500 5.200',
  check: 'M4 12.500l5 5L20 6.500',
  tasks: 'M4 6.500l1.500 1.500L8 5M4 13l1.500 1.500L8 11.500M4 19.500L5.500 21 8 18M11.500 6.500H20M11.500 13H20M11.500 19.500H20',
  agents: 'M12 9a2.500 2.500 0 1 0 0-5 2.500 2.500 0 0 0 0 5ZM5.500 20a2.500 2.500 0 1 0 0-5 2.500 2.500 0 0 0 0 5ZM18.500 20a2.500 2.500 0 1 0 0-5 2.500 2.500 0 0 0 0 5ZM10.800 8.700l-4.100 6.600M13.200 8.700l4.100 6.600M8 17.500h8',
  chart: 'M4 20V10M10 20V4M16 20v-7M21 20H3',
  gear: 'M12 15.200a3.200 3.200 0 1 0 0-6.400 3.200 3.200 0 0 0 0 6.400ZM12 3v2.500M12 18.500V21M3 12h2.500M18.500 12H21M5.600 5.600l1.800 1.800M16.600 16.600l1.800 1.800M18.400 5.600l-1.800 1.800M7.400 16.600l-1.800 1.800',
  out: 'M10 4H5v16h5M14.500 8l4 4-4 4M18 12H9.500',
  plus: 'M12 5v14M5 12h14',
  x: 'M6 6l12 12M18 6L6 18',
  back: 'M19 12H5M11 6l-6 6 6 6',
  phone: 'M5 4h4l1.500 5-2.500 1.500a12 12 0 0 0 5.500 5.500L15 13.500 20 15v4c0 .6-.4 1-1 1C10.700 20 4 13.300 4 5c0-.6.400-1 1-1Z',
  mail: 'M4 6h16v12H4zM4 7l8 6 8-6',
  clock: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM12 7v5l3.500 2',
  alert: 'M12 4l9 16H3zM12 10v4.500M12 17.300v.2',
  star: 'M12 4l2.400 5 5.600.7-4.100 3.800 1.100 5.500-5-2.700L7 19l1.100-5.500L4 9.700 9.600 9z',
  dollar: 'M12 3v18M16.500 7.500C15.700 6 14 5.500 12 5.500c-2.500 0-4.300 1.100-4.300 3 0 4.300 9 2.200 9 6.800 0 2-2 3.200-4.700 3.200-2.300 0-4-.8-4.800-2.500',
} as const;
export type IconName = keyof typeof PATHS;
export const Icon = ({ name }: { name: IconName }) => (
  <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={PATHS[name]} /></svg>
);

export const Field = ({ label, children }: { label: string; children: ReactNode }) => <label className="field"><span>{label}</span>{children}</label>;
export const Avatar = ({ id, name }: { id: string; name: string }) => (
  <span className="avatar" style={color(personColor(id))} title={name} aria-label={name}>{name.split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase()}</span>
);
export const Stat = ({ icon, tint, label, value }: { icon: IconName; tint: string; label: string; value: ReactNode }) => (
  <div className="stat" style={color(tint)}><span className="tile"><Icon name={icon} /></span><div><b className="num">{value}</b><span className="muted">{label}</span></div></div>
);
export const Empty = ({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) => <div className="empty"><h2>{title}</h2>{children && <p>{children}</p>}{action}</div>;

/** Loading and failure, so no page ever sits blank. */
export function Loaded<T>({ data, error, retry, children }: { data: T | null; error: string | null; retry: () => void; children: (d: T) => ReactNode }) {
  if (data) return <>{children(data)}</>;
  if (error) return <Empty title="That didn't load" action={<button className="btn" onClick={retry}>Try again</button>}>{error}</Empty>;
  return <div className="empty"><div className="spin" role="status" aria-label="Loading" /></div>;
}

/** Native dialog: focus trap, Escape and inert background come with it. */
export function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d || d.open) return;
    const first = document.activeElement; // where autoFocus put it; showModal would move it to Close
    d.showModal();
    if (first instanceof HTMLElement && d.contains(first)) first.focus();
  }, []);
  return (
    <dialog ref={ref} className="dialog" onClose={onClose} onCancel={onClose} aria-label={title}>
      <div className="inner">
        <header><h2>{title}</h2><button type="button" className="btn small ghost" onClick={onClose} aria-label="Close"><Icon name="x" /></button></header>
        {children}
      </div>
    </dialog>
  );
}

/** A form that blocks double submits and shows the server's message by the button. */
export function Form({ onSubmit, submit, children, extra }: { onSubmit: (f: Record<string, string>) => Promise<unknown>; submit: string; children: ReactNode; extra?: ReactNode }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const go = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (busy) return;
    const f = Object.fromEntries([...new FormData(e.currentTarget)].map(([k, v]) => [k, String(v)]));
    setBusy(true); setError(null);
    try { await onSubmit(f); } catch (x) { setError((x as Error).message); } finally { setBusy(false); }
  };
  return (
    <form className="stack" onSubmit={go}>
      {children}
      {error && <p className="error" role="alert">{error}</p>}
      <div className="row"><button className="btn primary" disabled={busy}>{busy ? 'Working…' : submit}</button>{extra}</div>
    </form>
  );
}

type Say = (text: string, bad?: boolean) => void;
const ToastContext = createContext<Say>(() => {});
/** `const say = useToast(); say('Saved')`. Pass true for a failure. */
export const useToast = () => useContext(ToastContext);
export function Toasts({ children }: { children: ReactNode }) {
  const [list, set] = useState<{ id: number; text: string; bad: boolean }[]>([]);
  const next = useRef(0);
  const say = useCallback<Say>((text, bad = false) => {
    const id = next.current++;
    set((l) => [...l.slice(-2), { id, text, bad }]);
    setTimeout(() => set((l) => l.filter((t) => t.id !== id)), bad ? 7000 : 3500);
  }, []);
  return <ToastContext.Provider value={say}>{children}<div className="toasts" role="status" aria-live="polite">{list.map((t) => <div key={t.id} className={`toast${t.bad ? ' bad' : ''}`}>{t.text}</div>)}</div></ToastContext.Provider>;
}
