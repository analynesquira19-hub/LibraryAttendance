// Everything is shown and typed in Philippine time, whatever the computer is set to.
const PH = 'Asia/Manila';

export const time = (iso: string) => new Date(iso).toLocaleTimeString('en-PH', { timeZone: PH, hour: 'numeric', minute: '2-digit' });
export const clock = (iso: string) => new Date(iso).toLocaleTimeString('en-PH', { timeZone: PH, hour: 'numeric', minute: '2-digit', second: '2-digit' });
export const day = (iso: string) => new Date(iso).toLocaleDateString('en-PH', { timeZone: PH, month: 'short', day: 'numeric', year: 'numeric' });
export const isoDay = (d: Date) => d.toLocaleDateString('en-CA', { timeZone: PH });
export const today = () => isoDay(new Date());
export const daysAgo = (n: number) => isoDay(new Date(Date.now() - n * 86_400_000));

/** For <input type="datetime-local">, to the second so untouched times are not changed. */
export const toInput = (iso: string) => new Date(iso).toLocaleString('sv-SE', { timeZone: PH }).replace(' ', 'T');
export const fromInput = (value: string) => new Date(`${value}+08:00`).toISOString();

export function duration(minutes: number) {
  const m = Math.round(minutes);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
}
export const hour = (n: number) => `${n % 12 || 12} ${n < 12 ? 'AM' : 'PM'}`;
export const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en')} ${n === 1 ? one : many}`;

/** How long ago, measured by the server's clock. Older than a day shows the date. */
export function ago(iso: string, now: string) {
  const minutes = Math.floor((Date.parse(now) - Date.parse(iso)) / 60_000);
  return minutes < 1 ? 'just now' : minutes < 1440 ? `${duration(minutes)} ago` : `${day(iso)}, ${time(iso)}`;
}
