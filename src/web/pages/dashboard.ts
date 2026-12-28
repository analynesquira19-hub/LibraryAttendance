import { h } from '../dom.js';
import { ago, clock, day, duration, plural, time } from '../format.js';
import { LEVEL, pollNow, watch, type Dashboard, type Inside } from '../live.js';
import { shelf } from '../shelf.js';
import { closeVisit } from './visits.js';

/** What a tap did: a short tag to scan down the list, and the full sentence. */
const RESULT: Record<string, [tag: string, text: string]> = {
  TIME_IN: ['In', 'Timed in'], TIME_OUT: ['Out', 'Timed out'],
  TOO_SOON: ['Refused', 'Second tap too soon, ignored'], ALREADY_INSIDE: ['Refused', 'Already timed in'],
  NOT_INSIDE: ['Refused', 'No time-in found'], UNKNOWN_CARD: ['Refused', 'Card not registered to a student'], CARD_INACTIVE: ['Refused', 'Card not active'],
  REGISTRATION_CAPTURED: ['Card', 'Read for registration'], REGISTRATION_CARD_IN_USE: ['Refused', 'Card already belongs to a student'],
  REGISTRATION_BUSY: ['Refused', 'A registration was in progress'],
};

export function dashboardPage(root: HTMLElement) {
  const count = h('strong', null, '–');
  const unit = h('span', null, 'students inside');
  const state = h('b', { class: 'state' }, 'Loading');
  const detail = h('p', { class: 'detail' });
  const freshness = h('p', { class: 'freshness' });
  const shelfBox = h('div', { class: 'shelf-box' });
  const announce = h('p', { class: 'sr', role: 'status' });
  const now = h('section', { class: 'now' }, h('div', { class: 'now-inner' },
    h('div', { class: 'tally' }, h('h1', null, count, unit), state, detail),
    shelfBox, h('div', { class: 'now-foot' }, h('p', null, 'Counted from card taps, so staff, guests and missed taps are not included.'), freshness)), announce);

  const notice = h('div');
  const search = h('input', { type: 'search', placeholder: 'Find a student inside', 'aria-label': 'Find a student inside', hidden: true });
  const insideBox = h('div');
  const tapsBox = h('div');
  const stationsBox = h('div');
  root.append(now, h('div', { class: 'wrap' }, notice, h('div', { class: 'columns desk' },
    h('section', null, h('div', { class: 'section-head' }, h('h2', null, 'Students inside'), search), insideBox),
    h('div', { class: 'side' }, h('section', null, h('h2', null, 'Latest taps'), tapsBox), h('section', null, h('h2', null, 'Stations'), stationsBox)))));

  let data: Dashboard | null = null;
  let lastTap = 0;
  const drawn = new Map<HTMLElement, string>();
  /** Redraws a part only when its content changed, so text can be selected and a focused button keeps its focus. */
  function redraw(box: HTMLElement, content: unknown, draw: () => (Node | string)[]) {
    const key = JSON.stringify(content);
    if (drawn.get(box) === key) return;
    drawn.set(box, key);
    const focused = box.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.key : undefined;
    box.replaceChildren(...draw());
    if (focused) box.querySelector<HTMLElement>(`[data-key="${focused}"]`)?.focus();
  }

  const find = (id: string) => {
    if (search.value) { search.value = ''; drawInside(); }
    const row = insideBox.querySelector<HTMLElement>(`tr[data-visit="${id}"]`);
    if (!row) return;
    row.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    row.classList.remove('found');
    void row.offsetWidth; // restarts the highlight when the same book is picked twice
    row.classList.add('found');
  };

  function drawInside() {
    if (!data) return;
    const d = data;
    const needle = search.value.trim().toLowerCase();
    const rows = d.inside.filter((v) => !needle || v.studentNo.toLowerCase().includes(needle) || v.fullName?.toLowerCase().includes(needle));
    search.hidden = d.inside.length <= 8 && !needle;
    redraw(insideBox, [rows, needle, d.serverTime.slice(0, 16)], () => !d.inside.length
      ? [h('p', { class: 'empty' }, 'Nobody is inside. Students appear here when they tap at the Time-In station.')]
      : !rows.length ? [h('p', { class: 'empty' }, `No student inside matches “${search.value.trim()}”.`)]
      : [h('table', { class: 'inside' },
        h('thead', null, h('tr', null, h('th', null, 'Student'), h('th', null, 'Time in'), h('th', { class: 'num' }, 'Stay'), h('th', null, h('span', { class: 'sr' }, 'Actions')))),
        h('tbody', null, rows.map((v) => row(v, d.serverTime))))]);
  }

  const row = (v: Inside, serverTime: string) => h('tr', { 'data-visit': v.id, class: v.needsReview && 'late' },
    h('td', null, h('b', null, v.studentNo), v.fullName && h('small', null, v.fullName)),
    h('td', null, time(v.timeIn), v.needsReview && h('small', { class: 'warn' }, day(v.timeIn))),
    h('td', { class: 'num' }, v.needsReview ? h('span', { class: 'warn' }, 'Missed time-out') : duration((Date.parse(serverTime) - Date.parse(v.timeIn)) / 60_000)),
    h('td', { class: 'row-actions' }, h('button', { 'data-key': v.id, 'aria-label': `Close the visit of ${v.studentNo}`, onclick: () => closeVisit(v, data?.serverTime ?? serverTime, pollNow) }, 'Close visit')));

  search.addEventListener('input', drawInside);

  const stop = watch((live) => {
    if (live.data) {
      data = live.data;
      const d = live.data;
      now.className = `now is-${d.level}`;
      count.textContent = String(d.count);
      unit.textContent = d.count === 1 ? 'student inside' : 'students inside';
      state.textContent = LEVEL[d.level];
      redraw(detail, [d.capacity, d.count], () => d.capacity === null
        ? [h('a', { href: '#/settings' }, 'Set the capacity'), ' to turn on alerts.']
        : [d.level === 'above' ? `${d.count - d.capacity} over the capacity of ${d.capacity}` : d.level === 'full' ? `All ${d.capacity} places are taken` : `${plural(d.remaining!, 'place')} left of ${d.capacity}`]);
      const spoken = d.capacity === null ? '' : `${LEVEL[d.level]}, capacity ${d.capacity}`;
      if (announce.textContent !== spoken) announce.textContent = spoken; // read aloud only when the level changes

      const before = drawn.has(shelfBox) ? new Set((JSON.parse(drawn.get(shelfBox)!)[1] as Inside[]).map((v) => v.id)) : null;
      redraw(shelfBox, [d.capacity, d.inside], () => [shelf(d, before, find)]);

      redraw(notice, d.needsReview, () => d.needsReview ? [h('p', { class: 'notice' },
        h('span', null, h('b', null, `${plural(d.needsReview, 'student')} did not time out on an earlier day.`),
          ` ${d.needsReview === 1 ? 'They still count' : 'They all still count'} as inside, shown as ${d.needsReview === 1 ? 'an outlined book' : 'outlined books'} on the shelf.`),
        h('a', { class: 'button', href: '#/visits?status=review' }, 'Review these visits'))] : []);

      drawInside();
      const newest = d.recent[0]?.id ?? 0;
      redraw(tapsBox, [d.recent, d.entriesToday], () => [
        d.recent.length ? h('ol', { class: 'taps' }, d.recent.map((s) => {
          const [tag, text] = RESULT[s.result] ?? ['', s.result];
          return h('li', { class: lastTap && s.id > lastTap ? 'arrive' : '' },
            h('span', { class: `tag tag-${tag.toLowerCase()}` }, tag),
            h('span', null, h('b', null, s.studentNo ?? `Card ${s.uid}`), tag !== 'In' && tag !== 'Out' && h('small', null, text)),
            h('time', null, clock(s.at)));
        })) : h('p', { class: 'empty' }, 'No taps yet. The next card tapped at a station shows here.'),
        h('p', { class: 'note' }, `${plural(d.entriesToday, 'entry', 'entries')} today`)]);
      lastTap = newest;

      redraw(stationsBox, [d.stations, d.serverTime.slice(0, 16)], () => [h('ul', { class: 'stations' }, d.stations.map((s) => h('li', null, h('b', null, s.name),
        h('span', null, !s.active ? 'Turned off' : s.lastSeenAt ? `Last contact ${ago(s.lastSeenAt, d.serverTime)}` : 'Not connected yet'))))]);
    }
    now.classList.toggle('stale', !!live.error);
    freshness.classList.toggle('is-stale', !!live.error);
    freshness.textContent = !live.error ? `Updated ${clock(data!.serverTime)}`
      : data ? `Not up to date. Last updated ${clock(data.serverTime)}. Trying again.` : live.error;
    if (!data) state.textContent = 'No data yet';
  }, 2000);
  return stop;
}
