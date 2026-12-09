/*
 * Whose "X-Forwarded-For" we believe. When CRM_TRUSTED_PROXY names the proxy,
 * only a request that really comes from the proxy's address may say who the
 * visitor is.
 */
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

const bare = (ip: string) => ip.replace(/^::ffff:(?=\d+\.)/, '');

export function trustedProxy(host = process.env.CRM_TRUSTED_PROXY?.trim(), look = lookup) {
  if (!host) return { trust: 1 as const, stop() {} }; // one proxy hop: tests and local runs
  let known = new Set<string>();
  const refresh = async () => {
    try { known = new Set((await look(host, { all: true })).map((a) => bare(a.address))); }
    catch { /* keep the last answer; with none yet, nobody is believed */ }
  };
  void refresh();
  const timer = setInterval(refresh, 60_000);
  timer.unref();
  return {
    trust: (addr: string) => known.has(bare(addr)),
    refresh,
    stop() { clearInterval(timer); },
  };
}

/**
 * The picture service is treated as untrusted: its address gets nothing
 * from this app. Its name comes from CRM_SHOTS_URL.
 */
export function cameraPeer(shotsUrl = process.env.CRM_SHOTS_URL?.trim(), look = lookup) {
  let host = '';
  try { host = shotsUrl ? new URL(shotsUrl).hostname : ''; } catch { /* no camera */ }
  if (isIP(host.replace(/^\[|\]$/g, ''))) host = ''; // only a host name; an address is a local test setup
  let known = new Set<string>();
  const refresh = async () => {
    if (!host) return;
    try { known = new Set((await look(host, { all: true })).map((a) => bare(a.address))); } catch { /* keep the last answer */ }
  };
  void refresh();
  const timer = setInterval(refresh, 60_000);
  timer.unref();
  return { is: (addr: string | undefined) => !!addr && known.has(bare(addr)), refresh, stop() { clearInterval(timer); } };
}
