import { h } from './dom.js';
import { duration, time } from './format.js';
import type { Dashboard, Inside } from './live.js';

const MAX = 100; // very large libraries: one book stands for several students

/** The same student always gets the same book. */
function look(studentNo: string) {
  let n = 2166136261;
  for (const c of studentNo) n = Math.imul(n ^ c.charCodeAt(0), 16777619);
  n = Math.imul(n ^ (n >>> 15), 2246822519) >>> 16; // neighbours in number should not look alike
  return { height: 78 + (n % 6) * 4, cloth: (n >>> 3) % 3 };
}

/**
 * Who is inside, as a bookshelf: the board is as long as the capacity, each book is
 * one student with the number on its spine, and books past the bookend are over capacity.
 * Hidden from screen readers because the table below holds the same facts.
 */
export function shelf(d: Dashboard, before: Set<string> | null, pick: (id: string) => void) {
  const places = d.capacity ?? Math.max(d.count, 20); // without a capacity, simply a shelf with room on it
  const per = Math.ceil(Math.max(places, d.count) / MAX);
  const slots = Math.ceil(places / per);
  const visits = [...d.inside].sort((a, b) => a.timeIn.localeCompare(b.timeIn)); // newest at the right-hand end
  const books: { visit?: Inside; key: string }[] = per === 1
    ? visits.map((visit) => ({ visit, key: visit.studentNo }))
    : Array.from({ length: Math.ceil(d.count / per) }, (_, i) => ({ key: String(i) }));
  const total = Math.max(slots, books.length);

  const tip = h('div', { class: 'tip', hidden: true });
  const els = Array.from({ length: total }, (_, i) => {
    const book = books[i];
    if (!book) return h('i', { class: d.capacity === null ? 'space' : 'space free' });
    const { visit } = book;
    const { height, cloth } = look(book.key);
    const el = h('i', { class: `book cloth-${cloth}${visit?.needsReview ? ' unsure' : ''}${i >= slots ? ' over' : ''}${!before ? ' rise' : visit && !before.has(visit.id) ? ' arrive' : ''}`, 'data-id': visit?.id },
      visit && h('span', null, visit.studentNo));
    el.style.height = `${height}%`;
    if (!before) el.style.animationDelay = `${Math.round((i / Math.max(12, books.length)) * 600)}ms`; // one after another, within 0.6 s
    if (visit) {
      el.addEventListener('pointerenter', () => {
        tip.replaceChildren(h('b', null, visit.fullName ?? visit.studentNo),
          visit.needsReview ? ' Missed time-out' : ` In since ${time(visit.timeIn)}, ${duration((Date.parse(d.serverTime) - Date.parse(visit.timeIn)) / 60_000)}`);
        tip.hidden = false;
        const middle = el.offsetLeft + el.offsetWidth / 2;
        const half = tip.offsetWidth / 2;
        tip.style.left = `${Math.max(half, Math.min(box.clientWidth - half, middle))}px`;
      });
      el.addEventListener('pointerleave', () => { tip.hidden = true; });
      el.addEventListener('click', () => pick(visit.id));
    }
    return el;
  });

  const row = h('div', { class: total > 50 ? 'books thin' : 'books' }, els);
  row.style.setProperty('--n', String(total));
  const board = h('div', { class: 'board' });
  board.style.width = `${(slots / total) * 100}%`;
  const parts: Node[] = [row, board];
  if (d.capacity !== null) {
    const nearFrom = Math.ceil(0.8 * d.capacity);
    const mark = h('span', { class: 'mark' }, `Alert at ${nearFrom}`);
    mark.style.left = `${((nearFrom / per) / total) * 100}%`;
    const marks = h('div', { class: 'marks' }, mark);
    if (per > 1) marks.append(h('span', { class: 'per' }, `Each book is ${per} students`));
    parts.push(marks);
  }
  const box = h('div', { class: 'shelf', 'aria-hidden': 'true' }, parts, tip);
  box.style.setProperty('--n', String(total));
  return box;
}
