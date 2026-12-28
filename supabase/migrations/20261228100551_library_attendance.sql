-- Library attendance: tables, rules and functions.
-- Only the Node.js server (service_role) can reach this data. The browser and
-- the ESP32 stations never talk to these tables directly.

-- ---------------------------------------------------------------- tables

create table public.staff (
  user_id    uuid primary key references auth.users (id) on delete restrict,
  email      text not null,
  full_name  text not null,
  role       text not null check (role in ('admin', 'librarian')),
  active     boolean not null default true,
  created_at timestamptz not null default now()
);

create table public.students (
  id         uuid primary key default gen_random_uuid(),
  student_no text not null unique check (student_no = btrim(student_no) and student_no <> ''),
  full_name  text,
  active     boolean not null default true,
  created_at timestamptz not null default now()
);

create table public.stations (
  id           text primary key check (id ~ '^[A-Z0-9-]{3,32}$'),
  name         text not null,
  direction    text not null check (direction in ('in', 'out')),
  key_hash     text,                       -- SHA-256 of the station key; null = no key issued yet
  active       boolean not null default true,
  last_seen_at timestamptz
);

create table public.credentials (
  id          uuid primary key default gen_random_uuid(),
  student_id  uuid not null references public.students (id),
  uid         text not null check (uid ~ '^([0-9A-F]{8}|[0-9A-F]{14}|[0-9A-F]{20})$'),
  kind        text not null check (kind in ('school_id', 'supplementary')),
  status      text not null default 'active' check (status in ('active', 'replaced', 'deactivated')),
  assigned_by uuid references public.staff (user_id),
  assigned_at timestamptz not null default now(),
  ended_by    uuid references public.staff (user_id),
  ended_at    timestamptz
);
-- A card belongs to one student, and a student has one active card.
create unique index credentials_one_active_uid     on public.credentials (uid)        where status = 'active';
create unique index credentials_one_active_student on public.credentials (student_id) where status = 'active';
create index credentials_uid on public.credentials (uid);
create index credentials_student on public.credentials (student_id);

create table public.visits (
  id             uuid primary key default gen_random_uuid(),
  student_id     uuid not null references public.students (id),
  time_in        timestamptz not null,
  time_out       timestamptz,
  -- closed_unknown: staff confirmed the student left, but not when.
  status         text not null default 'open' check (status in ('open', 'completed', 'closed_unknown', 'void')),
  station_in     text references public.stations (id),
  station_out    text references public.stations (id),
  corrected      boolean not null default false,
  created_at     timestamptz not null default now(),
  check (time_out is null or time_out >= time_in),
  check (status <> 'completed' or time_out is not null),
  check (status not in ('open', 'closed_unknown') or time_out is null)
);
-- A student cannot be inside twice, whatever the timing of the taps.
create unique index visits_one_open_per_student on public.visits (student_id) where status = 'open';
create index visits_time_in on public.visits (time_in);
create index visits_student on public.visits (student_id, time_in);

-- Every tap, accepted or not. The stored response makes retries safe.
create table public.scans (
  id         bigint generated always as identity primary key,
  station_id text not null references public.stations (id),
  request_id text not null,
  uid        text not null,
  student_id uuid references public.students (id),
  visit_id   uuid references public.visits (id),
  result     text not null,
  accepted   boolean not null,
  response   jsonb not null,
  scanned_at timestamptz not null,
  unique (station_id, request_id)
);
create index scans_uid_accepted on public.scans (uid, scanned_at desc) where accepted;
create index scans_time on public.scans (scanned_at desc);
create index scans_student on public.scans (student_id);
create index scans_visit on public.scans (visit_id);

create table public.registration_sessions (
  id         uuid primary key default gen_random_uuid(),
  student_id uuid not null references public.students (id),
  staff_id   uuid not null references public.staff (user_id),
  station_id text not null references public.stations (id),
  kind       text not null check (kind in ('school_id', 'supplementary')),
  status     text not null default 'waiting'
             check (status in ('waiting', 'captured', 'confirmed', 'cancelled', 'expired')),
  uid        text,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null
);
create unique index registration_one_live_per_station
  on public.registration_sessions (station_id) where status in ('waiting', 'captured');
