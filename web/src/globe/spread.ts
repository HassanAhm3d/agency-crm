export type Pin = { id: string; name: string; lat: number; lng: number; color: string; exact: boolean };
/** Without an exact spot, clients share their city's centre; spread them out, each always in the same place. */
export function spread(id: string, lat: number, lng: number) {
  const n = parseInt(id.slice(0, 8), 16), a = ((n % 3600) / 3600) * Math.PI * 2, r = 0.004 + (((n >>> 12) % 1000) / 1000) * 0.02;
  return { lat: lat + Math.sin(a) * r, lng: lng + Math.cos(a) * r * 1.35 };
}
