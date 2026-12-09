/*
 * Which stored links are Figma files, Google Drive folders/files or GitHub
 * repos. Strict: the whole address must match, the host exactly, and the ids
 * only take safe characters, so nothing a client typed can steer where we call.
 * The preview is kept under an address rebuilt from the ids alone, so query
 * strings (which can carry share keys) are never stored or shown again.
 */
export type Source = 'figma' | 'drive' | 'github';
export const SOURCES: readonly Source[] = ['figma', 'drive', 'github'];
export const SOURCE_NAME: Record<Source, string> = { figma: 'Figma', drive: 'Google Drive', github: 'GitHub' };

export type Parsed =
  | { source: 'figma'; url: string; key: string }
  | { source: 'drive'; url: string; id: string; folder: boolean }
  | { source: 'github'; url: string; owner: string; repo: string };

const ID = '[A-Za-z0-9_-]{1,200}';
const REST = String.raw`(?:[/?#][^\s]*)?$`;
const FIGMA = new RegExp(String.raw`^https://(?:www\.)?figma\.com/(file|design|proto|board)/(${ID})${REST}`);
const DRIVE_FOLDER = new RegExp(String.raw`^https://drive\.google\.com/drive/(?:u/\d{1,2}/)?folders/(${ID})${REST}`);
const DRIVE_FILE = new RegExp(String.raw`^https://drive\.google\.com/file/d/(${ID})${REST}`);
const DOCS = new RegExp(String.raw`^https://docs\.google\.com/(document|spreadsheets|presentation)/d/(${ID})${REST}`);
const GITHUB = /^https:\/\/(?:www\.)?github\.com\/([A-Za-z0-9_.-]{1,100})\/([A-Za-z0-9_.-]{1,100})(?:[/?#][^\s]*)?$/;
/** github.com/<these>/... are GitHub's own pages, not an owner. */
const NOT_OWNERS = new Set(['orgs', 'settings', 'features', 'marketplace', 'topics', 'sponsors', 'login', 'join', 'explore', 'about', 'pricing', 'enterprise', 'apps', 'notifications', 'search', 'collections', 'trending', 'pulls', 'issues', 'codespaces', 'site', 'security', 'customer-stories', 'readme', 'users', 'organizations', 'new', 'account']);
const safeName = (s: string) => s !== '.' && !s.includes('..');

export function parseLink(raw: unknown): Parsed | null {
  if (typeof raw !== 'string' || raw.length > 500 || /\s/.test(raw)) return null;
  let m = FIGMA.exec(raw);
  if (m) return { source: 'figma', key: m[2]!, url: `https://www.figma.com/${m[1]}/${m[2]}` };
  if ((m = DRIVE_FOLDER.exec(raw))) return { source: 'drive', id: m[1]!, folder: true, url: `https://drive.google.com/drive/folders/${m[1]}` };
  if ((m = DRIVE_FILE.exec(raw))) return { source: 'drive', id: m[1]!, folder: false, url: `https://drive.google.com/file/d/${m[1]}/view` };
  if ((m = DOCS.exec(raw))) return { source: 'drive', id: m[2]!, folder: false, url: `https://docs.google.com/${m[1]}/d/${m[2]}/edit` };
  if ((m = GITHUB.exec(raw))) {
    const owner = m[1]!, repo = m[2]!.replace(/\.git$/, '');
    if (!repo || !safeName(owner) || !safeName(repo) || owner.startsWith('.') || NOT_OWNERS.has(owner.toLowerCase())) return null;
    return { source: 'github', owner, repo, url: `https://github.com/${owner}/${repo}` };
  }
  return null;
}
