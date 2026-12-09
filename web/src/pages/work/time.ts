/* Calendar days at the dealership, whatever timezone this device is in. A day is 'YYYY-MM-DD'. */

/** A task due "some time that day" is stored as its last minute, so it is not overdue until the day is over. */
export const ANY_TIME = '23:59';

const formats = new Map<string, Intl.DateTimeFormat>();
function wall(at: Date, tz: string) {
  let f = formats.get(tz);
  if (!f) formats.set(tz, (f = new Intl.DateTimeFormat('en-CA', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })));
  const p = Object.fromEntries(f.formatToParts(at).map((x) => [x.type, x.value]));
  return { day: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
}
export const dayOf = (at: string | Date, tz: string) => wall(new Date(at), tz).day;
export const timeOf = (at: string | Date, tz: string) => wall(new Date(at), tz).time;
export const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);
/** The first Monday after `day`. */
export const nextMonday = (day: string) => addDays(day, ((8 - new Date(`${day}T00:00:00Z`).getUTCDay()) % 7) || 7);

/** The moment the dealership's clocks show this day and time. A time skipped in spring moves an hour later. */
export function instant(day: string, time: string, tz: string): string {
  const want = Date.parse(`${day}T${time}:00Z`);
  const offset = (at: number) => { const w = wall(new Date(at), tz); return Date.parse(`${w.day}T${w.time}:00Z`) - at; };
  const first = want - offset(want), second = want - offset(first);
  return new Date(second + offset(second) === want ? second : Math.max(first, second)).toISOString();
}

export const dayText = (day: string, today: string) => new Date(`${day}T12:00:00Z`).toLocaleDateString('en-CA',
  { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric', ...(day.slice(0, 4) === today.slice(0, 4) ? {} : { year: 'numeric' }) });
export function dueText(iso: string, tz: string, today: string) {
  const { day, time } = wall(new Date(iso), tz);
  const name = day === today ? 'Today' : day === addDays(today, 1) ? 'Tomorrow' : day === addDays(today, -1) ? 'Yesterday' : dayText(day, today);
  return time === ANY_TIME ? name : `${name}, ${new Date(iso).toLocaleTimeString('en-CA', { timeZone: tz, hour: 'numeric', minute: '2-digit' })}`;
}
