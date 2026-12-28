import { ApiError, get, hasSession, signIn, signOut, startAuth, type Me } from './api.js';
import { field, h } from './dom.js';
import { LEVEL, watch } from './live.js';
import { move } from './motion.js';
import { dashboardPage } from './pages/dashboard.js';
import { reportsPage } from './pages/reports.js';
import { settingsPage } from './pages/settings.js';
import { studentsPage } from './pages/students.js';
import { visitsPage } from './pages/visits.js';

type Page = (root: HTMLElement, params: URLSearchParams) => void | (() => void);
const app = document.getElementById('app')!;
let me: Me | null = null;
let main: HTMLElement | null = null;
let leave: void | (() => void);
let unwatch: void | (() => void);

const PAGES: Record<string, [label: string, page: Page]> = {
  '/': ['Dashboard', dashboardPage],
  '/students': ['Students', studentsPage],
  '/visits': ['Visits', visitsPage],
  '/reports': ['Reports', reportsPage],
  '/settings': ['Settings', (root) => settingsPage(root, me!)],
};

// Decorative: the university's name is always written beside it.
const seal = () => h('img', { class: 'seal', src: '/images/evsu-seal.svg', alt: '', width: 350, height: 350 });

function route() {
  const [path = '/', params] = location.hash.slice(1).split('?');
  return { path: PAGES[path] ? path : '/', params: new URLSearchParams(params) };
}

/** The header is built once per sign-in, so moving between pages keeps the keyboard's place. */
function showFrame() {
  const occupancy = h('a', { class: 'occupancy-chip', href: '#/', hidden: true });
  const page = h('main', { tabindex: -1 });
  main = page;
  app.replaceChildren(
    h('button', { class: 'skip', onclick: () => page.focus() }, 'Skip to the page'),
    h('header', { class: 'top' },
      h('div', { class: 'brand' }, seal(), h('p', null, 'Library attendance', h('small', null, 'EVSU Ormoc Campus'))),
      h('nav', { 'aria-label': 'Main' }, Object.entries(PAGES).map(([p, [name]]) => h('a', { href: `#${p}`, 'data-path': p }, name))),
      h('div', { class: 'who' }, occupancy, h('span', { class: 'me' }, me!.fullName), h('button', { onclick: signOut }, 'Sign out'))),
    page);
  unwatch?.();
  unwatch = watch(({ data, error }) => {
    if (!data) return;
    app.dataset.level = data.level;
    occupancy.className = `occupancy-chip is-${data.level}${error ? ' stale' : ''}`;
    occupancy.hidden = false;
    const text = `${data.count}${data.capacity === null ? '' : ` of ${data.capacity}`} inside`;
    const parts = data.level === 'normal' || data.level === 'unset' ? [text] : [h('b', null, LEVEL[data.level]), ` ${text}`];
    if (occupancy.textContent !== parts.map((x) => typeof x === 'string' ? x : x.textContent).join('')) occupancy.replaceChildren(...parts);
    if (app.dataset.page === '/') document.title = `${data.count} inside | Library attendance`;
  }, 10_000);
}

function showPage(moved = true) {
  if (!me || !main) return;
  leave?.();
  document.querySelectorAll('dialog').forEach((d) => d.close());
  const { path, params } = route();
  const [label, page] = PAGES[path]!;
  document.title = `${label} | Library attendance`;
  const order = Object.keys(PAGES);
  const step = order.indexOf(path) - order.indexOf(app.dataset.page ?? path);
  app.dataset.page = path;
  app.querySelectorAll<HTMLElement>('.top nav a').forEach((a) => {
    if (a.dataset.path === path) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  });
  // A fresh box per page: a slow reply for the page just left cannot draw into this one.
  const box = h('div', { class: 'page' });
  main.replaceChildren(box);
  leave = page(box, params);
  // The page comes in from the side its tab is on.
  if (step) move(box, [{ transform: `translateX(${step > 0 ? 2.5 : -2.5}rem)`, opacity: 0 }, { transform: 'none', opacity: 1 }], 280);
  if (moved) { scrollTo(0, 0); main.focus({ preventScroll: true }); }
}

function showSignIn(message = '') {
  leave?.();
  unwatch?.();
  leave = unwatch = undefined;
  me = main = null;
  delete app.dataset.page;
  delete app.dataset.level;
  document.querySelectorAll('dialog').forEach((d) => d.close());
  document.title = 'Sign in | Library attendance';
  const error = h('p', { class: 'error', role: 'alert' }, message);
  const button = h('button', { class: 'primary' }, 'Sign in');
  const email = h('input', { id: 'email', type: 'email', required: true, autocomplete: 'username' });
  const password = h('input', { id: 'password', type: 'password', required: true, autocomplete: 'current-password' });
  const reveal = h('button', { type: 'button', 'aria-pressed': 'false', 'aria-label': 'Show password', onclick: () => {
    const show = password.type === 'password';
    password.type = show ? 'text' : 'password';
    reveal.setAttribute('aria-pressed', String(show));
    reveal.textContent = show ? 'Hide' : 'Show';
  } }, 'Show');
  const plate = h('form', { class: 'plate', onsubmit: async (e: SubmitEvent) => {
    e.preventDefault();
    error.textContent = '';
    button.disabled = true;
    button.textContent = 'Signing in';
    try { await signIn(email.value.trim(), password.value); await enter(); } catch (err) { error.textContent = (err as Error).message; password.focus(); if (plate.isConnected) move(plate, [0, -8, 8, -5, 5, 0].map((x) => ({ transform: `translateX(${x}px)` })), 350); }
    button.disabled = false;
    button.textContent = 'Sign in';
  } }, seal(), h('h1', null, 'Library attendance'), h('p', { class: 'sub' }, 'For library staff of EVSU Ormoc Campus'),
    field('Email', email),
    h('div', { class: 'field' }, h('label', { for: 'password' }, 'Password'), h('div', { class: 'reveal' }, password, reveal)),
    error, button);
  app.replaceChildren(h('main', { class: 'cover' }, plate));
  email.focus();
}

async function enter() {
  try {
    me = await get<Me>('/me');
    showFrame();
    showPage(false);
  } catch (err) {
    if (err instanceof ApiError && err.status === 403) await signOut();
    throw err;
  }
}

window.addEventListener('hashchange', () => showPage());
try {
  await startAuth(() => showSignIn());
  if (await hasSession()) await enter();
  else showSignIn();
} catch (err) {
  if (err instanceof ApiError && (err.status === 401 || err.status === 403)) showSignIn(err.message);
  else app.replaceChildren(h('main', { class: 'cover' }, h('div', { class: 'plate' }, seal(), h('h1', null, 'Cannot connect'), h('p', { class: 'sub' }, 'The server did not answer. Check the internet connection, then try again.'), h('button', { class: 'primary', onclick: () => location.reload() }, 'Try again'))));
}
