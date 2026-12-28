// Motion shows what changed: who came in, who left, which page this is. People who
// turn animations off in their system settings see every change at once instead.
export const still = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const EASE = 'cubic-bezier(.2, .8, .2, 1)';

/** Runs an animation, or nothing when motion is off. The element always ends in its normal state. */
export function move(el: Element, frames: Keyframe[], duration: number, delay = 0) {
  return still() ? null : el.animate(frames, { duration, delay, easing: EASE, fill: 'backwards' });
}

/** Counts up to a number the first time it is shown. */
export function countUp(el: HTMLElement, to: number) {
  if (still() || document.hidden || to < 2) return;
  const start = performance.now();
  const shown = String(to);
  const step = (now: number) => {
    if (el.dataset.count !== shown) return; // a newer number took over
    const t = Math.min(1, (now - start) / 700);
    el.textContent = String(Math.round(to * (1 - (1 - t) ** 3)));
    if (t < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

/** Books that stay slide to their new place, and a book that left is pulled off the shelf. */
export function shelfChange(box: HTMLElement, redraw: () => void) {
  const books = () => [...box.querySelectorAll<HTMLElement>('.book[data-id]')];
  const old = new Map(books().map((el) => [el.dataset.id!, { el, rect: el.getBoundingClientRect() }]));
  redraw();
  if (still() || !old.size) return;
  for (const el of books()) {
    const was = old.get(el.dataset.id!);
    old.delete(el.dataset.id!);
    const dx = was ? was.rect.left - el.getBoundingClientRect().left : 0;
    if (Math.abs(dx) > 1) move(el, [{ transform: `translateX(${dx}px)` }, { transform: 'none' }], 500, 150);
  }
  const row = box.querySelector<HTMLElement>('.books');
  if (!row || old.size > 10) return;
  const at = row.getBoundingClientRect();
  for (const { el, rect } of old.values()) {
    el.classList.add('leaving');
    Object.assign(el.style, { left: `${rect.left - at.left}px`, bottom: '0', width: `${rect.width}px`, height: `${rect.height}px` });
    row.append(el);
    const out = move(el, [{ transform: 'none' }, { transform: 'translateY(-18%)', offset: .35 }, { transform: 'translateY(-120%)', opacity: 0 }], 900);
    const done = () => el.remove();
    if (out) out.finished.then(done, done); else done();
  }
}
