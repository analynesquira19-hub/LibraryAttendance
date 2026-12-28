import { get, post, put, query } from '../api.js';
import { field, formModal, h, modal, pager, select, toast } from '../dom.js';
import { plural } from '../format.js';

export interface Student { id: string; studentNo: string; fullName: string | null; active: boolean; uid: string | null; kind: string | null; inside: boolean }
const KIND: [string, string][] = [['school_id', 'School ID'], ['supplementary', 'Library card']];
const kindLabel = (kind: string | null) => KIND.find(([k]) => k === kind)?.[1] ?? '';

export function studentsPage(root: HTMLElement) {
  let page = 1;
  let ticket = 0;
  const search = h('input', { type: 'search', placeholder: 'Student number, name or card ID', 'aria-label': 'Search students' });
  const list = h('div', null, h('p', { class: 'empty' }, 'Loading'));

  async function load() {
    const mine = ++ticket;
    try {
      const data = await get<{ total: number; rows: Student[] }>(`/students${query({ search: search.value, page })}`);
      if (mine !== ticket) return;
      list.replaceChildren(...(data.rows.length ? [
        h('p', { class: 'note' }, plural(data.total, 'student')),
        h('div', { class: 'scroll' }, h('table', null,
          h('thead', null, h('tr', null, h('th', null, 'Student'), h('th', null, 'Card'), h('th', null, 'Status'), h('th', null, h('span', { class: 'sr' }, 'Actions')))),
          h('tbody', null, data.rows.map(row)))),
        pager(page, data.total, 50, (p) => { page = p; void load(); }) ?? '',
      ] : [h('div', { class: 'empty' },
        h('p', null, search.value ? `No student matches “${search.value.trim()}”.` : 'No students yet. Add the first student, then register their card.'),
        search.value ? h('button', { onclick: () => { search.value = ''; void load(); search.focus(); } }, 'Clear search') : h('button', { onclick: () => edit() }, 'Add student'))]));
    } catch (err) {
      if (mine === ticket) list.replaceChildren(h('p', { class: 'error', role: 'alert' }, (err as Error).message));
    }
  }

  function row(s: Student) {
    return h('tr', { class: s.active ? '' : 'off' },
      h('td', null, h('b', null, s.studentNo), s.fullName && h('small', null, s.fullName)),
      h('td', null, s.uid ? [h('span', { class: 'uid' }, s.uid), h('small', null, kindLabel(s.kind))] : h('small', null, 'No card')),
      h('td', null, h('span', { class: `status ${s.active && s.inside ? 'is-in' : ''}` }, !s.active ? 'Not active' : s.inside ? 'Inside' : 'Outside')),
      h('td', { class: 'row-actions' },
        s.active && h('button', { class: s.uid && 'quiet', onclick: () => registerCard(s, load) }, s.uid ? 'Replace card' : 'Register card'),
        s.uid && h('button', { class: 'quiet', onclick: () => deactivate(s) }, 'Deactivate card'),
        h('button', { class: 'quiet', onclick: () => edit(s) }, 'Edit')));
  }

  async function edit(s?: Student) {
    let added: Student | undefined;
    const saved = await formModal(s ? 'Edit student' : 'Add student', [
      field('Student number', h('input', { name: 'studentNo', required: true, maxlength: 40, value: s?.studentNo ?? '', autocomplete: 'off' })),
      field('Name (optional)', h('input', { name: 'fullName', maxlength: 120, value: s?.fullName ?? '', autocomplete: 'off' }), 'Use made-up students until the university approves real records.'),
      ...(s ? [field('Status', select('active', [['yes', 'Active'], ['no', 'Not active, taps are refused']], s.active ? 'yes' : 'no'))] : []),
    ], s ? 'Save changes' : 'Add student', async (d) => {
      const body = { studentNo: d.studentNo, fullName: d.fullName, active: d.active !== 'no' };
      if (s) await put(`/students/${s.id}`, body);
      else added = { id: (await post<{ id: string }>('/students', body)).id, studentNo: d.studentNo!.trim(), fullName: d.fullName?.trim() || null, active: true, uid: null, kind: null, inside: false };
    });
    if (!saved) return;
    void load();
    // A new student cannot tap in without a card, so that step comes next.
    if (added) await registerCard(added, load, true);
    else toast('Changes saved');
  }

  async function deactivate(s: Student) {
    const saved = await formModal(`Deactivate the card of ${s.studentNo}?`, [
      h('p', null, 'The stations will refuse this card. Past visits stay in the records.', s.inside ? ' This student is still inside, so close the visit on the Visits page when they leave.' : ''),
      field('Reason', h('input', { name: 'reason', required: true, maxlength: 500, placeholder: 'For example: card lost' })),
    ], 'Deactivate card', async (d) => { await post(`/students/${s.id}/deactivate-card`, { reason: d.reason }); }, true);
    if (saved) { toast('Card deactivated'); void load(); }
  }

  let typing = 0;
  search.addEventListener('input', () => { clearTimeout(typing); typing = window.setTimeout(() => { page = 1; void load(); }, 250); });
  root.append(
    h('header', { class: 'page-head' }, h('h1', null, 'Students'), h('button', { class: 'primary', onclick: () => edit() }, 'Add student')),
    h('div', { class: 'filters' }, search), list);
  void load();
}

