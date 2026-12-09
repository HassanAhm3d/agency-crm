/* Dragging cards with pointer events, by mouse and by touch. */
import { useEffect, useRef, useState, type PointerEvent as Down } from 'react';

/** Where the card would land. Neighbours are null at the edges of a column. */
export type Spot = { stage: string; after: string | null; before: string | null };
type Grab = { id: string; pointer: number; el: HTMLElement; touch: boolean; x0: number; y0: number; x: number; y: number; dx: number; dy: number; on: boolean; timer?: number; frame?: number };

/**
 * A mouse drags after moving 5px. A finger has to hold still for a moment
 * first, so a swipe still scrolls. Cards carry data-deal, columns (and the
 * stage buttons on a phone) carry data-stage.
 */
export function useDrag(onDrop: (id: string, spot: Spot) => void) {
  const grab = useRef<Grab | null>(null), ghost = useRef<HTMLDivElement>(null), board = useRef<HTMLDivElement>(null);
  const [held, setHeld] = useState<{ id: string; width: number } | null>(null);
  const [spot, setSpot] = useState<Spot | null>(null);
  const latest = useRef<Spot | null>(null), drop = useRef(onDrop);
  useEffect(() => { drop.current = onDrop; });

  useEffect(() => {
    const aim = (g: Grab) => {
      const col = document.elementFromPoint(g.x, g.y)?.closest<HTMLElement>('[data-stage]');
      let next: Spot | null = null;
      if (col) {
        const cards = [...col.querySelectorAll<HTMLElement>('[data-deal]')].filter((c) => c.dataset.deal !== g.id);
        const i = cards.findIndex((c) => { const r = c.getBoundingClientRect(); return r.top + r.height / 2 > g.y; });
        const at = i < 0 ? cards.length : i;
        next = { stage: col.dataset.stage!, after: cards[at - 1]?.dataset.deal ?? null, before: cards[at]?.dataset.deal ?? null };
      }
      const was = latest.current;
      if (was?.stage !== next?.stage || was?.after !== next?.after || was?.before !== next?.before) { latest.current = next; setSpot(next); }
    };
    const paint = (g: Grab) => { if (ghost.current) ghost.current.style.transform = `translate(${g.x - g.dx}px, ${g.y - g.dy}px) rotate(1.5deg)`; };
    /** Scrolls the board sideways, a column, or the page while the card is held near an edge. */
    const tick = () => {
      const g = grab.current;
      if (!g?.on) return;
      const push = (at: number, from: number, to: number) => (at < from + 56 ? -1 : at > to - 56 ? 1 : 0) * 11;
      const b = board.current;
      if (b && b.scrollWidth > b.clientWidth) { const r = b.getBoundingClientRect(); b.scrollLeft += push(g.x, r.left, r.right); }
      const list = document.elementFromPoint(g.x, g.y)?.closest<HTMLElement>('[data-scroll]');
      if (list && list.scrollHeight > list.clientHeight + 1) { const r = list.getBoundingClientRect(); list.scrollTop += push(g.y, r.top, r.bottom); }
      else if (g.touch) scrollBy(0, push(g.y, 40, innerHeight - 70));
      paint(g); aim(g);
      g.frame = requestAnimationFrame(tick);
    };
    const start = (g: Grab) => {
      g.on = true;
      const r = g.el.getBoundingClientRect();
      g.dx = g.x - r.left; g.dy = g.y - r.top;
      setHeld({ id: g.id, width: r.width });
      getSelection()?.removeAllRanges();
      if (g.touch) navigator.vibrate?.(12);
      g.frame = requestAnimationFrame(tick);
    };
    const end = (done: boolean) => {
      const g = grab.current;
      if (!g) return;
      grab.current = null;
      clearTimeout(g.timer);
      if (!g.on) return;
      cancelAnimationFrame(g.frame!);
      const to = latest.current;
      latest.current = null; setSpot(null); setHeld(null);
      // The click that follows a drag must not open the client.
      const eat = (e: MouseEvent) => { e.preventDefault(); e.stopPropagation(); };
      addEventListener('click', eat, { capture: true, once: true });
      setTimeout(() => removeEventListener('click', eat, { capture: true }), 60);
      if (done && to) drop.current(g.id, to);
    };
    const move = (e: PointerEvent) => {
      const g = grab.current;
      if (!g || e.pointerId !== g.pointer) return;
      g.x = e.clientX; g.y = e.clientY;
      if (g.on) return;
      const far = Math.hypot(g.x - g.x0, g.y - g.y0);
      if (g.touch) { if (far > 8) end(false); } else if (far > 5) start(g);
    };
    const up = (e: PointerEvent) => {
      const g = grab.current;
      if (!g || e.pointerId !== g.pointer) return;
      if (g.on && e.type === 'pointerup') { g.x = e.clientX; g.y = e.clientY; aim(g); }
      end(e.type === 'pointerup');
    };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape' && grab.current?.on) { e.preventDefault(); end(false); } };
    const still = (e: Event) => { if (grab.current?.on) e.preventDefault(); }; // holds the page while a finger drags
    const menu = (e: Event) => { if (grab.current?.touch) e.preventDefault(); }; // long press would open the link menu
    const hold = (e: Event) => { const g = grab.current; if (g?.touch && !g.on && g.timer === undefined) g.timer = window.setTimeout(() => { if (grab.current === g) start(g); }, 230); };
    const blur = () => end(false);
    addEventListener('pointermove', move); addEventListener('pointerup', up); addEventListener('pointercancel', up); addEventListener('pointerdown', hold);
    addEventListener('keydown', key); addEventListener('blur', blur); addEventListener('contextmenu', menu);
    document.addEventListener('touchmove', still, { passive: false });
    return () => {
      end(false);
      removeEventListener('pointermove', move); removeEventListener('pointerup', up); removeEventListener('pointercancel', up); removeEventListener('pointerdown', hold);
      removeEventListener('keydown', key); removeEventListener('blur', blur); removeEventListener('contextmenu', menu);
      document.removeEventListener('touchmove', still);
    };
  }, []);

  const grabCard = (e: Down<HTMLElement>, id: string) => {
    if (grab.current || !e.isPrimary || e.button !== 0 || (e.target as HTMLElement).closest('button')) return;
    grab.current = { id, pointer: e.pointerId, el: e.currentTarget, touch: e.pointerType !== 'mouse', x0: e.clientX, y0: e.clientY, x: e.clientX, y: e.clientY, dx: 0, dy: 0, on: false };
  };
  return { held, spot, ghost, board, grabCard, busy: () => !!grab.current };
}
