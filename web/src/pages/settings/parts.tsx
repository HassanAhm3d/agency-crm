import { useRef, useState } from 'react';
import { useToast } from '../../ui/kit';

export const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Runs a button's action once at a time. A returned string is said as a toast; failures too, or kept in `error` when `inline`. */
export function useAct() {
  const say = useToast();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (fn: () => Promise<string | void>, inline = false) => {
    if (busy) return;
    setBusy(true); setError(null);
    try { const t = await fn(); if (t) say(t); } catch (e) { if (inline) setError((e as Error).message); else say((e as Error).message, true); } finally { setBusy(false); }
  };
  return { busy, error, run };
}

/** `ref={focusFirst}` in a dialog. autoFocus loses: showModal runs after it and focuses the Close button. */
export const focusFirst = (el: HTMLInputElement | null) => { if (el) setTimeout(() => el.focus()); };

/** Something shown once: select-all on focus, and a copy button that says whether it worked. */
export function CopyBox({ value, label, block }: { value: string; label: string; block?: boolean }) {
  const ref = useRef<HTMLInputElement & HTMLTextAreaElement>(null);
  const [note, setNote] = useState('');
  const copy = async () => {
    try { await navigator.clipboard.writeText(value); setNote('Copied'); } catch { ref.current?.focus(); ref.current?.select(); setNote('Selected. Copy it with Ctrl+C, or press and hold.'); }
  };
  const common = { ref, value, readOnly: true, 'aria-label': label, className: 'input', onFocus: () => ref.current?.select(), spellCheck: false };
  return (
    <div className="stack" style={{ gap: 8 }}>
      {block ? <textarea {...common} rows={14} style={{ fontFamily: 'ui-monospace, Consolas, monospace', fontSize: 13, resize: 'vertical' }} /> : <input {...common} />}
      <div className="row"><button type="button" className={`btn${block ? '' : ' primary'}`} onClick={copy}>Copy {label.toLowerCase()}</button><span role="status" className="muted">{note}</span></div>
    </div>
  );
}
