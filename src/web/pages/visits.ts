import { download, get, post, query } from '../api.js';
import { field, formModal, h, modal, pager, select, toast } from '../dom.js';
import { day, daysAgo, duration, fromInput, plural, time, today, toInput } from '../format.js';
import type { Student } from './students.js';

interface Visit { id: string; studentNo: string; fullName: string | null; timeIn: string; timeOut: string | null; status: string; corrected: boolean; needsReview: boolean }
export interface Change { id: number; at: string; action: string; staff: string | null; studentNo: string | null; reason: string | null; before: Record<string, unknown> | null; after: Record<string, unknown> | null }

const STATUS: [string, string][] = [
  ['', 'All visits'], ['open', 'Inside now'], ['review', 'Missed time-out'], ['completed', 'Completed'], ['closed_unknown', 'Left, time unknown'], ['void', 'Removed'],
];
const statusLabel = (v: Visit) => v.needsReview ? 'Missed time-out' : v.status === 'open' ? 'Inside' : STATUS.find(([s]) => s === v.status)?.[1];

export function visitsPage(root: HTMLElement, params: URLSearchParams) {
  let page = 1;
  let ticket = 0;
  const from = h('input', { type: 'date', 'aria-label': 'From date' });
  const to = h('input', { type: 'date', 'aria-label': 'To date' });
  const search = h('input', { type: 'search', placeholder: 'Student number or name', 'aria-label': 'Search visits' });
  const status = select('status', STATUS, params.get('status') ?? '');
  status.setAttribute('aria-label', 'Status');
  const list = h('div', null, h('p', { class: 'empty' }, 'Loading'));
  const filters = () => ({ from: from.value, to: to.value, search: search.value, status: status.value });

  async function load() {
    const mine = ++ticket;
    try {
      const data = await get<{ total: number; rows: Visit[] }>(`/visits${query({ ...filters(), page })}`);
      if (mine !== ticket) return;
      list.replaceChildren(...(data.rows.length ? [
        h('p', { class: 'note' }, plural(data.total, 'visit')),
        h('div', { class: 'scroll' }, h('table', null,
          h('thead', null, h('tr', null, ['Student', 'Date', 'Time in', 'Time out', 'Stay', 'Status'].map((t) => h('th', null, t)), h('th', null, h('span', { class: 'sr' }, 'Actions')))),
          h('tbody', null, data.rows.map((v) => h('tr', { class: v.status === 'void' ? 'off' : '' },
            h('td', null, h('b', null, v.studentNo), v.fullName && h('small', null, v.fullName)),
            h('td', null, day(v.timeIn)), h('td', { 'data-label': 'In' }, time(v.timeIn)),
            h('td', v.timeOut ? { 'data-label': 'Out' } : null, v.timeOut ? time(v.timeOut) : '', v.timeOut && day(v.timeOut) !== day(v.timeIn) && h('small', null, day(v.timeOut))),
            h('td', null, v.timeOut ? duration((Date.parse(v.timeOut) - Date.parse(v.timeIn)) / 60_000) : ''),
            h('td', null, h('span', { class: `status ${v.needsReview ? 'warn' : v.status === 'open' ? 'is-in' : ''}` }, statusLabel(v)), v.corrected && h('small', null, 'Corrected')),
            h('td', { class: 'row-actions' },
              v.status !== 'void' && h('button', { onclick: () => correct(v) }, v.status === 'open' ? 'Close visit' : 'Correct'),
              v.corrected && h('button', { onclick: () => history(v) }, 'History'))))))),
        pager(page, data.total, 50, (p) => { page = p; void load(); }) ?? '',
      ] : Object.values(filters()).some(Boolean)
        ? [h('div', { class: 'empty' }, h('p', null, 'No visits match these filters.'), h('button', { onclick: clear }, 'Clear filters'))]
        : [h('p', { class: 'empty' }, 'No visits yet. A visit starts when a student taps at the Time-In station.')]));
    } catch (err) {
      if (mine === ticket) list.replaceChildren(h('p', { class: 'error', role: 'alert' }, (err as Error).message));
    }
  }

  const correct = (v: Visit) => v.status === 'open' ? closeVisit(v, new Date().toISOString(), load) : correctVisit(v, load);

  async function add() {
    const matches = h('datalist', { id: 'student-matches' });
    const studentNo = h('input', { name: 'studentNo', required: true, autocomplete: 'off', list: 'student-matches', placeholder: 'Type a number or name' });
    let wait = 0;
    studentNo.addEventListener('input', () => {
      clearTimeout(wait);
      wait = window.setTimeout(async () => {
        const text = studentNo.value.trim();
        if (text.length < 2) return;
        const found = await get<{ rows: Student[] }>(`/students${query({ search: text })}`).catch(() => null);
        if (found && text === studentNo.value.trim()) matches.replaceChildren(...found.rows.slice(0, 8).map((s) => h('option', { value: s.studentNo }, s.fullName)));
      }, 250);
    });
    const saved = await formModal('Add a missed visit', [
      field('Student number', studentNo), matches,
      h('div', { class: 'pair' },
        field('Time in', h('input', { type: 'datetime-local', name: 'timeIn', required: true })),
        field('Time out', h('input', { type: 'datetime-local', name: 'timeOut' }), 'Leave empty if still inside.')),
      field('Reason', h('input', { name: 'reason', required: true, maxlength: 500, placeholder: 'For example: from the paper record during the outage' })),
    ], 'Add visit', async (d) => {
      const found = await get<{ rows: Student[] }>(`/students${query({ search: d.studentNo!.trim() })}`);
      const student = found.rows.find((s) => s.studentNo.toLowerCase() === d.studentNo!.trim().toLowerCase());
      if (!student) throw new Error('No student has this number. Add the student first.');
      await post('/visits', { studentId: student.id, timeIn: fromInput(d.timeIn!), timeOut: d.timeOut ? fromInput(d.timeOut) : null, reason: d.reason });
    });
    if (saved) { toast('Visit added'); void load(); }
  }

  async function history(v: Visit) {
    try {
      const data = await get<{ rows: Change[] }>(`/changes${query({ visit: v.id })}`);
      const { dialog } = modal(`History of visit by ${v.studentNo}`, [changeList(data.rows),
        h('div', { class: 'actions' }, h('button', { onclick: () => dialog.close() }, 'Close'))]);
    } catch (err) { toast((err as Error).message, true); }
  }

  const exportButton = h('button', { onclick: async () => {
    exportButton.disabled = true;
    try { await download(`/visits.csv${query(filters())}`, 'library-visits.csv'); } catch (err) { toast((err as Error).message, true); }
    exportButton.disabled = false;
  } }, 'Export to Excel (CSV)');

  const ranges: [string, () => [string, string]][] = [
    ['Any date', () => ['', '']], ['Today', () => [today(), today()]], ['Yesterday', () => [daysAgo(1), daysAgo(1)]], ['Last 7 days', () => [daysAgo(6), today()]],
  ];
  const buttons = ranges.map(([label, dates]) => h('button', { onclick: () => { [from.value, to.value] = dates(); reload(); } }, label));
  function clear() { from.value = to.value = search.value = status.value = ''; reload(); }

  let typing = 0;
  const reload = () => {
    page = 1;
    buttons.forEach((b, i) => { const [f, t] = ranges[i]![1](); b.setAttribute('aria-pressed', String(f === from.value && t === to.value)); });
    void load();
  };
  search.addEventListener('input', () => { clearTimeout(typing); typing = window.setTimeout(reload, 250); });
  for (const el of [from, to, status]) el.addEventListener('change', reload);
  root.append(
    h('header', { class: 'page-head' }, h('h1', null, 'Visits'), h('div', { class: 'head-actions' }, exportButton, h('button', { class: 'primary', onclick: add }, 'Add missed visit'))),
    h('div', { class: 'filters' }, h('div', { class: 'presets', role: 'group', 'aria-label': 'Dates' }, buttons), field('From', from), field('To', to), field('Status', status), field('Search', search)), list);
  reload();
}

