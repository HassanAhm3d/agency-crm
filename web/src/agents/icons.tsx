import type { NodeKey } from './data';
/* One line style for the panel, the list and the canvas map (which draws these same paths). */
export type IconKey = NodeKey | 'client';
export const PATHS: Record<IconKey, string> = {
  lead: 'M3 13h5l2 3h4l2-3h5M5.5 5h13L21 13v6H3v-6z',
  reply: 'M4 5h16v11H10l-6 4z',
  followup: 'M12 7v5l3 2M21 12a9 9 0 1 1-18 0a9 9 0 0 1 18 0',
  manager: 'M4 20h16M7 16v-5M12 16V6M17 16v-8',
  /* an agent we run for a client: a spark, the same for all of them */
  client: 'M12 3l1.9 5.6L19.5 10l-5.6 1.9L12 17.5l-1.9-5.6L4.5 10l5.6-1.4zM18.5 15.5l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8z',
  inquiries: 'M4 13l2.500-7h11L20 13v5H4zM4 13h5l1 2h4l1-2h5',
  customers: 'M12 11.500a3.800 3.800 0 1 0 0-7.500 3.800 3.800 0 0 0 0 7.500ZM5 20c.5-3.800 3.200-5.700 7-5.700s6.500 1.900 7 5.700',
  deals: 'M4 8h16v11H4zM9 8V5h6v3M4 13h16M12 12v2',
  tasks: 'M4 6.500l1.500 1.500L8 5M4 13l1.500 1.500L8 11.500M4 19.500L5.500 21 8 18M11.500 6.500H20M11.500 13H20M11.500 19.500H20',
  reports: 'M4 20V10M10 20V4M16 20v-7M21 20H3',
  approvals: 'M4 12.500l5 5L20 6.500',
  team: 'M9 11a3.500 3.500 0 1 0 0-7 3.500 3.500 0 0 0 0 7ZM2.500 20c.5-3.600 3-5.500 6.500-5.500s6 1.900 6.500 5.500M16 4.500a3.500 3.500 0 0 1 0 6.200M18 14.800c2 .7 3.200 2.500 3.500 5.200',
};
export const NodeIcon = ({ name }: { name: IconKey }) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={PATHS[name]} /></svg>
);
