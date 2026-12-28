import { get, put, query } from '../api.js';
import { hourChart } from '../chart.js';
import { h, toast } from '../dom.js';
import { ago, clock, day, duration, hour, plural, time, today } from '../format.js';
import { LEVEL, pollNow, watch, type Dashboard, type Inside } from '../live.js';
import { countUp, move, shelfChange, still } from '../motion.js';
import { shelf } from '../shelf.js';
import { figure, type Analytics } from './reports.js';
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
  const detail = h('div', { class: 'detail' });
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
  const todayBox = h('div', { class: 'today' });
  root.append(now, h('div', { class: 'wrap' }, notice, h('div', { class: 'columns desk' },
    h('section', null, h('div', { class: 'section-head' }, h('h2', null, 'Students inside'), search), insideBox),
    h('section', { class: 'today-section' }, h('h2', null, 'Today so far'), todayBox),
    h('div', { class: 'side' }, h('section', null, h('h2', null, 'Latest taps'), tapsBox), h('section', null, h('h2', null, 'Stations'), stationsBox)))));

  let data: Dashboard | null = null;
  let lastTap = 0;
  let known: Set<string> | null = null; // who was inside at the last draw, to mark new rows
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
    row.scrollIntoView({ block: 'center', behavior: still() ? 'auto' : 'smooth' });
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

  const row = (v: Inside, serverTime: string) => h('tr', { 'data-visit': v.id, class: `${v.needsReview ? 'late' : ''}${known && !known.has(v.id) ? ' found' : ''}` },
    h('td', null, h('b', null, v.studentNo), v.fullName && h('small', null, v.fullName)),
    h('td', null, time(v.timeIn), v.needsReview && h('small', { class: 'warn' }, day(v.timeIn))),
    h('td', { class: 'num' }, v.needsReview ? h('span', { class: 'warn' }, 'Missed time-out') : duration((Date.parse(serverTime) - Date.parse(v.timeIn)) / 60_000)),
    h('td', { class: 'row-actions' }, h('button', { 'data-key': v.id, 'aria-label': `Close the visit of ${v.studentNo}`, onclick: () => closeVisit(v, data?.serverTime ?? serverTime, pollNow) }, 'Close visit')));

  function capacityForm() {
    const places = h('input', { type: 'number', min: 1, max: 100000, step: 1, required: true, 'aria-label': 'Student capacity', placeholder: 'Places' });
    const button = h('button', null, 'Set capacity');
    return h('form', { class: 'set-capacity', onsubmit: async (e: SubmitEvent) => {
      e.preventDefault();
      button.disabled = true;
      try {
        const { cooldownSeconds } = await get<{ cooldownSeconds: number }>('/settings');
        await put('/settings', { capacity: Number(places.value), cooldownSeconds });
        toast('Capacity set. Change it any time in Settings.');
        await pollNow();
      } catch (err) { toast((err as Error).message, true); }
      button.disabled = false;
    } }, h('p', null, 'How many students fit? This turns on the alerts.'), places, button);
  }

  let summaryKey = '';
  /** One or two busiest hours are named in large type, more are listed below it. */
  function busiest(a: Analytics) {
    const names = a.peakHours.map((x) => hour(x)).join(', ');
    const most = plural(Math.max(...a.hourly.map((x) => x.entries)), 'entry', 'entries');
    return a.peakHours.length > 2 ? figure('Busiest hours', `${a.peakHours.length} tied`, `${names}, ${most} each`)
      : figure(a.peakHours.length > 1 ? 'Busiest hours' : 'Busiest hour', names, a.peakHours.length > 1 ? `${most} each` : most);
  }

  /** Figures for today, fetched again only when a visit started or ended. */
  async function drawToday(d: Dashboard) {
    const key = JSON.stringify([today(), d.entriesToday, d.inside.map((v) => v.id)]);
    if (key === summaryKey) return;
    summaryKey = key;
    try {
      const a = await get<Analytics>(`/analytics${query({ from: today(), to: today() })}`);
      if (key !== summaryKey) return;
      if (drawn.has(todayBox)) todayBox.classList.add('drawn'); // the chart grows once, not on every tap
      redraw(todayBox, a, () => !a.entries ? [h('p', { class: 'empty' }, 'No visits yet today.')] : [
        h('dl', { class: 'figures' },
          figure('Visits', String(a.entries), plural(a.students, 'different student')),
          figure('Average stay', a.averageMinutes === null ? 'None yet' : duration(a.averageMinutes), `${plural(a.completed, 'completed visit')}`),
          busiest(a)),        hourChart(a.hourly, todayBox.clientWidth, 200)]);
    } catch (err) {
      if (key !== summaryKey) return;
      summaryKey = ''; // the next update tries again
      if (!drawn.has(todayBox)) todayBox.replaceChildren(h('p', { class: 'empty' }, (err as Error).message));
    }
  }

  search.addEventListener('input', drawInside);

  const stop = watch((live) => {
    if (live.data) {
      data = live.data;
      const d = live.data;
      now.className = `now is-${d.level}`;
      if (count.dataset.count !== String(d.count)) {
        const was = count.dataset.count;
        count.dataset.count = count.textContent = String(d.count);
        if (was === undefined) countUp(count, d.count);
        else move(count, [{ transform: `translateY(${d.count > Number(was) ? 35 : -35}%)`, opacity: 0 }, { transform: 'none', opacity: 1 }], 450);
      }
      unit.textContent = d.count === 1 ? 'student inside' : 'students inside';
      if (state.textContent !== LEVEL[d.level]) {
        state.textContent = LEVEL[d.level];
        move(state, [{ transform: 'scale(.7)', opacity: 0 }, { transform: 'scale(1.12)', opacity: 1, offset: .6 }, { transform: 'none' }], 500);
      }
      // Not redrawn on a tap while there is no capacity, so a number being typed is kept.
      redraw(detail, d.capacity === null ? null : [d.capacity, d.count], () => d.capacity === null ? [capacityForm()]
        : [d.level === 'above' ? `${d.count - d.capacity} over the capacity of ${d.capacity}` : d.level === 'full' ? `All ${d.capacity} places are taken` : `${plural(d.remaining!, 'place')} left of ${d.capacity}`]);
      const spoken = d.capacity === null ? '' : `${LEVEL[d.level]}, capacity ${d.capacity}`;
      if (announce.textContent !== spoken) announce.textContent = spoken; // read aloud only when the level changes

      const before = drawn.has(shelfBox) ? new Set((JSON.parse(drawn.get(shelfBox)!)[1] as Inside[]).map((v) => v.id)) : null;
      shelfChange(shelfBox, () => redraw(shelfBox, [d.capacity, d.inside], () => [shelf(d, before, find)]));

      redraw(notice, d.needsReview, () => d.needsReview ? [h('p', { class: 'notice' },
        h('span', null, h('b', null, `${plural(d.needsReview, 'student')} did not time out on an earlier day.`),
          d.needsReview === 1 ? ' Still counted as inside, as the outlined book above.' : ' Still counted as inside, as the outlined books above.'),
        h('a', { class: 'button', href: '#/visits?status=review' }, 'Review these visits'))] : []);

      drawInside();
      known = new Set(d.inside.map((v) => v.id));
      const newest = d.recent[0]?.id ?? 0;
      redraw(tapsBox, d.recent, () => [
        d.recent.length ? h('ol', { class: 'taps' }, d.recent.slice(0, 8).map((s) => {
          const [tag, text] = RESULT[s.result] ?? ['', s.result];
          return h('li', { class: lastTap && s.id > lastTap ? 'arrive' : '' },
            h('span', { class: `tag tag-${tag.toLowerCase()}` }, tag),
            h('span', null, h('b', null, s.studentNo ?? `Card ${s.uid}`), tag !== 'In' && tag !== 'Out' && h('small', null, text)),
            h('time', null, clock(s.at)));
        })) : h('p', { class: 'empty' }, 'No taps yet. The next card tapped at a station shows here.')]);
      if (lastTap) tapsBox.querySelectorAll<HTMLElement>('.arrive:not([data-moved])').forEach((li) => {
        li.dataset.moved = '';
        move(li, [{ marginTop: `${-li.offsetHeight}px`, opacity: 0 }, { marginTop: '0', opacity: 1 }], 400);
      });
      void drawToday(d);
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
