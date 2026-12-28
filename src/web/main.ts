import { ApiError, get, hasSession, signIn, signOut, startAuth, type Me } from './api.js';
import { field, h } from './dom.js';
import { dashboardPage } from './pages/dashboard.js';
import { reportsPage } from './pages/reports.js';
import { settingsPage } from './pages/settings.js';
import { studentsPage } from './pages/students.js';
import { visitsPage } from './pages/visits.js';

type Page = (root: HTMLElement, params: URLSearchParams) => void | (() => void);
const app = document.getElementById('app')!;
let me: Me | null = null;
let leave: void | (() => void);

const PAGES: Record<string, [label: string, page: Page]> = {
  '/': ['Dashboard', dashboardPage],
  '/students': ['Students', studentsPage],
  '/visits': ['Visits', visitsPage],
  '/reports': ['Reports', reportsPage],
  '/settings': ['Settings', (root) => settingsPage(root, me!)],
};

// Decorative: the university's name is always written beside it.
const seal = () => h('img', { class: 'seal', src: '/images/evsu-seal.svg', alt: '', width: 350, height: 350 });

function showPage() {
  if (!me) return;
  leave?.();
  document.querySelectorAll('dialog').forEach((d) => d.close());
  const [path = '/', params] = location.hash.slice(1).split('?');
  const current = PAGES[path] ? path : '/';
  const [label, page] = PAGES[current]!;
  document.title = `${label} | Library attendance`;
  const main = h('main', { tabindex: -1 });
  app.replaceChildren(h('nav', { class: 'side', 'aria-label': 'Main' },
    h('div', { class: 'brand' }, seal(), h('p', null, 'Library attendance', h('small', null, 'EVSU Ormoc Campus'))),
    h('ul', null, Object.entries(PAGES).map(([p, [name]]) => h('li', null, h('a', { href: `#${p}`, 'aria-current': p === current && 'page' }, name)))),
    h('div', { class: 'who' }, h('span', null, me.fullName), h('button', { onclick: signOut }, 'Sign out'))), main);
  leave = page(main, new URLSearchParams(params));
}

function showSignIn(message = '') {
  leave?.();
  leave = undefined;
  me = null;
  document.querySelectorAll('dialog').forEach((d) => d.close());
  document.title = 'Sign in | Library attendance';
  const error = h('p', { class: 'error', role: 'alert' }, message);
  const button = h('button', { class: 'primary' }, 'Sign in');
  const email = h('input', { type: 'email', required: true, autocomplete: 'username' });
  const password = h('input', { type: 'password', required: true, autocomplete: 'current-password' });
  app.replaceChildren(h('main', { class: 'sign-in' }, h('form', { onsubmit: async (e: SubmitEvent) => {
    e.preventDefault();
    error.textContent = '';
    button.disabled = true;
    try { await signIn(email.value.trim(), password.value); await enter(); } catch (err) { error.textContent = (err as Error).message; }
    button.disabled = false;
  } }, seal(), h('h1', null, 'Library attendance'), h('p', null, 'For library staff of EVSU Ormoc Campus.'),
    field('Email', email), field('Password', password), error, button)));
}

async function enter() {
  try {
    me = await get<Me>('/me');
    showPage();
  } catch (err) {
    if (err instanceof ApiError && err.status === 403) await signOut();
    throw err;
  }
}

window.addEventListener('hashchange', showPage);
try {
  await startAuth(() => showSignIn());
  if (await hasSession()) await enter();
  else showSignIn();
} catch (err) {
  if (err instanceof ApiError && (err.status === 401 || err.status === 403)) showSignIn(err.message);
  else app.replaceChildren(h('main', { class: 'sign-in' }, h('div', null, h('h1', null, 'Cannot connect'), h('p', null, 'The server did not answer. Check the internet connection.'), h('button', { class: 'primary', onclick: () => location.reload() }, 'Try again'))));
}
