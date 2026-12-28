import { get, post, put, query, type Me } from '../api.js';
import { field, formModal, h, modal, pager, select, toast } from '../dom.js';
import { day, time } from '../format.js';
import { changeList, type Change } from './visits.js';

interface Station { id: string; name: string; direction: string; active: boolean; lastSeenAt: string | null; hasKey: boolean }
interface Settings { capacity: number | null; cooldownSeconds: number; stations: Station[] }
interface Account { id: string; email: string; fullName: string; role: string; active: boolean }
const ROLES: [string, string][] = [['librarian', 'Librarian'], ['admin', 'Administrator']];

export function settingsPage(root: HTMLElement, me: Me) {
  const admin = me.role === 'admin';
  const rules = h('section', { class: 'setting' });
  const stations = h('section', { class: 'setting' });
  const staff = h('section', { class: 'setting' });
  const changes = h('section', { class: 'setting' });
  let page = 1;

  /** Reload one section and show its own error, so one failure does not hide the rest. */
  const guard = (box: HTMLElement, load: () => Promise<Node[]>) => load().then((n) => box.replaceChildren(...n),
    (err: Error) => box.replaceChildren(h('p', { class: 'error', role: 'alert' }, err.message)));

  const loadSettings = () => guard(rules, async () => {
    const s = await get<Settings>('/settings');
    stations.replaceChildren(h('h2', null, 'Scanning stations'), h('div', { class: 'scroll' }, h('table', null,
      h('thead', null, h('tr', null, h('th', null, 'Station'), h('th', null, 'Last contact'), h('th', null, 'Status'), admin && h('th', null, h('span', { class: 'sr' }, 'Actions')))),
      h('tbody', null, s.stations.map((t) => h('tr', null,
        h('td', null, h('b', null, t.name), h('small', null, `ID: ${t.id}`)),
        h('td', null, t.lastSeenAt ? `${day(t.lastSeenAt)}, ${time(t.lastSeenAt)}` : 'Not yet'),
        h('td', null, !t.active ? 'Turned off' : t.hasKey ? 'On' : 'Needs a key'),
        admin && h('td', { class: 'row-actions' },
          h('button', { onclick: () => issueKey(t) }, t.hasKey ? 'New key' : 'Create key'),
          h('button', { onclick: () => turn(t) }, t.active ? 'Turn off' : 'Turn on'))))))));

    const capacity = h('input', { type: 'number', min: 1, max: 100000, step: 1, value: s.capacity ?? '', placeholder: 'Not set' });
    const cooldown = h('input', { type: 'number', min: 0, max: 60, step: 1, required: true, value: s.cooldownSeconds, disabled: !admin });
    const error = h('p', { class: 'error', role: 'alert' });
    return [h('h2', null, 'Capacity and taps'), h('form', { class: 'inline-form', onsubmit: async (e: SubmitEvent) => {
      e.preventDefault();
      error.textContent = '';
      try {
        await put('/settings', { capacity: capacity.value ? Number(capacity.value) : null, cooldownSeconds: Number(cooldown.value) });
        toast('Settings saved');
        refresh();
      } catch (err) { error.textContent = (err as Error).message; }
    } },
      field('Student capacity', capacity, 'Alerts start at 80% and again when full. Leave empty to turn alerts off.'),
      field('Seconds between taps', cooldown, admin ? 'A second tap of the same card within this time is ignored.' : 'Only an administrator can change this.'),
      error, h('div', null, h('button', { class: 'primary' }, 'Save settings')))];
  });

  async function turn(t: Station) {
    const save = async () => { await put(`/stations/${t.id}`, { active: !t.active }); };
    if (t.active) {
      const off = await formModal(`Turn off ${t.name}?`, [h('p', null, 'It stops recording taps until you turn it on again.')], 'Turn off', save, true);
      if (!off) return;
      toast('Station turned off');
    } else {
      try { await save(); toast('Station turned on'); } catch (err) { toast((err as Error).message, true); }
    }
    refresh();
  }

  async function issueKey(t: Station) {
    let key = '';
    const saved = await formModal(`${t.hasKey ? 'Replace' : 'Create'} the key for ${t.name}?`, [
      h('p', null, t.hasKey ? 'The key now in the ESP32 stops working at once. The station cannot record taps until you put the new key in it.' : 'The ESP32 sends this key with every tap to prove it is your station.'),
    ], t.hasKey ? 'Replace key' : 'Create key', async () => { key = (await post<{ key: string }>(`/stations/${t.id}/key`)).key; }, t.hasKey);
    if (!saved) return;
    const { dialog, closed } = modal(`Key for ${t.name}`, [
      h('p', null, 'Copy it into the ESP32 code now. It is shown only once.'),
      h('p', { class: 'secret' }, key),
      h('div', { class: 'actions' },
        h('button', { onclick: () => navigator.clipboard.writeText(key).then(() => toast('Key copied'), () => toast('Select the key and copy it')) }, 'Copy key'),
        h('button', { class: 'primary', onclick: () => dialog.close() }, 'Done')),
    ]);
    await closed;
    refresh();
  }

  const loadStaff = () => guard(staff, async () => {
    const rows = await get<Account[]>('/staff');
    return [h('div', { class: 'section-head' }, h('h2', null, 'Staff accounts'), h('button', { onclick: () => editStaff() }, 'Add staff')),
      h('div', { class: 'scroll' }, h('table', null,
        h('thead', null, h('tr', null, h('th', null, 'Name'), h('th', null, 'Role'), h('th', null, 'Status'), h('th', null, h('span', { class: 'sr' }, 'Actions')))),
        h('tbody', null, rows.map((a) => h('tr', { class: a.active ? '' : 'off' }, h('td', null, h('b', null, a.fullName), h('small', null, a.email)),
          h('td', null, ROLES.find(([r]) => r === a.role)?.[1]), h('td', null, a.active ? 'Active' : 'Not active'),
          h('td', { class: 'row-actions' }, h('button', { onclick: () => editStaff(a) }, 'Edit')))))))];
  });

  async function editStaff(a?: Account) {
    const saved = await formModal(a ? 'Edit staff account' : 'Add staff account', [
      field('Name', h('input', { name: 'fullName', required: true, maxlength: 120, value: a?.fullName ?? '', autocomplete: 'off' })),
      ...(a ? [] : [
        field('Email', h('input', { name: 'email', type: 'email', required: true, autocomplete: 'off' })),
        field('Password', h('input', { name: 'password', type: 'password', required: true, minlength: 10, maxlength: 72, autocomplete: 'new-password' }), 'At least 10 characters. Give it to the person privately.')]),
      field('Role', select('role', ROLES, a?.role ?? 'librarian'), 'Administrators also manage stations and staff accounts.'),
      ...(a ? [field('Status', select('active', [['yes', 'Active'], ['no', 'Not active, cannot use the website']], a.active ? 'yes' : 'no'))] : []),
    ], a ? 'Save changes' : 'Add staff', async (d) => {
      await (a ? put(`/staff/${a.id}`, { fullName: d.fullName, role: d.role, active: d.active === 'yes' })
        : post('/staff', { fullName: d.fullName, role: d.role, email: d.email, password: d.password }));
    });
    if (saved) { toast(a ? 'Changes saved' : 'Staff added'); refresh(); }
  }

  const loadChanges = () => guard(changes, async () => {
    const data = await get<{ total: number; rows: Change[] }>(`/changes${query({ page })}`);
    return [h('h2', null, 'Change history'), data.rows.length ? changeList(data.rows) : h('p', { class: 'empty' }, 'No changes yet.'),
      pager(page, data.total, 50, (p) => { page = p; void loadChanges(); }) ?? h('span')];
  });

  function refresh() {
    void loadSettings();
    if (admin) void loadStaff();
    void loadChanges();
  }
  root.append(h('header', { class: 'page-head' }, h('h1', null, 'Settings')), h('div', { class: 'stack' }, rules, stations, admin ? staff : '', changes));
  refresh();
}