/** For a student who left without tapping out. Also reached from the dashboard. */
export async function closeVisit(v: Pick<Visit, 'id' | 'studentNo' | 'fullName' | 'timeIn' | 'needsReview'>, now: string, done: () => unknown) {
  const timeIn = h('input', { type: 'datetime-local', step: 1, name: 'timeIn', required: true, value: toInput(v.timeIn) });
  const timeOut = h('input', { type: 'datetime-local', step: 1, name: 'timeOut', required: true, value: v.needsReview ? '' : toInput(now) });
  const times = h('div', { class: 'pair' }, field('Time in', timeIn), field('Time out', timeOut));
  const action = select('action', [['set_times', 'I know when they left'], ['close_unknown', 'They left, time not known'], ['void', 'The visit was a mistake, remove it']],
    v.needsReview ? 'close_unknown' : 'set_times');
  await saveVisit(v, `Close the visit of ${v.studentNo}`, action, times, [timeIn, timeOut], 'Close visit', 'Visit closed', done);
}

async function correctVisit(v: Visit, done: () => unknown) {
  const timeIn = h('input', { type: 'datetime-local', step: 1, name: 'timeIn', required: true, value: toInput(v.timeIn) });
  const timeOut = h('input', { type: 'datetime-local', step: 1, name: 'timeOut', required: true, value: v.timeOut ? toInput(v.timeOut) : '' });
  const times = h('div', { class: 'pair' }, field('Time in', timeIn), field('Time out', timeOut));
  const action = select('action', [['set_times', 'Change the times'], ['void', 'The visit was a mistake, remove it']], 'set_times');
  await saveVisit(v, `Correct the visit of ${v.studentNo}`, action, times, [timeIn, timeOut], 'Save correction', 'Correction saved', done);
}

