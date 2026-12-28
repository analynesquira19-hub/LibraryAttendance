// Runs the real server against a local Supabase (npx supabase start).
// It deletes all data, so it refuses to run against anything but localhost.
// Test names follow Table 3 of the manuscript.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { after, before, beforeEach, test } from 'node:test';
import { createClient } from '@supabase/supabase-js';
import { createApp } from '../src/server/app.js';

const env = JSON.parse(execFileSync('npx', ['supabase', 'status', '-o', 'json'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }));
assert.match(env.API_URL, /^http:\/\/(127\.0\.0\.1|localhost):/, 'tests only run against a local Supabase');
const config = { url: env.API_URL, publishableKey: env.PUBLISHABLE_KEY, secretKey: env.SECRET_KEY };
const browser = createClient(config.url, config.publishableKey, { auth: { persistSession: false } });

let server: Server;
let base = '';
const PASSWORD = 'test-password-1';
const tokens: Record<'admin' | 'librarian' | 'outsider', string> = { admin: '', librarian: '', outsider: '' };
const keys: Record<string, string> = {};

/** Direct SQL, for resetting and for placing visits at exact times. */
function sql(query: string) {
  return execFileSync('docker', ['exec', '-i', 'supabase_db_library-attendance', 'psql', '-U', 'postgres', '-qAt', '-v', 'ON_ERROR_STOP=1'], { input: query, encoding: 'utf8' }).trim();
}

async function api(method: string, path: string, body?: unknown, token = tokens.librarian) {
  const res = await fetch(`${base}/api${path}`, {
    method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, text, body: text.startsWith('{') || text.startsWith('[') ? JSON.parse(text) : null };
}

async function tap(station: 'TIME-IN' | 'TIME-OUT', uid: string, requestId: string = randomUUID(), key = keys[station]!) {
  const res = await fetch(`${base}/api/station/scans`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-station-id': station, 'x-station-key': key }, body: JSON.stringify({ requestId, uid }),
  });
  return { status: res.status, ...(await res.json()) } as { status: number; ok: boolean; result: string; recordedAt: string; lcd: [string, string]; replayed: boolean };
}

const uid = (n: number) => `AA0000${n.toString(16).padStart(2, '0').toUpperCase()}`;
/** Ten fictional students, S-0 to S-9, with cards AA000000 to AA000009. */
function seed(cooldown = 0) {
  sql(`truncate public.students, public.credentials, public.visits, public.scans, public.registration_sessions, public.change_log;
       update public.settings set capacity = 5, cooldown_seconds = ${cooldown}; update public.stations set active = true;
       insert into public.students (student_no, full_name) select 'S-' || g, 'Test Student ' || g from generate_series(0, 9) g;
       insert into public.credentials (student_id, uid, kind) select id, 'AA0000' || lpad(to_hex(right(student_no, 1)::int), 2, '0'), 'supplementary' from public.students;`);
}
const studentId = (no: string) => sql(`select id from public.students where student_no = '${no}'`);
const count = (where = 'true') => Number(sql(`select count(*) from public.visits where ${where}`));
const dashboard = async () => (await api('GET', '/dashboard')).body;

before(async () => {
  sql('delete from public.change_log; delete from public.registration_sessions; delete from public.credentials; delete from public.staff; delete from auth.users;');
  const adminDb = createClient(config.url, config.secretKey, { auth: { persistSession: false } });
  for (const role of ['admin', 'librarian', 'outsider'] as const) {
    const { data, error } = await adminDb.auth.admin.createUser({ email: `${role}@example.test`, password: PASSWORD, email_confirm: true });
    assert.ifError(error);
    if (role === 'admin') assert.ifError((await adminDb.rpc('create_first_admin', { p_user: data.user!.id, p_email: data.user!.email, p_full_name: 'Admin' })).error);
    if (role === 'librarian') sql(`insert into public.staff values ('${data.user!.id}', 'librarian@example.test', 'Librarian', 'librarian')`);
    const signedIn = await browser.auth.signInWithPassword({ email: `${role}@example.test`, password: PASSWORD });
    assert.ifError(signedIn.error);
    tokens[role] = signedIn.data.session!.access_token;
  }
  server = createApp(config).listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  for (const id of ['TIME-IN', 'TIME-OUT']) keys[id] = (await api('POST', `/stations/${id}/key`, {}, tokens.admin)).body.key;
});
after(() => { server?.close(); });
beforeEach(() => seed());

