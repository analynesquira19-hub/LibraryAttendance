-- Removes everything that belongs to students whose number starts with SAMPLE-.
-- Other students, staff, stations and settings are not touched.
do $$
declare ids uuid[];
begin
  select array_agg(id) into ids from public.students where student_no like 'SAMPLE-%';
  delete from public.scans where student_id = any (ids) or visit_id in (select id from public.visits where student_id = any (ids));
  delete from public.change_log where student_id = any (ids);
  delete from public.registration_sessions where student_id = any (ids);
  delete from public.visits where student_id = any (ids);
  delete from public.credentials where student_id = any (ids);
  delete from public.students where id = any (ids);
end $$;