async function saveVisit(v: Pick<Visit, 'id' | 'fullName' | 'timeIn'>, title: string, action: HTMLSelectElement, times: HTMLElement, inputs: HTMLInputElement[], button: string, saidDone: string, done: () => unknown) {
  const update = () => { const on = action.value === 'set_times'; times.hidden = !on; for (const i of inputs) i.disabled = !on; };
  action.addEventListener('change', update);
  update();
  const saved = await formModal(title, [
    h('p', { class: 'note' }, `${v.fullName ? `${v.fullName}, timed` : 'Timed'} in ${day(v.timeIn)}, ${time(v.timeIn)}`),
    field('What happened', action), times,
    field('Reason', h('input', { name: 'reason', required: true, maxlength: 500, placeholder: 'For example: forgot to tap out' }), 'Saved in the change history with your name.'),
  ], button, async (d) => {
    await post(`/visits/${v.id}/correct`, {
      action: d.action, reason: d.reason, timeIn: d.timeIn ? fromInput(d.timeIn) : null, timeOut: d.timeOut ? fromInput(d.timeOut) : null,
    });
  });
  if (saved) { toast(saidDone); void done(); }
}

const ACTION: Record<string, string> = {
  visit_set_times: 'Changed visit times', visit_close_unknown: 'Closed visit, time unknown', visit_void: 'Removed visit', visit_added: 'Added visit',
  student_added: 'Added student', student_edited: 'Edited student', card_registered: 'Registered card', card_replaced: 'Replaced card',
  card_deactivated: 'Deactivated card', settings_changed: 'Changed settings', station_changed: 'Changed station', station_key_issued: 'Issued station key',
  staff_added: 'Added staff', staff_changed: 'Changed staff',
};
const FIELD: Record<string, string> = {
  time_in: 'Time in', time_out: 'Time out', status: 'Status', uid: 'Card', capacity: 'Capacity', cooldown_seconds: 'Cooldown seconds',
  active: 'Active', role: 'Role', full_name: 'Name', student_no: 'Student number', kind: 'Card type',
};

export function changeList(rows: Change[]) {
  const show = (key: string, value: unknown) => value === null || value === undefined ? 'none'
    : key.startsWith('time_') ? `${day(String(value))}, ${time(String(value))}` : String(value).replaceAll('_', ' ');
  return h('ol', { class: 'changes' }, rows.map((c) => {
    const diffs = !c.before ? [] : Object.keys(FIELD).filter((k) => c.after && k in c.after && c.before![k] !== c.after[k])
      .map((k) => `${FIELD[k]}: ${show(k, c.before![k])} to ${show(k, c.after![k])}`);
    return h('li', null, h('b', null, ACTION[c.action] ?? c.action, c.studentNo && ` for ${c.studentNo}`),
      diffs.length > 0 && h('span', null, diffs.join('. ')), c.reason && h('span', null, `Reason: ${c.reason}`),
      h('small', null, `${c.staff ?? 'System'}, ${day(c.at)}, ${time(c.at)}`));
  }));
}
