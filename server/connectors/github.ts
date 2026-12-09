/* GitHub: who a key belongs to, and a repo's description, last push and latest commits. https://docs.github.com/rest */
import { general, json, line, onHost, ProviderError, request, safeUrl, when, type Entry, type Fetch, type Preview } from './net.js';

const NAME = 'GitHub', UNREACHABLE = 'Could not reach GitHub. It will be tried again later.';
const headers = (token: string) => ({ Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'ai-advanced-gen-crm' });

function problem(r: { status: number; headers: Headers }): ProviderError {
  if ((r.status === 403 || r.status === 429) && r.headers.get('x-ratelimit-remaining') === '0') return new ProviderError(429, 'GitHub asked us to slow down. It will be tried again later.');
  if (r.status === 403 || r.status === 404) return new ProviderError(r.status, 'GitHub says this repository is private to someone else, or it was deleted. Check the key can read it.');
  return general(r.status, NAME);
}

export async function githubWhoami(f: Fetch, token: string): Promise<string | null> {
  const r = await request(f, 'https://api.github.com/user', { headers: headers(token) }, 200_000, UNREACHABLE);
  if (r.status === 403 && r.headers.get('x-ratelimit-remaining') !== '0') throw new ProviderError(403, 'GitHub did not accept this key.', true);
  if (r.status !== 200) throw problem(r);
  return line(json(r.body)?.login, 100);
}

export async function githubPreview(f: Fetch, token: string, owner: string, repo: string): Promise<Preview> {
  if (![owner, repo].every((s) => /^[A-Za-z0-9_.-]{1,100}$/.test(s) && s !== '.' && !s.includes('..'))) throw new ProviderError(0, 'This link is not a GitHub repository.');
  const base = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
  const r = await request(f, base, { headers: headers(token) }, 2_000_000, UNREACHABLE);
  if (r.status !== 200) throw problem(r);
  const info = json(r.body);
  if (!info || typeof info !== 'object') throw general(502, NAME);
  const c = await request(f, `${base}/commits?per_page=5`, { headers: headers(token) }, 2_000_000, UNREACHABLE);
  let entries: Entry[] = [];
  if (c.status === 200) {
    const list = json(c.body);
    entries = (Array.isArray(list) ? list : []).slice(0, 5).map((x: any) => ({
      name: line(typeof x?.commit?.message === 'string' ? x.commit.message.split('\n')[0] : null, 120) ?? '(no message)',
      url: safeUrl(x?.html_url, ['github.com']),
      updated_at: when(x?.commit?.committer?.date ?? x?.commit?.author?.date),
      kind: 'commit',
    }));
  } else if (c.status !== 409) throw problem(c); // 409: an empty repository has no commits yet
  const branch = line(info.default_branch, 100), home = typeof info.homepage === 'string' && info.homepage.length <= 500 && !/\s/.test(info.homepage) && onHost(info.homepage, (h) => h.includes('.')) ? info.homepage : null;
  if (home) entries.push({ name: 'Live site', url: home, updated_at: null, kind: 'link' });
  return {
    title: line(info.full_name, 300) ?? `${owner}/${repo}`,
    updated_at: when(info.pushed_at),
    summary: [line(info.description, 400), branch && `Main branch: ${branch}`].filter(Boolean).join(' · ').slice(0, 500) || null,
    entries, image: null,
  };
}
