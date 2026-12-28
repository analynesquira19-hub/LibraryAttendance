import { download, get, query } from '../api.js';
import { columnChart } from '../chart.js';
import { field, h, toast } from '../dom.js';
import { daysAgo, duration, hour, plural, today } from '../format.js';

interface Analytics {
  from: string; to: string; entries: number; students: number; completed: number; averageMinutes: number | null; stillOpen: number; unknownDeparture: number;
  peakHours: number[]; hourly: { hour: number; entries: number }[]; daily: { date: string; entries: number }[];
  monthly: { month: string; entries: number; students: number; averageMinutes: number | null }[];
  frequent: { studentNo: string; fullName: string | null; entries: number }[];
}

const shortDay = (iso: string) => new Date(`${iso}T00:00Z`).toLocaleDateString('en-PH', { timeZone: 'UTC', month: 'short', day: 'numeric' });
const longDay = (iso: string) => new Date(`${iso}T00:00Z`).toLocaleDateString('en-PH', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
const monthName = (m: string) => new Date(`${m}-01T00:00Z`).toLocaleDateString('en-PH', { timeZone: 'UTC', month: 'long', year: 'numeric' });

export function reportsPage(root: HTMLElement) {
  let ticket = 0;
  const from = h('input', { type: 'date', value: daysAgo(6), required: true });
  const to = h('input', { type: 'date', value: today(), required: true });
  const report = h('div', { class: 'report' }, h('p', { class: 'empty' }, 'Loading'));
  const presets: [string, () => [string, string]][] = [
    ['Today', () => [today(), today()]], ['Last 7 days', () => [daysAgo(6), today()]], ['Last 30 days', () => [daysAgo(29), today()]],
    ['This month', () => [`${today().slice(0, 7)}-01`, today()]], ['This year', () => [`${today().slice(0, 4)}-01-01`, today()]],
  ];
  const buttons = presets.map(([label, dates]) => h('button', { onclick: () => { [from.value, to.value] = dates(); void load(); } }, label));

  async function load() {
    if (!from.value || !to.value) return;
    const mine = ++ticket;
    buttons.forEach((b, i) => { const [f, t] = presets[i]![1](); b.setAttribute('aria-pressed', String(f === from.value && t === to.value)); });
    report.classList.add('loading');
    try {
      const data = await get<Analytics>(`/analytics${query({ from: from.value, to: to.value })}`);
      if (mine === ticket) report.replaceChildren(...draw(data));
    } catch (err) {
      if (mine === ticket) report.replaceChildren(h('p', { class: 'error', role: 'alert' }, (err as Error).message));
    } finally {
      if (mine === ticket) report.classList.remove('loading');
    }
  }

  from.addEventListener('change', load);
  to.addEventListener('change', load);
  const exportButton = h('button', { onclick: async () => {
    try { await download(`/visits.csv${query({ from: from.value, to: to.value })}`, `library-visits-${from.value}-to-${to.value}.csv`); } catch (err) { toast((err as Error).message, true); }
  } }, 'Export to Excel (CSV)');
  root.append(
    h('header', { class: 'page-head' }, h('h1', null, 'Reports'), h('div', { class: 'head-actions' }, exportButton, h('button', { onclick: () => window.print() }, 'Print'))),
    h('div', { class: 'filters' }, h('div', { class: 'presets', role: 'group', 'aria-label': 'Period' }, buttons), field('From', from), field('To', to)), report);
  void load();
}

function draw(a: Analytics): (Node | string)[] {
  const period = a.from === a.to ? longDay(a.from) : `${longDay(a.from)} to ${longDay(a.to)}`;
  if (!a.entries) return [h('p', { class: 'empty' }, `No visits from ${period}. Choose another period.`)];
  const left = [a.stillOpen && `${plural(a.stillOpen, 'visit')} still open`, a.unknownDeparture && `${a.unknownDeparture} with an unknown time-out`].filter(Boolean).join(' and ');
  const peakCount = Math.max(...a.hourly.map((x) => x.entries));
  const peak = a.peakHours.map((x) => `${hour(x)} to ${hour((x + 1) % 24)}`).join(', ');
  const used = a.hourly.filter((x) => x.entries);
  const hours = a.hourly.slice(Math.min(7, used[0]!.hour), Math.max(18, used.at(-1)!.hour + 1));

  return [
    h('p', { class: 'period' }, period),
    h('dl', { class: 'figures' },
      figure('Visits', a.entries.toLocaleString('en'), plural(a.students, 'different student')),
      figure('Average stay', a.averageMinutes === null ? 'None yet' : duration(a.averageMinutes), `From ${plural(a.completed, 'completed visit')}${left ? `. Leaves out ${left}` : ''}`),
      figure('Busiest hour', a.peakHours.length > 2 ? `${a.peakHours.length} hours tied` : peak, `${plural(peakCount, 'entry', 'entries')}${a.peakHours.length > 2 ? ` each: ${peak}` : a.peakHours.length === 2 ? ' each, tied' : ''}`)),
    a.daily.length > 1 && a.daily.length <= 62 ? h('section', null, h('h2', null, 'Visits per day'),
      columnChart(a.daily.map((d) => ({ label: shortDay(d.date), full: longDay(d.date), value: d.entries })), 'Date', 'Visits')) : '',
    h('section', null, h('h2', null, 'Entries by hour'),
      columnChart(hours.map((x) => ({ label: hour(x.hour), full: `${hour(x.hour)} to ${hour((x.hour + 1) % 24)}`, value: x.entries })), 'Hour', 'Entries')),
    h('div', { class: 'columns' },
      h('section', null, h('h2', null, 'By month'), h('table', null,
        h('thead', null, h('tr', null, h('th', null, 'Month'), h('th', { class: 'num' }, 'Visits'), h('th', { class: 'num' }, 'Students'), h('th', { class: 'num' }, 'Average stay'))),
        h('tbody', null, a.monthly.map((m) => h('tr', null, h('td', null, monthName(m.month)), h('td', { class: 'num' }, m.entries), h('td', { class: 'num' }, m.students),
          h('td', { class: 'num' }, m.averageMinutes === null ? '' : duration(m.averageMinutes))))))),
      h('section', null, h('h2', null, 'Most frequent visitors'), h('table', null,
        h('thead', null, h('tr', null, h('th', null, 'Student'), h('th', { class: 'num' }, 'Visits'))),
        h('tbody', null, a.frequent.map((f) => h('tr', null, h('td', null, h('b', null, f.studentNo), f.fullName && h('small', null, f.fullName)), h('td', { class: 'num' }, f.entries))))))),
  ];
}

function figure(label: string, value: string, note: string) {
  return h('div', null, h('dt', null, label), h('dd', null, h('strong', null, value), h('small', null, note)));
}