create index registration_student on public.registration_sessions (student_id);
create index registration_staff on public.registration_sessions (staff_id);

create table public.settings (
  id               int primary key default 1 check (id = 1),
  capacity         int check (capacity > 0),        -- null = capacity not set, alerts off
  cooldown_seconds int not null default 5 check (cooldown_seconds between 0 and 60)
);

-- Who changed what, when and why. Rows are only ever added.
create table public.change_log (
  id         bigint generated always as identity primary key,
  staff_id   uuid references public.staff (user_id),
  action     text not null,
  student_id uuid references public.students (id),
  visit_id   uuid references public.visits (id),
  reason     text,
  before     jsonb,
  after      jsonb,
  created_at timestamptz not null default now()
);
create index change_log_visit on public.change_log (visit_id);
create index change_log_student on public.change_log (student_id);
create index change_log_staff on public.change_log (staff_id);

insert into public.settings (id) values (1);
insert into public.stations (id, name, direction) values
  ('TIME-IN',  'Time-In station',  'in'),
  ('TIME-OUT', 'Time-Out station', 'out');

-- ---------------------------------------------------------------- helpers

create function public.ph_date(ts timestamptz) returns date
language sql stable set search_path = '' as $$
  select (ts at time zone 'Asia/Manila')::date
$$;

-- Messages raised with a PTxxx code are written for staff to read; the server
-- passes them on with that HTTP status.
create function public.require_staff(p_staff uuid, p_admin boolean default false) returns void
language plpgsql stable set search_path = '' as $$
begin
  if not exists (select 1 from public.staff s
                 where s.user_id = p_staff and s.active and (s.role = 'admin' or not p_admin)) then
    raise exception 'Your account is not allowed to do this.' using errcode = 'PT403';
  end if;
end $$;

create function public.require_reason(p_reason text) returns void
language plpgsql immutable set search_path = '' as $$
begin
  if coalesce(btrim(p_reason), '') = '' then
    raise exception 'Write a reason for this change.' using errcode = 'PT400';
  end if;
end $$;

-- ---------------------------------------------------------------- station tap

