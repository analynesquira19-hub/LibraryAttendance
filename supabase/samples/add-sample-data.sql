-- Made-up students, cards and about two months of visits, for trying out the app.
-- Every sample student number starts with SAMPLE-. Remove them all with
-- remove-sample-data.sql before the formal tests or before adding real records.
do $$
declare
  first_names text[] := array['Ana','Ben','Carla','Dino','Ella','Felix','Gina','Hugo','Iris','Jose','Kara','Leo','Mia','Noel','Olga',
    'Paolo','Queenie','Ramon','Sara','Tomas','Uma','Victor','Wena','Xander','Yna','Zandro','Alma','Bong','Celia','Dante',
    'Edna','Frank','Gemma','Henry','Ivy','Jun','Karen','Lito','Mona','Nilo'];
  hours int[] := array[8,8,9,9,9,10,10,10,10,11,11,13,13,14,14,14,15,15,16,16];  -- busiest at 10 AM
  d date; today date := (now() at time zone 'Asia/Manila')::date;
  i int; wanted int; t_in timestamptz; t_out timestamptz; sid uuid; r int;
begin
  if exists (select 1 from public.students where student_no like 'SAMPLE-%') then
    raise exception 'Sample data is already there. Run remove-sample-data.sql first.';
  end if;

  insert into public.students (student_no, full_name)
  select 'SAMPLE-' || lpad(n::text, 3, '0'), first_names[n] || ' Sample' from generate_series(1, 40) n;
  insert into public.credentials (student_id, uid, kind)
  select s.id, 'FACE' || upper(lpad(to_hex(right(s.student_no, 3)::int), 4, '0')),
         case when right(s.student_no, 3)::int % 3 = 0 then 'supplementary' else 'school_id' end
    from public.students s where s.student_no like 'SAMPLE-%';

  -- hashtext gives the same "random" visits on every run. No Sundays; Saturdays are quiet.
  for d in select generate_series(today - 60, today, interval '1 day')::date loop
    continue when extract(dow from d) = 0;
    wanted := case when extract(dow from d) = 6 then 6 else 13 + abs(hashtext(d::text)) % 12 end;
    for i, sid in
      select row_number() over (), x.id from (
        select s.id from public.students s where s.student_no like 'SAMPLE-%'
         -- lower numbers visit more often, so the report has regular visitors
         order by abs(hashtext(d || s.student_no)) % 1000 * (1 + right(s.student_no, 3)::int / 20.0) limit wanted) x
    loop
      r := abs(hashtext(d || ':' || i));
      t_in := (d + make_interval(hours => hours[1 + r % 20], mins => r / 20 % 60, secs => r / 1200 % 60)) at time zone 'Asia/Manila';
      t_out := t_in + make_interval(mins => 15 + r / 7 % 130, secs => r / 11 % 60);
      continue when t_out > now();
      insert into public.visits (student_id, time_in, time_out, status, station_in, station_out)
      values (sid, t_in, t_out, 'completed', 'TIME-IN', 'TIME-OUT');
    end loop;
  end loop;

  -- One missed time-out from the last open day, to try the correction steps.
  d := today - case extract(dow from today) when 1 then 2 else 1 end;
  select s.id into sid from public.students s
   where s.student_no like 'SAMPLE-%' and not exists
     (select 1 from public.visits v where v.student_id = s.id and v.time_in >= d::timestamp at time zone 'Asia/Manila')
   order by s.student_no limit 1;
  insert into public.visits (student_id, time_in, station_in)
  values (sid, (d + time '15:20') at time zone 'Asia/Manila', 'TIME-IN');

  -- Three students inside right now.
  insert into public.visits (student_id, time_in, station_in)
  select x.id, now() - make_interval(mins => 12 + 19 * x.n::int), 'TIME-IN'
    from (select s.id, row_number() over (order by s.student_no) n from public.students s
           where s.student_no like 'SAMPLE-%' and not exists (select 1 from public.visits v
             where v.student_id = s.id and (v.status = 'open' or v.time_out > now() - interval '2 hours')) limit 3) x;

  -- Matching taps for today, shown under the latest taps.
  insert into public.scans (station_id, request_id, uid, student_id, visit_id, result, accepted, response, scanned_at)
  select e.station, 'sample-' || e.result || '-' || e.visit_id, c.uid, e.student_id, e.visit_id, e.result, true,
         jsonb_build_object('ok', true, 'result', e.result, 'sample', true), e.at
    from (select v.id as visit_id, v.student_id, 'TIME-IN' as station, 'TIME_IN' as result, v.time_in as at from public.visits v
          union all
          select v.id, v.student_id, 'TIME-OUT', 'TIME_OUT', v.time_out from public.visits v where v.time_out is not null) e
    join public.credentials c on c.student_id = e.student_id and c.uid like 'FACE%'
   where e.at >= today::timestamp at time zone 'Asia/Manila'
   order by e.at;
end $$;