test('1. ten entries and ten exits are recorded with the right time, under 3 seconds', async () => {
  const times: number[] = [];
  for (const [station, result] of [['TIME-IN', 'TIME_IN'], ['TIME-OUT', 'TIME_OUT']] as const) {
    for (let i = 0; i < 10; i++) {
      const start = Date.now();
      const r = await tap(station, uid(i));
      times.push(Date.now() - start);
      assert.equal(r.result, result);
      assert.ok(Math.abs(Date.parse(r.recordedAt) - start) < 2000);
      assert.ok(r.lcd.every((line) => line.length <= 16));
    }
  }
  assert.ok(times.reduce((a, b) => a + b) / times.length < 3000);
  assert.equal(count("status = 'completed' and station_in = 'TIME-IN' and station_out = 'TIME-OUT'"), 10);
});

test('2. invalid cards, repeated entries and exits without a visit change nothing', async () => {
  await tap('TIME-IN', uid(0));
  for (let i = 0; i < 5; i++) {
    assert.equal((await tap('TIME-IN', `BB00000${i}`)).result, 'UNKNOWN_CARD');
    assert.equal((await tap('TIME-IN', uid(0))).result, 'ALREADY_INSIDE');
    assert.equal((await tap('TIME-OUT', uid(i + 1))).result, 'NOT_INSIDE');
  }
  assert.equal(count(), 1);
  assert.equal((await dashboard()).count, 1);
});

test('2. a second tap within the cooldown is refused at both stations', async () => {
  seed(5);
  assert.equal((await tap('TIME-IN', uid(0))).result, 'TIME_IN');
  assert.equal((await tap('TIME-IN', uid(0))).result, 'TOO_SOON');
  assert.equal((await tap('TIME-OUT', uid(0))).result, 'TOO_SOON');
  sql("update public.scans set scanned_at = scanned_at - interval '6 seconds'");
  assert.equal((await tap('TIME-OUT', uid(0))).result, 'TIME_OUT');
});

test('2. card IDs are accepted in the forms RC522 sketches print', async () => {
  assert.equal((await tap('TIME-IN', ' aa 00 00 00')).result, 'TIME_IN');
  assert.equal((await tap('TIME-OUT', 'aa:00:00:00')).result, 'TIME_OUT');
  assert.equal((await tap('TIME-IN', 'not a card')).status, 400);
});

const register = async (no: string, kind = 'school_id') => (await api('POST', '/registrations', { studentId: studentId(no), kind })).body.id as string;

test('3. a new card is registered by tapping, without opening a visit', async () => {
  const add = await api('POST', '/students', { studentNo: ' N-1 ', fullName: 'New Student' });
  assert.equal(add.status, 201);
  assert.equal((await api('POST', '/students', { studentNo: 'N-1' })).status, 409);
  const id = await register('N-1');
  assert.equal((await tap('TIME-IN', 'CC000001')).result, 'REGISTRATION_CAPTURED');
  assert.equal((await tap('TIME-IN', uid(1))).result, 'REGISTRATION_BUSY');
  const state = (await api('GET', `/registrations/${id}`)).body;
  assert.deepEqual([state.status, state.uid], ['captured', 'CC000001']);
  assert.equal((await api('POST', `/registrations/${id}/confirm`, {}, tokens.admin)).status, 404, 'only the staff member who started it');
  assert.equal((await api('POST', `/registrations/${id}/confirm`)).status, 200);
  assert.equal(count(), 0);
  assert.equal((await tap('TIME-IN', 'CC000001')).result, 'TIME_IN');
});

test('3. a card in use cannot be given to a second student', async () => {
  const id = await register('S-0');
  assert.equal((await tap('TIME-IN', uid(1))).result, 'REGISTRATION_CARD_IN_USE');
  const state = (await api('GET', `/registrations/${id}`)).body;
  assert.deepEqual([state.status, state.rejectedUid], ['waiting', uid(1)]);
  assert.equal((await api('POST', `/registrations/${id}/confirm`)).status, 409);
});

test('3. replacing a card keeps the open visit and retires the old card', async () => {
  await tap('TIME-IN', uid(0));
  const id = await register('S-0', 'supplementary');
  await tap('TIME-IN', 'CC000002');
  await api('POST', `/registrations/${id}/confirm`);
  assert.equal((await tap('TIME-OUT', uid(0))).result, 'CARD_INACTIVE');
  assert.equal((await tap('TIME-OUT', 'CC000002')).result, 'TIME_OUT');
});

