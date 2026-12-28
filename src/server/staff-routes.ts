import { Router, type Request } from 'express';
import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { newStationKey, requireAdmin, requireStaff } from './auth.js';
import { toCsv } from './csv.js';
import { call, HttpError } from './db.js';

const id = z.uuid();
const date = z.iso.date();
const time = z.iso.datetime({ offset: true });
const text = z.string().max(500);

function parse<T extends z.ZodType>(schema: T, value: unknown): z.infer<T> {
  const result = schema.safeParse(value);
  if (!result.success) throw new HttpError(400, `Check this field: ${result.error.issues[0]?.path.join('.') || 'request'}.`);
  return result.data;
}

const paging = { page: z.coerce.number().int().min(1).default(1), search: z.string().trim().max(100).default('') };
const PAGE = 50;

const visitQuery = z.object({
  ...paging, from: date.optional(), to: date.optional(),
  status: z.enum(['open', 'review', 'completed', 'closed_unknown', 'void']).optional(),
});
const range = z.object({ from: date, to: date });

function parseRange(req: Request) {
  const r = parse(range, req.query);
  const days = (Date.parse(r.to) - Date.parse(r.from)) / 86_400_000;
  if (days < 0) throw new HttpError(400, 'The start date must be before the end date.');
  if (days > 366) throw new HttpError(400, 'Choose a period of one year or less.');
  return r;
}

