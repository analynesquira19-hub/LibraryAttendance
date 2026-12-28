import { get } from './api.js';

export interface Inside { id: string; timeIn: string; studentNo: string; fullName: string | null; needsReview: boolean }
export interface Dashboard {
  serverTime: string; count: number; capacity: number | null; level: 'unset' | 'normal' | 'near' | 'full' | 'above';
  remaining: number | null; rate: number | null; needsReview: number; entriesToday: number;
  inside: Inside[];
  recent: { id: number; at: string; station: string; result: string; accepted: boolean; studentNo: string | null; uid: string }[];
  stations: { id: string; name: string; active: boolean; lastSeenAt: string | null }[];
}
/** The last good data stays when a poll fails, and `error` says why it is old. */
export interface Live { data: Dashboard | null; error: string }
type Watcher = (live: Live) => void;

export const LEVEL: Record<Dashboard['level'], string> = {
  unset: 'Capacity not set', normal: 'Room available', near: 'Near capacity', full: 'Full', above: 'Above capacity',
};

// One poll feeds both the page and the header, at the pace of whoever needs it fastest.
const watchers = new Map<Watcher, number>();
let live: Live = { data: null, error: '' };
let timer = 0;
let ticket = 0;

export async function pollNow() {
  clearTimeout(timer);
  const mine = ++ticket;
  let next: Live;
  try {
    next = { data: await get<Dashboard>('/dashboard', 5000), error: '' };
  } catch (err) {
    next = { data: live.data, error: (err as Error).message };
  }
  if (mine !== ticket || !watchers.size) return;
  live = next;
  for (const fn of [...watchers.keys()]) fn(live);
  timer = window.setTimeout(pollNow, Math.min(...watchers.values()));
}

export function watch(fn: Watcher, every: number) {
  watchers.set(fn, every);
  if (live.data) fn(live);
  void pollNow();
  return () => {
    watchers.delete(fn);
    if (watchers.size) return;
    clearTimeout(timer);
    ticket++;
    live = { data: null, error: '' }; // the next person to sign in starts fresh
  };
}
