import { h, svg } from './dom.js';
import { hour } from './format.js';

interface Point { label: string; full: string; value: number }

/** One-series column chart with a tooltip on hover and focus, and the same numbers as a table. */
export function columnChart(points: Point[], xName: string, yName: string, space = document.querySelector('.filters')?.clientWidth ?? 760, H = 260) {
  // Drawn at the size it is shown, so its text matches the page on a phone and on a wide screen.
  const W = Math.min(1200, Math.max(320, space)), left = 40, bottom = 26, top = 18;
  const max = Math.max(1, ...points.map((p) => p.value));
  const step = niceStep(max / 4);
  const ceiling = Math.ceil(max / step) * step;
  const band = (W - left) / points.length;
  const width = Math.min(40, Math.max(2, band - 2));
  const y = (v: number) => top + (H - top - bottom) * (1 - v / ceiling);
  const every = Math.ceil(points.length / Math.max(1, Math.floor((W - left) / 62)));
  const firstMax = points.findIndex((p) => p.value === max);

  const tip = h('div', { class: 'tip', hidden: true });
  const grid = Array.from({ length: Math.round(ceiling / step) + 1 }, (_, i) => i * step).map((v) => svg('g', null,
    svg('line', { x1: left, x2: W, y1: y(v), y2: y(v), class: v ? 'grid' : 'axis' }),
    svg('text', { x: left - 8, y: y(v) + 4, 'text-anchor': 'end' }, v.toLocaleString('en'))));
  const columns = points.map((p, i) => {
    const x = left + band * i + (band - width) / 2;
    const r = Math.min(4, width / 2, y(0) - y(p.value));
    const show = () => {
      tip.replaceChildren(h('b', null, p.value.toLocaleString('en')), ` ${p.full}`);
      tip.hidden = false;
      tip.style.left = `${Math.min(88, Math.max(12, ((x + width / 2) / W) * 100))}%`;
      tip.style.top = `${(y(p.value) / H) * 100}%`;
    };
    const hide = () => { tip.hidden = true; };
    const col = svg('g', { class: 'col', tabindex: 0, role: 'img', 'aria-label': `${p.full}: ${p.value} ${yName.toLowerCase()}`, onpointerenter: show, onfocus: show, onpointerleave: hide, onblur: hide },
      svg('rect', { x: left + band * i, y: top, width: band, height: H - top - bottom, fill: 'transparent' }),
      p.value > 0 && svg('path', { d: `M${x} ${y(0)}V${y(p.value) + r}q0 ${-r} ${r} ${-r}h${width - 2 * r}q${r} 0 ${r} ${r}V${y(0)}z` }),
      i === firstMax && p.value > 0 && svg('text', { x: x + width / 2, y: y(p.value) - 5, 'text-anchor': 'middle', class: 'peak' }, p.value.toLocaleString('en')),
      i % every === 0 && svg('text', { x: left + band * (i + 0.5), y: H - 8, 'text-anchor': 'middle' }, p.label));
    const bar = col.querySelector('path');
    if (bar) bar.style.animationDelay = `${Math.round((i / points.length) * 300)}ms`;
    return col;
  });

  return h('div', { class: 'chart' },
    h('div', { class: 'plot' }, svg('svg', { viewBox: `0 0 ${W} ${H}`, role: 'group', 'aria-label': `${yName} by ${xName.toLowerCase()}` }, grid, columns), tip),
    h('details', null, h('summary', null, 'Show as table'), h('table', null,
      h('thead', null, h('tr', null, h('th', null, xName), h('th', { class: 'num' }, yName))),
      h('tbody', null, points.map((p) => h('tr', null, h('td', null, p.full), h('td', { class: 'num' }, p.value)))))));
}

/** Entries by hour, from 7 AM to 6 PM or wider when there were earlier or later visits. */
export function hourChart(hourly: { hour: number; entries: number }[], space?: number, height?: number) {
  const used = hourly.filter((x) => x.entries);
  const shown = hourly.slice(Math.min(7, used[0]?.hour ?? 7), Math.max(18, (used.at(-1)?.hour ?? 0) + 1));
  return columnChart(shown.map((x) => ({ label: hour(x.hour), full: `${hour(x.hour)} to ${hour((x.hour + 1) % 24)}`, value: x.entries })), 'Hour', 'Entries', space, height);
}

function niceStep(raw: number) {
  if (raw <= 1) return 1;
  const power = 10 ** Math.floor(Math.log10(raw));
  return [1, 2, 5, 10].map((m) => m * power).find((s) => s >= raw)!;
}