test('3. a deactivated card and an inactive student are refused', async () => {
  assert.equal((await api('POST', `/students/${studentId('S-0')}/deactivate-card`, { reason: ' ' })).status, 400);
  assert.equal((await api('POST', `/students/${studentId('S-0')}/deactivate-card`, { reason: 'Lost' })).status, 200);
  assert.equal((await tap('TIME-IN', uid(0))).result, 'CARD_INACTIVE');
  await api('PUT', `/students/${studentId('S-1')}`, { studentNo: 'S-1', active: false });
  assert.equal((await tap('TIME-IN', uid(1))).result, 'CARD_INACTIVE');
});

test('3. registration ends after 60 seconds or when cancelled, then time-in works again', async () => {
  let id = await register('S-0');
  assert.equal((await api('POST', '/registrations', { studentId: studentId('S-1'), kind: 'school_id' })).status, 409);
  sql("update public.registration_sessions set expires_at = now() - interval '1 second'");
  assert.equal((await api('GET', `/registrations/${id}`)).body.status, 'expired');
  assert.equal((await tap('TIME-IN', uid(1))).result, 'TIME_IN');
  id = await register('S-0');
  await api('POST', `/registrations/${id}/cancel`);
  assert.equal((await tap('TIME-IN', uid(2))).result, 'TIME_IN');
});

test('4 and 5. a retry after a lost reply returns the first result and records nothing new', async () => {
  const request = randomUUID();
  const first = await tap('TIME-IN', uid(0), request);
  const retry = await tap('TIME-IN', uid(0), request);
  assert.deepEqual([retry.result, retry.recordedAt, retry.replayed], ['TIME_IN', first.recordedAt, true]);
  const headers = { 'x-station-id': 'TIME-IN', 'x-station-key': keys['TIME-IN']! };
  assert.equal((await fetch(`${base}/api/station/scans/${request}`, { headers })).status, 200);
  assert.equal((await fetch(`${base}/api/station/scans/${randomUUID()}`, { headers })).status, 404);
  assert.equal(count(), 1);
});

test('4. when the database is unreachable the station is told it is not confirmed', async () => {
  const down = createApp({ ...config, url: 'http://127.0.0.1:9' }).listen(0);
  const quiet = console.error;
  console.error = () => {};
  try {
    const res = await fetch(`http://127.0.0.1:${(down.address() as AddressInfo).port}/api/station/scans`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-station-id': 'TIME-IN', 'x-station-key': 'x' }, body: '{}',
    });
    assert.equal(res.status, 503);
    assert.equal((await res.json()).ok, false);
  } finally { console.error = quiet; down.close(); }
});

test('6 and 7. occupancy and capacity alerts follow entries and exits', async () => {
  const seen = [];
  for (let i = 0; i < 6; i++) { await tap('TIME-IN', uid(i)); const d = await dashboard(); seen.push([d.count, d.level, d.remaining]); }
  for (let i = 0; i < 4; i++) { await tap('TIME-OUT', uid(i)); const d = await dashboard(); seen.push([d.count, d.level, d.remaining]); }
  assert.deepEqual(seen, [
    [1, 'normal', 4], [2, 'normal', 3], [3, 'normal', 2], [4, 'near', 1], [5, 'full', 0], [6, 'above', 0],
    [5, 'full', 0], [4, 'near', 1], [3, 'normal', 2], [2, 'normal', 3],
  ]);
  await api('PUT', '/settings', { capacity: null, cooldownSeconds: 0 });
  assert.equal((await dashboard()).level, 'unset');
});

const visit = (no: number, timeIn: string, timeOut: string | null, status = timeOut ? 'completed' : 'open') =>
  sql(`insert into public.visits (student_id, time_in, time_out, status) select id, '${timeIn}+08', ${timeOut ? `'${timeOut}+08'` : 'null'}, '${status}' from public.students where student_no = 'S-${no}'`);
const analytics = async (from: string, to: string) => (await api('GET', `/analytics?from=${from}&to=${to}`)).body;

