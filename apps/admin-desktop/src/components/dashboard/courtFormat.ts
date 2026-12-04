/**
 * courtFormat — dates, times and durations the way the court screens say them.
 * One copy, used by CourtsWorkspace and CourtMatters. Times are Jamaica time,
 * whatever the computer's own clock is set to.
 */
const JAMAICA = 'America/Jamaica';

export const pad = (n: number) => String(n).padStart(2, '0');
const isoOf = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const todayISO = () => isoOf(new Date());

export function mondayOf(iso: string) {
  const [y, m, d] = iso.split('-').map(Number);
  const date = new Date(y, m - 1, d);
  const shift = (date.getDay() + 6) % 7;
  date.setDate(date.getDate() - shift);
  return isoOf(date);
}
export function addDays(iso: string, n: number) {
  const [y, m, d] = iso.split('-').map(Number);
  const date = new Date(y, m - 1, d + n);
  return isoOf(date);
}
export function dayName(iso: string, style: 'long' | 'short' = 'long') {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('en-GB', { weekday: style, day: 'numeric', month: style === 'long' ? 'long' : 'short' });
}
/** "Today · Thu 3 Dec", "Yesterday · Wed 2 Dec", or the day in full. */
export function dayHead(iso: string) {
  if (iso === todayISO()) return `Today · ${dayName(iso, 'short')}`;
  if (iso === addDays(todayISO(), -1)) return `Yesterday · ${dayName(iso, 'short')}`;
  return dayName(iso);
}
export function clock(t?: string | null) {
  if (!t) return '';
  const [h, m] = t.split(':').map(Number);
  return `${((h + 11) % 12) + 1}:${pad(m)} ${h < 12 ? 'a.m.' : 'p.m.'}`;
}
/** "9:42 a.m." from a timestamp, in Jamaica time. */
export function timeOf(iso?: string | null) {
  if (!iso) return '';
  const parts = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: JAMAICA })
    .formatToParts(new Date(iso));
  const part = (type: string) => parts.find((p) => p.type === type)?.value || '00';
  return clock(`${part('hour')}:${part('minute')}`);
}
export const mins = (n: number | null | undefined) => (n === null || n === undefined ? '—' : n < 60 ? `${n} min` : `${Math.floor(n / 60)} h ${n % 60} min`);
export function errorText(e: unknown) {
  return e instanceof Error ? e.message : 'Something went wrong.';
}
/** The hour (0–23) of a timestamp, in Jamaica time. */
export function hourOf(iso: string | Date) {
  return Number(new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hourCycle: 'h23', timeZone: JAMAICA }).format(new Date(iso)));
}
/** "9am", "2pm": the hour labels every hourly chart uses. */
export const hourLabel = (h: number) => `${((h + 11) % 12) + 1}${h < 12 ? 'am' : 'pm'}`;
/** The most rows GET /api/hearings/history returns (HISTORY_ROWS in hearings.js); a period that reaches it is cut short. */
export const HISTORY_ROWS = 5000;
