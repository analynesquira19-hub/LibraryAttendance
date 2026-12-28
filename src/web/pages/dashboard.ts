import { get } from '../api.js';
import { h } from '../dom.js';
import { clock, day, duration, plural, time } from '../format.js';

interface Dashboard {
  serverTime: string; count: number; capacity: number | null; level: 'unset' | 'normal' | 'near' | 'full' | 'above';
  remaining: number | null; rate: number | null; needsReview: number; entriesToday: number;
  inside: { id: string; timeIn: string; studentNo: string; fullName: string | null; needsReview: boolean }[];
  recent: { id: number; at: string; station: string; result: string; accepted: boolean; studentNo: string | null; uid: string }[];
  stations: { id: string; name: string; active: boolean; lastSeenAt: string | null }[];
}

const LEVEL: Record<Dashboard['level'], [icon: string, title: string]> = {
  unset: ['', 'Capacity not set'],
  normal: ['', 'Room available'],
  near: ['▲', 'Near capacity'],
  full: ['■', 'Full'],
  above: ['■', 'Above capacity'],
};

export const RESULT: Record<string, string> = {
  TIME_IN: 'Timed in', TIME_OUT: 'Timed out', TOO_SOON: 'Repeated tap, ignored', ALREADY_INSIDE: 'Already timed in',
  NOT_INSIDE: 'No time-in found', UNKNOWN_CARD: 'Card not registered', CARD_INACTIVE: 'Card not active',
  REGISTRATION_CAPTURED: 'Card read for registration', REGISTRATION_CARD_IN_USE: 'Card already registered', REGISTRATION_BUSY: 'Registration in progress',
};

export function dashboardPage(root: HTMLElement) {
  const freshness = h('p', { class: 'freshness', role: 'status' }, 'Loading');
  const live = h('div');
  root.append(h('header', { class: 'page-head' }, h('h1', null, 'Inside the library'), freshness), live);

  let stopped = false;
  let timer = 0;
  let lastGood = '';
  let drawn = '';

  async function refresh() {
    try {
      const data = await get<Dashboard>('/dashboard', 5000);
      if (stopped) return;
      lastGood = data.serverTime;
      freshness.className = 'freshness';
      freshness.textContent = `Updated ${clock(lastGood)}`;
      live.classList.remove('stale');
      // Redraw only on a change, so text can be selected and screen readers stay quiet.
      const { serverTime, ...content } = data;
      const key = JSON.stringify(content) + serverTime.slice(0, 16);
      if (key !== drawn) { live.replaceChildren(...draw(data)); drawn = key; }
    } catch (err) {
      if (stopped) return;
      freshness.className = 'freshness is-stale';
      freshness.textContent = lastGood
        ? `Not up to date. Last updated ${clock(lastGood)}. Trying again.`
        : `${(err as Error).message}`;
      live.classList.add('stale');
    }
    if (!stopped) timer = window.setTimeout(refresh, 2000);
  }
  void refresh();
  return () => { stopped = true; clearTimeout(timer); };
}

function draw(d: Dashboard): Node[] {
  const [icon, title] = LEVEL[d.level];
  const detail = d.capacity === null
    ? [h('a', { href: '#/settings' }, 'Set the capacity'), ' to turn on alerts.']
    : [d.level === 'above' ? `${d.count - d.capacity} over the capacity of ${d.capacity}` : `${plural(d.remaining!, 'place')} left of ${d.capacity}, ${d.rate}% used`];

  return [
    h('section', { class: `occupancy level-${d.level}` },
      h('div', { class: 'count' }, h('strong', null, d.count), h('span', null, d.count === 1 ? 'student' : 'students')),
      h('div', { class: 'state', role: 'status' }, h('b', null, icon && h('i', { 'aria-hidden': 'true' }, icon), title), h('span', null, detail)),
      shelf(d.count, d.capacity),
      h('p', { class: 'note' }, 'Estimated from card taps. Staff, guests and missed taps are not counted.')),
    d.needsReview > 0 && h('p', { class: 'notice' },
      `${plural(d.needsReview, 'student')} did not time out on an earlier day and still ${d.needsReview === 1 ? 'counts' : 'count'} as inside. `,
      h('a', { href: '#/visits?status=review' }, 'Review these visits')),
    h('div', { class: 'columns' },
      h('section', null, h('h2', null, 'Students inside'),
        d.inside.length ? h('table', null,
          h('thead', null, h('tr', null, h('th', null, 'Student'), h('th', null, 'Time in'), h('th', { class: 'num' }, 'Stay'))),
          h('tbody', null, d.inside.map((v) => h('tr', null,
            h('td', null, h('b', null, v.studentNo), v.fullName && h('small', null, v.fullName)),
            h('td', null, time(v.timeIn), v.needsReview && h('small', { class: 'warn' }, `Missed time-out, ${day(v.timeIn)}`)),
            h('td', { class: 'num' }, v.needsReview ? '' : duration((Date.parse(d.serverTime) - Date.parse(v.timeIn)) / 60_000))))))
          : h('p', { class: 'empty' }, 'Nobody is inside. Students appear here when they tap at the Time-In station.')),
      h('section', null, h('h2', null, 'Latest taps'),
        d.recent.length ? h('ol', { class: 'taps' }, d.recent.map((s) => h('li', { class: s.accepted ? 'ok' : 'no' },
          h('i', { 'aria-hidden': 'true' }, s.accepted ? '✓' : '✕'),
          h('span', null, h('b', null, s.studentNo ?? `Card ${s.uid}`), h('small', null, RESULT[s.result] ?? s.result)),
          h('time', null, clock(s.at)))))
          : h('p', { class: 'empty' }, 'No taps yet.'),
        h('p', { class: 'note' }, `${plural(d.entriesToday, 'entry', 'entries')} today. `,
          d.stations.map((s) => `${s.name}: ${!s.active ? 'turned off' : s.lastSeenAt ? `last heard ${day(s.lastSeenAt)}, ${time(s.lastSeenAt)}` : 'not connected yet'}. `)))),
  ].filter((n): n is Exclude<typeof n, false> => n !== false);
}

/** Capacity as a bookshelf: one book per student, empty slots are places left. */
function shelf(count: number, capacity: number | null) {
  const slots = Math.max(capacity ?? 0, count, capacity === null ? 1 : 0);
  const per = Math.ceil(slots / 100); // very large libraries: one book stands for several students
  const total = Math.ceil(slots / per);
  const nearFrom = capacity === null ? Infinity : Math.ceil(0.8 * capacity);
  const books = Array.from({ length: total }, (_, i) => {
    const upTo = i * per + 1;
    const kind = upTo > count ? 'empty' : capacity !== null && upTo > capacity ? 'over' : upTo >= nearFrom ? 'near' : 'book';
    const el = h('i', { class: `${kind} t${(i * 7) % 5}` });
    return el;
  });
  return h('div', { class: 'shelf', 'aria-hidden': 'true' }, h('div', { class: total > 40 ? 'books thin' : 'books' }, books),
    h('div', { class: 'board' }, per > 1 ? `Each book is ${per} students` : capacity === null ? '' : `Alert from ${nearFrom} students`));
}