export function staffRoutes(db: SupabaseClient) {
  const router = Router();
  router.use(requireStaff(db));

  router.get('/me', (_req, res) => {
    const { email, full_name, role } = res.locals.staff;
    res.json({ email, fullName: full_name, role });
  });

  router.get('/dashboard', async (_req, res) => { res.json(await call(db, 'dashboard')); });

  // ------------------------------------------------------------ students and cards
  router.get('/students', async (req, res) => {
    const q = parse(z.object(paging), req.query);
    res.json(await call(db, 'list_students', { p_search: q.search, p_limit: PAGE, p_offset: (q.page - 1) * PAGE }));
  });
  const student = z.object({ studentNo: z.string().max(40), fullName: z.string().max(120).default(''), active: z.boolean().default(true) });
  const saveStudent = (staff: string, studentId: string | null, body: unknown) => {
    const s = parse(student, body);
    return call<string>(db, 'save_student', {
      p_staff: staff, p_id: studentId, p_student_no: s.studentNo, p_full_name: s.fullName, p_active: s.active,
    });
  };
  router.post('/students', async (req, res) => {
    res.status(201).json({ id: await saveStudent(res.locals.staff.user_id, null, req.body) });
  });
  router.put('/students/:id', async (req, res) => {
    res.json({ id: await saveStudent(res.locals.staff.user_id, parse(id, req.params.id), req.body) });
  });
  router.post('/students/:id/deactivate-card', async (req, res) => {
    const { reason } = parse(z.object({ reason: text }), req.body);
    await call(db, 'deactivate_card', { p_staff: res.locals.staff.user_id, p_student: parse(id, req.params.id), p_reason: reason });
    res.json({ ok: true });
  });

  router.post('/registrations', async (req, res) => {
    const b = parse(z.object({ studentId: id, kind: z.enum(['school_id', 'supplementary']) }), req.body);
    const session = await call<string>(db, 'start_registration', { p_staff: res.locals.staff.user_id, p_student: b.studentId, p_kind: b.kind });
    res.status(201).json({ id: session });
  });
  router.get('/registrations/:id', async (req, res) => {
    res.json(await call(db, 'registration_state', { p_staff: res.locals.staff.user_id, p_session: parse(id, req.params.id) }));
  });
  router.post('/registrations/:id/:step', async (req, res) => {
    const step = parse(z.enum(['confirm', 'cancel']), req.params.step);
    await call(db, 'finish_registration', {
      p_staff: res.locals.staff.user_id, p_session: parse(id, req.params.id), p_confirm: step === 'confirm',
    });
    res.json({ ok: true });
  });

  // ------------------------------------------------------------ visits
  interface VisitRow { studentNo: string; fullName: string | null; timeIn: string; timeOut: string | null; status: string; corrected: boolean; needsReview: boolean }
  const listVisits = (query: unknown, limit: number, offset?: number) => {
    const q = parse(visitQuery, query);
    return call<{ total: number; rows: VisitRow[] }>(db, 'list_visits', {
      p_from: q.from ?? null, p_to: q.to ?? null, p_search: q.search, p_status: q.status ?? null,
      p_limit: limit, p_offset: offset ?? (q.page - 1) * limit,
    });
  };
  router.get('/visits', async (req, res) => { res.json(await listVisits(req.query, PAGE)); });
  router.get('/visits.csv', async (req, res) => {
    const rows: VisitRow[] = [];
    for (;;) {
      const page = await listVisits(req.query, 5000, rows.length);
      rows.push(...page.rows);
      if (page.rows.length < 5000) break;
    }
    const status: Record<string, string> = { open: 'Inside', completed: 'Completed', closed_unknown: 'Left, time unknown', void: 'Removed' };
    res.type('text/csv').send(toCsv(
      ['Student number', 'Name', 'Date', 'Time in', 'Date out', 'Time out', 'Minutes', 'Status', 'Corrected'],
      rows.map((v) => [
        v.studentNo, v.fullName ?? '', phDate(v.timeIn), phTime(v.timeIn), v.timeOut ? phDate(v.timeOut) : '', v.timeOut ? phTime(v.timeOut) : '',
        v.timeOut ? Math.round((Date.parse(v.timeOut) - Date.parse(v.timeIn)) / 60_000) : '',
        v.needsReview ? 'Missed time-out' : status[v.status] ?? v.status, v.corrected ? 'Yes' : '',
      ]),
    ));
  });
  router.post('/visits', async (req, res) => {
    const b = parse(z.object({ studentId: id, timeIn: time, timeOut: time.nullable(), reason: text }), req.body);
    const visit = await call<string>(db, 'add_visit', {
      p_staff: res.locals.staff.user_id, p_student: b.studentId, p_in: b.timeIn, p_out: b.timeOut, p_reason: b.reason,
    });
    res.status(201).json({ id: visit });
  });
  router.post('/visits/:id/correct', async (req, res) => {
    const b = parse(z.object({
      action: z.enum(['set_times', 'close_unknown', 'void']), timeIn: time.nullish(), timeOut: time.nullish(), reason: text,
    }), req.body);
    await call(db, 'correct_visit', {
      p_staff: res.locals.staff.user_id, p_visit: parse(id, req.params.id), p_action: b.action,
      p_in: b.timeIn ?? null, p_out: b.timeOut ?? null, p_reason: b.reason,
    });
    res.json({ ok: true });
  });
  router.get('/changes', async (req, res) => {
    const q = parse(z.object({ visit: id.optional(), page: paging.page }), req.query);
    res.json(await call(db, 'list_changes', { p_visit: q.visit ?? null, p_limit: PAGE, p_offset: (q.page - 1) * PAGE }));
  });

  // ------------------------------------------------------------ reports
  router.get('/analytics', async (req, res) => {
    const r = parseRange(req);
    res.json(await call(db, 'analytics', { p_from: r.from, p_to: r.to }));
  });

  // ------------------------------------------------------------ settings
  router.get('/settings', async (_req, res) => {
    const [settings, stations] = await Promise.all([
      db.from('settings').select('capacity, cooldown_seconds').single(),
      db.from('stations').select('id, name, direction, active, last_seen_at, key_hash').order('direction'),
    ]);
    if (settings.error || stations.error) throw new Error('settings lookup failed');
    res.json({
      capacity: settings.data.capacity, cooldownSeconds: settings.data.cooldown_seconds,
      stations: stations.data.map((s) => ({
        id: s.id, name: s.name, direction: s.direction, active: s.active, lastSeenAt: s.last_seen_at, hasKey: s.key_hash !== null,
      })),
    });
  });
  router.put('/settings', async (req, res) => {
    const b = parse(z.object({ capacity: z.number().int().min(1).max(100_000).nullable(), cooldownSeconds: z.number().int().min(0).max(60) }), req.body);
    await call(db, 'save_settings', { p_staff: res.locals.staff.user_id, p_capacity: b.capacity, p_cooldown: b.cooldownSeconds });
    res.json({ ok: true });
  });
  router.put('/stations/:id', requireAdmin, async (req, res) => {
    const b = parse(z.object({ active: z.boolean() }), req.body);
    await call(db, 'save_station', { p_staff: res.locals.staff.user_id, p_station: req.params.id, p_active: b.active, p_key_hash: null });
    res.json({ ok: true });
  });
  router.post('/stations/:id/key', requireAdmin, async (req, res) => {
    const { key, hash } = newStationKey();
    await call(db, 'save_station', { p_staff: res.locals.staff.user_id, p_station: req.params.id, p_active: null, p_key_hash: hash });
    res.json({ key });
  });

  router.get('/staff', requireAdmin, async (_req, res) => {
    const { data, error } = await db.from('staff').select('user_id, email, full_name, role, active').order('full_name');
    if (error) throw new Error(`staff list: ${error.message}`);
    res.json(data.map((s) => ({ id: s.user_id, email: s.email, fullName: s.full_name, role: s.role, active: s.active })));
  });
  const staffFields = { fullName: z.string().trim().min(1).max(120), role: z.enum(['admin', 'librarian']) };
  router.post('/staff', requireAdmin, async (req, res) => {
    const b = parse(z.object({ ...staffFields, email: z.email(), password: z.string().min(10).max(72) }), req.body);
    const created = await db.auth.admin.createUser({ email: b.email, password: b.password, email_confirm: true });
    if (created.error) {
      throw new HttpError(created.error.code === 'email_exists' ? 409 : 400,
        created.error.code === 'email_exists' ? 'An account with this email already exists.' : created.error.message);
    }
    const user = created.data.user;
    try {
      await call(db, 'save_staff', {
        p_staff: res.locals.staff.user_id, p_user: user.id, p_email: b.email, p_full_name: b.fullName, p_role: b.role, p_active: true,
      });
    } catch (err) {
      await db.auth.admin.deleteUser(user.id); // no half-made account
      throw err;
    }
    res.status(201).json({ id: user.id });
  });
  router.put('/staff/:id', requireAdmin, async (req, res) => {
    const b = parse(z.object({ ...staffFields, active: z.boolean() }), req.body);
    const user = parse(id, req.params.id);
    const { data } = await db.from('staff').select('email').eq('user_id', user).maybeSingle();
    if (!data) throw new HttpError(404, 'Staff account not found.');
    await call(db, 'save_staff', {
      p_staff: res.locals.staff.user_id, p_user: user, p_email: data.email, p_full_name: b.fullName, p_role: b.role, p_active: b.active,
    });
    res.json({ ok: true });
  });
  return router;
}

const PH = 'Asia/Manila';
const phDate = (iso: string) => new Date(iso).toLocaleDateString('en-CA', { timeZone: PH });
const phTime = (iso: string) => new Date(iso).toLocaleTimeString('en-GB', { timeZone: PH });