test('8. analytics match five hand-computed datasets', async () => {
  // Empty period: no peak and no average.
  let a = await analytics('2026-03-01', '2026-03-02');
  assert.deepEqual([a.entries, a.peakHours, a.averageMinutes, a.daily.length], [0, [], null, 2]);

  // One student twice in a day counts as two visits, one student. 30 and 90 minutes average 60.
  visit(0, '2026-03-02 09:00', '2026-03-02 09:30');
  visit(0, '2026-03-02 09:45', '2026-03-02 11:15');
  a = await analytics('2026-03-02', '2026-03-02');
  assert.deepEqual([a.entries, a.students, a.averageMinutes, a.peakHours, a.frequent[0].entries], [2, 1, 60, [9], 2]);

  // Two hours with the same count are both peaks.
  visit(1, '2026-03-03 10:00', '2026-03-03 10:10');
  visit(2, '2026-03-03 14:59:59', '2026-03-03 15:20');
  assert.deepEqual((await analytics('2026-03-03', '2026-03-03')).peakHours, [10, 14]);

  // Open visits and unknown departures count as entries but not in the average. Removed visits do not count.
  visit(3, '2026-03-04 08:00', '2026-03-04 08:45');
  visit(4, '2026-03-04 08:05', null);
  visit(5, '2026-03-04 08:10', null, 'closed_unknown');
  visit(6, '2026-03-04 08:15', '2026-03-04 12:00', 'void');
  a = await analytics('2026-03-04', '2026-03-04');
  assert.deepEqual([a.entries, a.completed, a.averageMinutes, a.stillOpen, a.unknownDeparture], [3, 1, 45, 1, 1]);

  // Days and months change at midnight in the Philippines, not in UTC.
  visit(7, '2026-03-31 23:59', '2026-04-01 00:09');
  visit(8, '2026-04-01 00:00', '2026-04-01 00:20');
  a = await analytics('2026-03-31', '2026-04-01');
  assert.deepEqual(a.daily, [{ date: '2026-03-31', entries: 1 }, { date: '2026-04-01', entries: 1 }]);
  assert.deepEqual(a.monthly.map((m: { month: string; entries: number }) => [m.month, m.entries]), [['2026-03', 1], ['2026-04', 1]]);
});

test('8. a correction changes the report', async () => {
  visit(0, '2026-03-02 09:00', '2026-03-02 09:30');
  const id = sql('select id from public.visits');
  await api('POST', `/visits/${id}/correct`, { action: 'set_times', timeIn: '2026-03-02T09:00:00+08:00', timeOut: '2026-03-02T10:00:00+08:00', reason: 'Wrong time-out' });
  assert.equal((await analytics('2026-03-02', '2026-03-02')).averageMinutes, 60);
});

test('9. people without access are refused', async () => {
  assert.equal((await api('GET', '/visits', undefined, '')).status, 401);
  assert.equal((await api('GET', '/visits', undefined, 'made.up.token')).status, 401);
  assert.equal((await api('GET', '/students', undefined, tokens.outsider)).status, 403);
  assert.equal((await api('GET', '/staff')).status, 403, 'librarian on an admin page');
  assert.equal((await api('PUT', '/settings', { capacity: 5, cooldownSeconds: 1 })).status, 403, 'librarian changing the cooldown');
  assert.equal((await tap('TIME-IN', uid(0), randomUUID(), 'wrong-key')).status, 401);
  assert.equal((await tap('TIME-IN', uid(0), randomUUID(), keys['TIME-OUT'])).status, 401, "the other station's key");
  await api('PUT', '/stations/TIME-IN', { active: false }, tokens.admin);
  assert.equal((await tap('TIME-IN', uid(0))).status, 401, 'station turned off');
  assert.equal(count(), 0);
});

test('9. browser keys cannot reach the database directly', async () => {
  for (const token of [undefined, tokens.admin]) {
    const direct = createClient(config.url, config.publishableKey, { auth: { persistSession: false }, ...(token && { global: { headers: { authorization: `Bearer ${token}` } } }) });
    for (const table of ['students', 'visits', 'stations', 'staff']) assert.ok((await direct.from(table).select('*')).error, table);
    assert.ok((await direct.rpc('dashboard')).error);
    assert.ok((await direct.rpc('record_scan', { p_station: 'TIME-IN', p_request: 'x'.repeat(8), p_uid: uid(0) })).error);
  }
  assert.ok((await browser.auth.signUp({ email: 'someone@example.test', password: PASSWORD })).error, 'public sign-up is off');
});

test('9. staff accounts: added by an admin, blocked at once when turned off', async () => {
  const made = await api('POST', '/staff', { fullName: 'Second', role: 'librarian', email: 'second@example.test', password: PASSWORD }, tokens.admin);
  assert.equal(made.status, 201);
  const { data } = await browser.auth.signInWithPassword({ email: 'second@example.test', password: PASSWORD });
  assert.equal((await api('GET', '/me', undefined, data.session!.access_token)).status, 200);
  await api('PUT', `/staff/${made.body.id}`, { fullName: 'Second', role: 'librarian', active: false }, tokens.admin);
  assert.equal((await api('GET', '/me', undefined, data.session!.access_token)).status, 403);
});

