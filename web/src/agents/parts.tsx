/* Small pieces shared by the panels and the list, in the gold look. */
import type { CSSProperties, ReactNode } from 'react';
import type { AgentInfo, Look } from './data';
import { NodeIcon, type IconKey } from './icons';
import css from './agents.module.css';

/** Status colours of the gold look. Idle, paused and "not reporting" are the quiet text colour. */
export const LOOK_COLOR: Record<Look, string> = { working: '#5cc497', waiting: '#e9a640', stuck: '#e0576b', paused: '#a39c86', idle: '#a39c86', silent: '#a39c86' };
/** The ring around an agent's disc: none when idle. */
const RING: Record<Look, string> = { working: '#5cc497', waiting: '#e9a640', stuck: '#e0576b', paused: '#4a5060', idle: 'transparent', silent: 'transparent' };

export const lookOf = (a: AgentInfo, busy = false): Look => (a.state === 'paused' ? 'paused' : busy || a.state === 'working' ? 'working' : a.state);

export const Orb = ({ icon, look = 'idle', big }: { icon: IconKey; look?: Look; big?: boolean }) => (
  <span className={css.orb} data-big={big || undefined} data-look={look} style={{ '--ring': RING[look] } as CSSProperties}><NodeIcon name={icon} /></span>
);
export const Chip = ({ c, children }: { c: string; children: ReactNode }) => <span className={css.chip} style={{ '--c': c } as CSSProperties}>{children}</span>;
export const Kpi = ({ n, label, c }: { n: ReactNode; label: string; c?: string }) => (
  <div className={css.kpi}><b className="num" style={c ? { color: c } : undefined}>{n}</b><span>{label}</span></div>
);
