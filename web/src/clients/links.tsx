/* A client's website and social links. Always a new tab, and only ever http or https. */
import type { ReactNode } from 'react';

const KNOWN: Record<string, string> = { 'instagram.com': 'Instagram', 'facebook.com': 'Facebook', 'linkedin.com': 'LinkedIn', 'tiktok.com': 'TikTok', 'x.com': 'X', 'twitter.com': 'X', 'youtube.com': 'YouTube', 'threads.net': 'Threads', 'pinterest.com': 'Pinterest', 'drive.google.com': 'Google Drive', 'docs.google.com': 'Google Docs', 'figma.com': 'Figma', 'canva.com': 'Canva', 'github.com': 'GitHub', 'notion.so': 'Notion', 'vercel.app': 'Vercel', 'vercel.com': 'Vercel' };
export const isLink = (s: string | null | undefined): s is string => !!s && /^https?:\/\/\S+$/i.test(s) && URL.canParse(s);
const hostOf = (url: string) => new URL(url).hostname.replace(/^www\./, '');
/** "Instagram", or the address without the parts nobody reads. */
export const linkLabel = (url: string) => { const h = hostOf(url); return KNOWN[h] ?? Object.entries(KNOWN).find(([k]) => h.endsWith(`.${k}`))?.[1] ?? h; };

export function OutLink({ url, children }: { url: string | null; children?: ReactNode }) {
  if (!url) return null;
  if (!isLink(url)) return <span>{url}</span>;
  return <a href={url} target="_blank" rel="noopener noreferrer" title={url}>{children ?? linkLabel(url)}</a>;
}
/** What was typed in the links box, one per line or separated by spaces or commas. */
export const splitLinks = (text: string | undefined) => (text ?? '').split(/[\s,]+/).filter(Boolean);