test('10. taps at the same moment never open two visits', async () => {
  for (let i = 0; i < 5; i++) {
    const pair = await Promise.all([tap('TIME-IN', uid(i)), tap('TIME-IN', uid(i))]);
    assert.deepEqual(pair.map((r) => r.result).sort(), ['ALREADY_INSIDE', 'TIME_IN']);
  }
  assert.equal(count("status = 'open'"), 5);
  // The same request sent twice at once is still one tap.
  const request = randomUUID();
  const same = await Promise.all([tap('TIME-OUT', uid(0), request), tap('TIME-OUT', uid(0), request)]);
  assert.deepEqual(same.map((r) => r.result), ['TIME_OUT', 'TIME_OUT']);
  // Entry and exit together end in one valid order or the other.
  await Promise.all([tap('TIME-IN', uid(9)), tap('TIME-OUT', uid(9))]);
  assert.ok(count(`student_id = '${studentId('S-9')}'`) === 1);
});

test('10. three ways to settle a missed time-out, each with a history entry', async () => {
  for (const n of [0, 1, 2]) visit(n, '2026-03-02 09:00', null);
  const ids = [0, 1, 2].map((n) => sql(`select id from public.visits where student_id = '${studentId(`S-${n}`)}'`));
  let d = await dashboard();
  assert.deepEqual([d.count, d.needsReview], [3, 3]);
  assert.equal((await tap('TIME-IN', uid(0))).lcd[0], 'Missed time-out');

  const send = (id: string, body: object) => api('POST', `/visits/${id}/correct`, body);
  assert.equal((await send(ids[0]!, { action: 'set_times', timeIn: '2026-03-02T09:00:00+08:00', timeOut: '2026-03-02T11:00:00+08:00' , reason: '' })).status, 400);
  assert.equal((await send(ids[0]!, { action: 'set_times', timeIn: '2026-03-02T09:00:00+08:00', timeOut: '2026-03-02T08:00:00+08:00', reason: 'x' })).status, 400);
  assert.equal((await send(ids[0]!, { action: 'set_times', timeIn: '2026-03-02T09:00:00+08:00', timeOut: '2026-03-02T11:00:00+08:00', reason: 'Seen leaving' })).status, 200);
  assert.equal((await send(ids[1]!, { action: 'close_unknown', reason: 'Not in the library' })).status, 200);
  d = await dashboard();
  assert.deepEqual([d.count, d.needsReview], [1, 1], 'the unverified visit stays flagged');
  assert.equal((await send(ids[2]!, { action: 'void', reason: 'Test tap' })).status, 200);
  assert.equal((await dashboard()).count, 0);

  const log = (await api('GET', `/changes?visit=${ids[0]}`)).body;
  assert.deepEqual([log.total, log.rows[0].staff, log.rows[0].reason, log.rows[0].before.status, log.rows[0].after.status], [1, 'Librarian', 'Seen leaving', 'open', 'completed']);
});

test('10. a missed visit can be added, but not over another visit or in the future', async () => {
  visit(0, '2026-03-02 09:00', '2026-03-02 10:00');
  const add = (timeIn: string, timeOut: string | null) => api('POST', '/visits', { studentId: studentId('S-0'), timeIn, timeOut, reason: 'Paper record' });
  assert.equal((await add('2026-03-02T09:30:00+08:00', '2026-03-02T11:00:00+08:00')).status, 409);
  assert.equal((await add('2099-01-01T09:00:00+08:00', null)).status, 400);
  assert.equal((await add('2026-03-02T13:00:00+08:00', '2026-03-02T14:00:00+08:00')).status, 201);
});

test('the export holds every visit and keeps formulas as text', async () => {
  sql(`update public.students set full_name = '=1+1' where student_no = 'S-0'`);
  visit(0, '2026-03-02 09:00', '2026-03-02 10:30');
  const res = await api('GET', '/visits.csv?from=2026-03-02&to=2026-03-02');
  assert.equal(res.text.replace('\uFEFF', '').split('\r\n')[1], "S-0,'=1+1,2026-03-02,09:00:00,2026-03-02,10:30:00,90,Completed,");
});