interface Registration { status: string; uid: string | null; rejectedUid: string | null; secondsLeft: number }
const STEPS = ['Card type', 'Tap the card', 'Confirm'];
const LIMIT = 60;

/** 60-second registration: pick the card type, tap at the Time-In station, check the ID, confirm. */
async function registerCard(s: Student, done: () => void, isNew = false) {
  let session = '';
  let timer = 0;
  let open = true;
  let confirmed = false;
  const kind = select('kind', KIND, 'school_id');
  const steps = h('ol', { class: 'steps' }, STEPS.map((t) => h('li', null, t)));
  const body = h('div', { class: 'register' });
  const { dialog, closed } = modal(`${s.uid ? 'Replace' : 'Register'} card for ${s.studentNo}`, [steps, body]);
  const cancel = (label = 'Cancel') => h('button', { type: 'button', onclick: () => dialog.close() }, label);
  const at = (step: number) => [...steps.children].forEach((li, i) => {
    li.className = i < step ? 'done' : '';
    if (i === step) li.setAttribute('aria-current', 'step'); else li.removeAttribute('aria-current');
  });

  /** The time left, as a bar that empties and as text. */
  function countdown() {
    const bar = h('progress', { max: LIMIT, 'aria-hidden': 'true' });
    const text = h('p', { class: 'note' });
    return { nodes: [h('div', { class: 'countdown' }, bar, text)], set: (seconds: number) => { bar.value = seconds; text.textContent = `${seconds} seconds left`; } };
  }

  function choose(message = '') {
    session = '';
    at(0);
    const start = h('button', { class: 'primary', onclick: async () => {
      start.disabled = true;
      try {
        session = (await post<{ id: string }>('/registrations', { studentId: s.id, kind: kind.value })).id;
        if (!open) { void post(`/registrations/${session}/cancel`); return; }
        waitForTap();
      } catch (err) { choose((err as Error).message); }
    } }, 'Start registration');
    body.replaceChildren(
      ...(message ? [h('p', { class: 'error', role: 'alert' }, message)] : []),
      h('p', null, isNew && !message ? 'Student added. ' : '', s.uid ? `The current card ${s.uid} stops working once the new card is confirmed.` : 'Have the card ready. You will have 60 seconds to tap it at the Time-In station and confirm it here.'),
      field('Card type', kind, 'Time-in taps are paused during registration.'),
      h('div', { class: 'actions' }, cancel(isNew ? 'Not now' : 'Cancel'), start));
    start.focus();
  }

  function waitForTap() {
    at(1);
    const left = countdown();
    left.set(LIMIT);
    const rejected = h('p', { class: 'error', role: 'alert' });
    body.replaceChildren(h('div', { class: 'tapping', 'aria-hidden': 'true' }, h('i', { class: 'reader' }), h('i', { class: 'card' })), h('p', { class: 'big', role: 'status' }, 'Tap the card at the Time-In station'), ...left.nodes, rejected, h('div', { class: 'actions' }, cancel()));
    async function poll() {
      try {
        const r = await get<Registration>(`/registrations/${session}`, 5000);
        if (!open || !session) return;
        if (r.status === 'expired') return choose('The 60 seconds ran out. Start again.');
        if (r.status === 'captured' && r.uid) return confirm(r.uid, r.secondsLeft);
        left.set(r.secondsLeft);
        const text = r.rejectedUid ? `Card ${r.rejectedUid} already belongs to a student. Tap another card.` : '';
        if (rejected.textContent !== text) rejected.textContent = text;
      } catch { /* a missed poll is retried */ }
      if (open) timer = window.setTimeout(poll, 1000);
    }
    void poll();
  }

  function confirm(uid: string, seconds: number) {
    at(2);
    const left = countdown();
    left.set(seconds);
    const tick = window.setInterval(() => {
      if (!open || !button.isConnected) return clearInterval(tick);
      left.set(--seconds);
      if (seconds <= 0) { clearInterval(tick); choose('The 60 seconds ran out. Start again.'); }
    }, 1000);
    const button = h('button', { class: 'primary', onclick: async () => {
      button.disabled = true;
      try {
        await post(`/registrations/${session}/confirm`);
        confirmed = true;
        dialog.close();
      } catch (err) { clearInterval(tick); choose((err as Error).message); }
    } }, 'Confirm card');
    body.replaceChildren(h('p', { role: 'status' }, 'Card read: ', h('span', { class: 'big uid' }, uid)),
      h('p', null, `Give this card to ${s.fullName ? `${s.fullName}, student ` : 'student '}${s.studentNo}?`), ...left.nodes,
      h('div', { class: 'actions' }, cancel(), button));
    button.focus();
  }

  choose();
  await closed;
  open = false;
  clearTimeout(timer);
  if (confirmed) toast('Card registered');
  else if (session) await post(`/registrations/${session}/cancel`).catch(() => {});
  done();
}