create function public.record_scan(p_station text, p_request text, p_uid text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  st       public.stations;
  reg      public.registration_sessions;
  card     public.credentials;
  stu      public.students;
  v        public.visits;
  prior    jsonb;
  t        timestamptz;
  cooldown int;
  code     text;
  ok       boolean := false;
  line1    text;
  line2    text := '';
  visit    uuid;
  resp     jsonb;
begin
  -- Taps from one station are handled one at a time, so a retry that arrives
  -- while the first attempt is still running waits and then sees its result.
  select * into st from public.stations where id = p_station and active for update;
  if not found then
    raise exception 'Station is not active.' using errcode = 'PT403';
  end if;

  select s.response into prior from public.scans s
   where s.station_id = p_station and s.request_id = p_request;
  if found then
    return prior || jsonb_build_object('replayed', true);
  end if;

  t := clock_timestamp();

  if st.direction = 'in' then
    select * into reg from public.registration_sessions r
     where r.station_id = p_station and r.status in ('waiting', 'captured') and r.expires_at > t
     for update;
  end if;

  if reg.id is not null then
    -- Registration mode: normal time-ins are paused.
    if reg.status = 'captured' then
      code := 'REGISTRATION_BUSY'; line1 := 'Registering card'; line2 := 'Please wait';
    elsif exists (select 1 from public.credentials c where c.uid = p_uid and c.status = 'active') then
      code := 'REGISTRATION_CARD_IN_USE'; line1 := 'Card already'; line2 := 'registered';
    else
      update public.registration_sessions set status = 'captured', uid = p_uid where id = reg.id;
      code := 'REGISTRATION_CAPTURED'; ok := true; line1 := 'Card read'; line2 := 'Confirm on site';
    end if;
  else
    select * into card from public.credentials c where c.uid = p_uid and c.status = 'active';
    if not found then
      if exists (select 1 from public.credentials c where c.uid = p_uid) then
        code := 'CARD_INACTIVE'; line1 := 'Card not active';
      else
        code := 'UNKNOWN_CARD'; line1 := 'Card not known';
      end if;
      line2 := 'Ask librarian';
    else
      -- Taps for one student are handled one at a time, across both stations.
      select * into stu from public.students s where s.id = card.student_id for update;
      t := clock_timestamp();
      select s.cooldown_seconds into cooldown from public.settings s where s.id = 1;
      select * into v from public.visits x where x.student_id = stu.id and x.status = 'open';

      if not stu.active
         or not exists (select 1 from public.credentials c where c.id = card.id and c.status = 'active') then
        code := 'CARD_INACTIVE'; line1 := 'Card not active'; line2 := 'Ask librarian';
      elsif exists (select 1 from public.scans s
                     where s.uid = p_uid and s.accepted and s.result in ('TIME_IN', 'TIME_OUT')
                       and s.scanned_at > t - make_interval(secs => cooldown)) then
        code := 'TOO_SOON'; line1 := 'Already recorded'; line2 := 'Wait a moment';
      elsif st.direction = 'in' and v.id is not null then
        code := 'ALREADY_INSIDE'; visit := v.id;
        if public.ph_date(v.time_in) < public.ph_date(t) then
          line1 := 'Missed time-out'; line2 := 'Ask librarian';
        else
          line1 := 'Already timed in'; line2 := 'Use Time-Out';
        end if;
      elsif st.direction = 'out' and v.id is null then
        code := 'NOT_INSIDE'; line1 := 'No time-in found'; line2 := 'Use Time-In';
      elsif st.direction = 'in' then
        insert into public.visits (student_id, time_in, station_in)
        values (stu.id, t, p_station) returning id into visit;
        code := 'TIME_IN'; ok := true; line1 := 'Time-in saved';
        line2 := to_char(t at time zone 'Asia/Manila', 'HH12:MI AM');
      else
        update public.visits x set time_out = t, status = 'completed', station_out = p_station
         where x.id = v.id;
        visit := v.id;
        code := 'TIME_OUT'; ok := true; line1 := 'Time-out saved';
        line2 := to_char(t at time zone 'Asia/Manila', 'HH12:MI AM');
      end if;
    end if;
  end if;

  resp := jsonb_build_object(
    'ok', ok, 'result', code, 'requestId', p_request, 'recordedAt', t,
    'lcd', jsonb_build_array(line1, line2), 'replayed', false);

  insert into public.scans (station_id, request_id, uid, student_id, visit_id, result, accepted, response, scanned_at)
  values (p_station, p_request, p_uid, stu.id, visit, code, ok, resp, t);
  update public.stations set last_seen_at = t where id = p_station;
  return resp;
end $$;

-- Lets a station ask what happened to a tap when the reply was lost.
create function public.find_scan(p_station text, p_request text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select s.response || jsonb_build_object('replayed', true) from public.scans s
   where s.station_id = p_station and s.request_id = p_request
$$;

create function public.station_status(p_station text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare reg public.registration_sessions;
begin
  update public.stations set last_seen_at = now() where id = p_station;
  select * into reg from public.registration_sessions r
   where r.station_id = p_station and r.status in ('waiting', 'captured') and r.expires_at > now();
  if found then
    return jsonb_build_object('mode', 'registration', 'serverTime', now(),
      'secondsLeft', ceil(extract(epoch from reg.expires_at - now()))::int,
      'lcd', case when reg.status = 'waiting' then jsonb_build_array('Tap to register', 'the new card')
                  else jsonb_build_array('Card read', 'Confirm on site') end);
  end if;
  return jsonb_build_object('mode', 'normal', 'serverTime', now(),
    'lcd', (select jsonb_build_array(case s.direction when 'in' then 'TIME-IN' else 'TIME-OUT' end, 'Tap your card')
              from public.stations s where s.id = p_station));
end $$;

-- ---------------------------------------------------------------- students and cards

create function public.save_student(p_staff uuid, p_id uuid, p_student_no text, p_full_name text, p_active boolean)
returns uuid language plpgsql security definer set search_path = '' as $$
declare old public.students; res public.students; no text := btrim(p_student_no); nm text := nullif(btrim(p_full_name), '');
begin
  perform public.require_staff(p_staff);
  if coalesce(no, '') = '' then
    raise exception 'Enter the student number.' using errcode = 'PT400';
  end if;
  if exists (select 1 from public.students s where s.student_no = no and s.id is distinct from p_id) then
    raise exception 'Student number % is already registered.', no using errcode = 'PT409';
  end if;
  if p_id is null then
    insert into public.students (student_no, full_name, active) values (no, nm, true) returning * into res;
  else
    select * into old from public.students s where s.id = p_id for update;
    if not found then raise exception 'Student not found.' using errcode = 'PT404'; end if;
    update public.students s set student_no = no, full_name = nm, active = p_active where s.id = p_id returning * into res;
  end if;
  insert into public.change_log (staff_id, action, student_id, before, after)
  values (p_staff, case when p_id is null then 'student_added' else 'student_edited' end, res.id,
          case when p_id is null then null else to_jsonb(old) end, to_jsonb(res));
  return res.id;
end $$;

create function public.start_registration(p_staff uuid, p_student uuid, p_kind text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare st text; sid uuid;
begin
  perform public.require_staff(p_staff);
  if not exists (select 1 from public.students s where s.id = p_student and s.active) then
    raise exception 'This student is not active.' using errcode = 'PT409';
  end if;
  select s.id into st from public.stations s where s.direction = 'in' and s.active order by s.id limit 1 for update;
  if st is null then
    raise exception 'The Time-In station is turned off. Turn it on in Settings first.' using errcode = 'PT409';
  end if;
  update public.registration_sessions r set status = 'expired'
   where r.station_id = st and r.status in ('waiting', 'captured') and r.expires_at <= clock_timestamp();
  if exists (select 1 from public.registration_sessions r where r.station_id = st and r.status in ('waiting', 'captured')) then
    raise exception 'Another card is being registered. Try again in a minute.' using errcode = 'PT409';
  end if;
  insert into public.registration_sessions (student_id, staff_id, station_id, kind, expires_at)
  values (p_student, p_staff, st, p_kind, clock_timestamp() + interval '60 seconds') returning id into sid;
  return sid;
end $$;

create function public.registration_state(p_staff uuid, p_session uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare r public.registration_sessions; rejected text;
begin
  select * into r from public.registration_sessions x where x.id = p_session and x.staff_id = p_staff;
  if not found then raise exception 'Registration not found.' using errcode = 'PT404'; end if;
  -- Tell the website when a card already in use was tapped during this session.
  select s.uid into rejected from public.scans s
   where s.station_id = r.station_id and s.result = 'REGISTRATION_CARD_IN_USE' and s.scanned_at >= r.created_at
   order by s.scanned_at desc limit 1;
  return jsonb_build_object('id', r.id, 'uid', r.uid, 'rejectedUid', rejected,
    'status', case when r.status in ('waiting', 'captured') and r.expires_at <= now() then 'expired' else r.status end,
    'secondsLeft', greatest(0, ceil(extract(epoch from r.expires_at - now()))::int));
end $$;

create function public.finish_registration(p_staff uuid, p_session uuid, p_confirm boolean) returns void
language plpgsql security definer set search_path = '' as $$
declare r public.registration_sessions; old public.credentials; res public.credentials;
begin
  perform public.require_staff(p_staff);
  select * into r from public.registration_sessions x where x.id = p_session and x.staff_id = p_staff for update;
  if not found then raise exception 'Registration not found.' using errcode = 'PT404'; end if;
  if not p_confirm then
    update public.registration_sessions x set status = 'cancelled' where x.id = r.id and x.status in ('waiting', 'captured');
    return;
  end if;
  if r.status = 'confirmed' then return; end if;
  if r.status <> 'captured' or r.expires_at <= clock_timestamp() then
    raise exception 'The 60 seconds ran out. Start the registration again.' using errcode = 'PT409';
  end if;
  perform 1 from public.students s where s.id = r.student_id for update;
  if exists (select 1 from public.credentials c where c.uid = r.uid and c.status = 'active') then
    raise exception 'This card is already registered to a student.' using errcode = 'PT409';
  end if;
  update public.credentials c set status = 'replaced', ended_by = p_staff, ended_at = now()
   where c.student_id = r.student_id and c.status = 'active' returning * into old;
  insert into public.credentials (student_id, uid, kind, assigned_by)
  values (r.student_id, r.uid, r.kind, p_staff) returning * into res;
  update public.registration_sessions x set status = 'confirmed' where x.id = r.id;
  insert into public.change_log (staff_id, action, student_id, before, after)
  values (p_staff, case when old.id is null then 'card_registered' else 'card_replaced' end, r.student_id,
          case when old.id is null then null else to_jsonb(old) end, to_jsonb(res));
end $$;

create function public.deactivate_card(p_staff uuid, p_student uuid, p_reason text) returns void
language plpgsql security definer set search_path = '' as $$
declare old public.credentials; res public.credentials;
begin
  perform public.require_staff(p_staff);
  perform public.require_reason(p_reason);
  perform 1 from public.students s where s.id = p_student for update;
  select * into old from public.credentials c where c.student_id = p_student and c.status = 'active';
  if not found then raise exception 'This student has no active card.' using errcode = 'PT409'; end if;
  update public.credentials c set status = 'deactivated', ended_by = p_staff, ended_at = now()
   where c.id = old.id returning * into res;
  insert into public.change_log (staff_id, action, student_id, reason, before, after)
  values (p_staff, 'card_deactivated', p_student, btrim(p_reason), to_jsonb(old), to_jsonb(res));
end $$;

-- ---------------------------------------------------------------- visit corrections

create function public.check_visit_times(p_student uuid, p_ignore uuid, p_in timestamptz, p_out timestamptz) returns void
language plpgsql stable set search_path = '' as $$
begin
  if p_in is null then raise exception 'Enter the time-in.' using errcode = 'PT400'; end if;
  if p_in > clock_timestamp() or p_out > clock_timestamp() then
    raise exception 'Times cannot be in the future.' using errcode = 'PT400';
  end if;
  if p_out < p_in then
    raise exception 'Time-out must be after time-in.' using errcode = 'PT400';
  end if;
  if exists (
    select 1 from public.visits v
     where v.student_id = p_student and v.id is distinct from p_ignore and v.status <> 'void'
       and tstzrange(v.time_in, case v.status when 'open' then 'infinity' when 'completed' then v.time_out else v.time_in end, '[]')
        && tstzrange(p_in, coalesce(p_out, 'infinity'), '[]')) then
    raise exception 'These times overlap another visit by this student.' using errcode = 'PT409';
  end if;
end $$;

-- p_action: set_times, close_unknown or void.
create function public.correct_visit(p_staff uuid, p_visit uuid, p_action text, p_in timestamptz, p_out timestamptz, p_reason text)
returns void language plpgsql security definer set search_path = '' as $$
declare old public.visits; res public.visits; sid uuid;
begin
  perform public.require_staff(p_staff);
  perform public.require_reason(p_reason);
  select v.student_id into sid from public.visits v where v.id = p_visit;
  if not found then raise exception 'Visit not found.' using errcode = 'PT404'; end if;
  perform 1 from public.students s where s.id = sid for update;
  select * into old from public.visits v where v.id = p_visit for update;
  if old.status = 'void' then
    raise exception 'This visit was already removed.' using errcode = 'PT409';
  end if;

  if p_action = 'set_times' then
    if p_out is null and old.status <> 'open' then
      raise exception 'Enter the time-out.' using errcode = 'PT400';
    end if;
    perform public.check_visit_times(sid, p_visit, p_in, p_out);
    update public.visits v set time_in = p_in, time_out = p_out, corrected = true,
           status = case when p_out is null then 'open' else 'completed' end
     where v.id = p_visit returning * into res;
  elsif p_action = 'close_unknown' then
    if old.status <> 'open' then
      raise exception 'This visit is already closed.' using errcode = 'PT409';
    end if;
    update public.visits v set status = 'closed_unknown', corrected = true where v.id = p_visit returning * into res;
  elsif p_action = 'void' then
    update public.visits v set status = 'void', corrected = true where v.id = p_visit returning * into res;
  else
    raise exception 'Unknown correction.' using errcode = 'PT400';
  end if;
  insert into public.change_log (staff_id, action, student_id, visit_id, reason, before, after)
  values (p_staff, 'visit_' || p_action, sid, p_visit, btrim(p_reason), to_jsonb(old), to_jsonb(res));
end $$;

create function public.add_visit(p_staff uuid, p_student uuid, p_in timestamptz, p_out timestamptz, p_reason text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare res public.visits;
begin
  perform public.require_staff(p_staff);
  perform public.require_reason(p_reason);
  perform 1 from public.students s where s.id = p_student for update;
  if not found then raise exception 'Student not found.' using errcode = 'PT404'; end if;
  perform public.check_visit_times(p_student, null, p_in, p_out);
  insert into public.visits (student_id, time_in, time_out, status, corrected)
  values (p_student, p_in, p_out, case when p_out is null then 'open' else 'completed' end, true) returning * into res;
  insert into public.change_log (staff_id, action, student_id, visit_id, reason, after)
  values (p_staff, 'visit_added', p_student, res.id, btrim(p_reason), to_jsonb(res));
  return res.id;
end $$;

-- ---------------------------------------------------------------- settings, stations, staff

create function public.save_settings(p_staff uuid, p_capacity int, p_cooldown int) returns void
language plpgsql security definer set search_path = '' as $$
declare old public.settings; res public.settings;
begin
  perform public.require_staff(p_staff);
  select * into old from public.settings s where s.id = 1 for update;
  if p_cooldown is distinct from old.cooldown_seconds then
    perform public.require_staff(p_staff, true);
  end if;
  update public.settings s set capacity = p_capacity, cooldown_seconds = p_cooldown where s.id = 1 returning * into res;
  insert into public.change_log (staff_id, action, before, after)
  values (p_staff, 'settings_changed', to_jsonb(old), to_jsonb(res));
end $$;

create function public.save_station(p_staff uuid, p_station text, p_active boolean, p_key_hash text) returns void
language plpgsql security definer set search_path = '' as $$
declare old public.stations; res public.stations;
begin
  perform public.require_staff(p_staff, true);
  select * into old from public.stations s where s.id = p_station for update;
  if not found then raise exception 'Station not found.' using errcode = 'PT404'; end if;
  update public.stations s set active = coalesce(p_active, s.active), key_hash = coalesce(p_key_hash, s.key_hash)
   where s.id = p_station returning * into res;
  insert into public.change_log (staff_id, action, before, after)
  values (p_staff, case when p_key_hash is null then 'station_changed' else 'station_key_issued' end,
          to_jsonb(old) - 'key_hash', to_jsonb(res) - 'key_hash');
end $$;

create function public.save_staff(p_staff uuid, p_user uuid, p_email text, p_full_name text, p_role text, p_active boolean) returns void
language plpgsql security definer set search_path = '' as $$
declare old public.staff; res public.staff;
begin
  perform public.require_staff(p_staff, true);
  select * into old from public.staff s where s.user_id = p_user for update;
  if p_user = p_staff and (not p_active or p_role <> 'admin') then
    raise exception 'You cannot remove your own admin access.' using errcode = 'PT409';
  end if;
  insert into public.staff as s (user_id, email, full_name, role, active)
  values (p_user, p_email, btrim(p_full_name), p_role, p_active)
  on conflict (user_id) do update set full_name = excluded.full_name, role = excluded.role, active = excluded.active
  returning * into res;
  insert into public.change_log (staff_id, action, before, after)
  values (p_staff, case when old.user_id is null then 'staff_added' else 'staff_changed' end,
          case when old.user_id is null then null else to_jsonb(old) end, to_jsonb(res));
end $$;

-- Used once by "npm run create-admin", when nobody can sign in yet.
create function public.create_first_admin(p_user uuid, p_email text, p_full_name text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  lock table public.staff in exclusive mode;
  if exists (select 1 from public.staff s where s.role = 'admin' and s.active) then
    raise exception 'There is already an administrator.' using errcode = 'PT409';
  end if;
  insert into public.staff (user_id, email, full_name, role) values (p_user, p_email, btrim(p_full_name), 'admin');
end $$;

-- ---------------------------------------------------------------- reading

create function public.dashboard() returns jsonb
language sql stable security definer set search_path = '' as $$
  with inside as (
    select v.id, v.time_in, s.student_no, s.full_name, public.ph_date(v.time_in) < public.ph_date(now()) as needs_review
      from public.visits v join public.students s on s.id = v.student_id where v.status = 'open'
  ), n as (select count(*)::int as c from inside)
  select jsonb_build_object(
    'serverTime', now(), 'count', n.c, 'capacity', cfg.capacity,
    'level', case when cfg.capacity is null then 'unset' when n.c > cfg.capacity then 'above'
                  when n.c = cfg.capacity then 'full' when n.c >= 0.8 * cfg.capacity then 'near' else 'normal' end,
    'remaining', greatest(0, cfg.capacity - n.c),
    'rate', round(100.0 * n.c / cfg.capacity)::int,
    'needsReview', (select count(*) from inside where needs_review),
    'entriesToday', (select count(*) from public.visits v where v.status <> 'void'
                      and v.time_in >= public.ph_date(now())::timestamp at time zone 'Asia/Manila'),
    'inside', coalesce((select jsonb_agg(jsonb_build_object('id', i.id, 'timeIn', i.time_in, 'studentNo', i.student_no,
                 'fullName', i.full_name, 'needsReview', i.needs_review) order by i.needs_review desc, i.time_in desc) from inside i), '[]'),
    'recent', coalesce((select jsonb_agg(jsonb_build_object('id', x.id, 'at', x.scanned_at, 'station', x.station_id, 'result', x.result,
                 'accepted', x.accepted, 'studentNo', x.student_no, 'uid', x.uid) order by x.id desc)
               from (select c.*, s.student_no from public.scans c left join public.students s on s.id = c.student_id
                      order by c.id desc limit 12) x), '[]'),
    'stations', (select jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name, 'active', t.active, 'lastSeenAt', t.last_seen_at)
                  order by t.direction) from public.stations t))
  from n, public.settings cfg
$$;

create function public.list_students(p_search text, p_limit int, p_offset int) returns jsonb
language sql stable security definer set search_path = '' as $$
  with m as (
    select s.*, c.uid, c.kind, exists (select 1 from public.visits v where v.student_id = s.id and v.status = 'open') as inside
      from public.students s left join public.credentials c on c.student_id = s.id and c.status = 'active'
     where coalesce(p_search, '') = '' or strpos(lower(s.student_no), lower(p_search)) > 0
        or strpos(lower(coalesce(s.full_name, '')), lower(p_search)) > 0 or c.uid = upper(p_search)
  )
  select jsonb_build_object('total', (select count(*) from m), 'rows', coalesce((
    select jsonb_agg(jsonb_build_object('id', x.id, 'studentNo', x.student_no, 'fullName', x.full_name, 'active', x.active,
      'uid', x.uid, 'kind', x.kind, 'inside', x.inside) order by x.student_no)
    from (select * from m order by student_no limit p_limit offset p_offset) x), '[]'))
$$;

-- p_status: open, review, completed, closed_unknown, void, or null for everything not removed.
create function public.list_visits(p_from date, p_to date, p_search text, p_status text, p_limit int, p_offset int) returns jsonb
language sql stable security definer set search_path = '' as $$
  with m as (
    select v.*, s.student_no, s.full_name, v.status = 'open' and public.ph_date(v.time_in) < public.ph_date(now()) as needs_review
      from public.visits v join public.students s on s.id = v.student_id
     where (p_from is null or v.time_in >= p_from::timestamp at time zone 'Asia/Manila')
       and (p_to is null or v.time_in < (p_to + 1)::timestamp at time zone 'Asia/Manila')
       and (coalesce(p_search, '') = '' or strpos(lower(s.student_no), lower(p_search)) > 0
            or strpos(lower(coalesce(s.full_name, '')), lower(p_search)) > 0)
  ), f as (
    select * from m where case when p_status is null then status <> 'void' when p_status = 'review' then needs_review else status = p_status end
  )
  select jsonb_build_object('total', (select count(*) from f), 'rows', coalesce((
    select jsonb_agg(jsonb_build_object('id', x.id, 'studentNo', x.student_no, 'fullName', x.full_name, 'timeIn', x.time_in,
      'timeOut', x.time_out, 'status', x.status, 'corrected', x.corrected, 'needsReview', x.needs_review) order by x.time_in desc, x.id)
    from (select * from f order by time_in desc, id limit p_limit offset p_offset) x), '[]'))
$$;

create function public.list_changes(p_visit uuid, p_limit int, p_offset int) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('total', (select count(*) from public.change_log l where p_visit is null or l.visit_id = p_visit),
    'rows', coalesce((select jsonb_agg(jsonb_build_object('id', x.id, 'at', x.created_at, 'action', x.action, 'staff', x.staff_name,
      'studentNo', x.student_no, 'reason', x.reason, 'before', x.before, 'after', x.after) order by x.id desc)
    from (select l.*, t.full_name as staff_name, s.student_no from public.change_log l
            left join public.staff t on t.user_id = l.staff_id left join public.students s on s.id = l.student_id
           where p_visit is null or l.visit_id = p_visit order by l.id desc limit p_limit offset p_offset) x), '[]'))
$$;

-- Entries are counted by time-in, in Philippine time. Average stay uses completed
-- visits only; open visits and unknown departures are left out.
create function public.analytics(p_from date, p_to date) returns jsonb
language sql stable security definer set search_path = '' as $$
  with v as (
    select x.student_id, x.status, x.time_in at time zone 'Asia/Manila' as t, extract(epoch from x.time_out - x.time_in) / 60 as mins
      from public.visits x
     where x.status <> 'void' and x.time_in >= p_from::timestamp at time zone 'Asia/Manila'
       and x.time_in < (p_to + 1)::timestamp at time zone 'Asia/Manila'
  ),
  h as (select g as hour, (select count(*) from v where extract(hour from v.t) = g)::int as n from generate_series(0, 23) g),
  d as (select g::date as day, coalesce(c.n, 0)::int as n
          from generate_series(p_from::timestamp, p_to::timestamp, interval '1 day') g
          left join (select t::date as day, count(*) as n from v group by 1) c on c.day = g::date),
  mo as (select to_char(v.t, 'YYYY-MM') as month, count(*)::int as n, count(distinct student_id)::int as students,
                avg(mins) filter (where status = 'completed') as avg_mins from v group by 1),
  f as (select s.student_no, s.full_name, count(*)::int as n from v join public.students s on s.id = v.student_id
         group by s.id order by n desc, s.student_no limit 10)
  select jsonb_build_object('from', p_from, 'to', p_to,
    'entries', (select count(*) from v), 'students', (select count(distinct student_id) from v),
    'completed', (select count(*) from v where status = 'completed'),
    'averageMinutes', (select round(avg(mins)::numeric, 1) from v where status = 'completed'),
    'stillOpen', (select count(*) from v where status = 'open'),
    'unknownDeparture', (select count(*) from v where status = 'closed_unknown'),
    'peakHours', coalesce((select jsonb_agg(h.hour order by h.hour) from h where h.n > 0 and h.n = (select max(n) from h)), '[]'),
    'hourly', (select jsonb_agg(jsonb_build_object('hour', hour, 'entries', n) order by hour) from h),
    'daily', coalesce((select jsonb_agg(jsonb_build_object('date', day, 'entries', n) order by day) from d), '[]'),
    'monthly', coalesce((select jsonb_agg(jsonb_build_object('month', month, 'entries', n, 'students', students,
                 'averageMinutes', round(avg_mins::numeric, 1)) order by month) from mo), '[]'),
    'frequent', coalesce((select jsonb_agg(jsonb_build_object('studentNo', student_no, 'fullName', full_name, 'entries', n)
                 order by n desc, student_no) from f), '[]'))
$$;

-- ---------------------------------------------------------------- access

alter table public.staff                 enable row level security;
alter table public.students              enable row level security;
alter table public.stations              enable row level security;
alter table public.credentials           enable row level security;
alter table public.visits                enable row level security;
alter table public.scans                 enable row level security;
alter table public.registration_sessions enable row level security;
alter table public.settings              enable row level security;
alter table public.change_log            enable row level security;
-- No policies on purpose: with RLS on and no policy, browser keys get nothing.

revoke all on all tables in schema public from anon, authenticated, service_role;
revoke all on all functions in schema public from public, anon, authenticated;
alter default privileges in schema public revoke execute on functions from public, anon, authenticated;
grant usage on schema public to service_role;
grant select on all tables in schema public to service_role;
grant execute on all functions in schema public to service_role;
