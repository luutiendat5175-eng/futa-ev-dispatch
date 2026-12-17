begin;

drop trigger if exists enforce_vehicle_handover_transition on public.dispatch_tasks;

-- Restore the earlier photo checks with no requirement for a bus driver's report.
create or replace function public.assert_early_photo_access(p_actor_id uuid,p_task_id uuid,p_expected_status public.dispatch_task_status)
returns public.dispatch_tasks language plpgsql security definer set search_path=public as $$
declare task public.dispatch_tasks;
begin
  if not exists(select 1 from public.profiles where id=p_actor_id and role='lai_xe' and is_active) then raise exception 'TASK_ACTION_FORBIDDEN'; end if;
  perform set_config('request.jwt.claim.sub',p_actor_id::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',p_actor_id,'role','authenticated')::text,true);
  select * into task from public.dispatch_tasks where id=p_task_id;
  if task.id is null then raise exception 'TASK_NOT_FOUND'; end if;
  if task.status is distinct from p_expected_status then raise exception 'TASK_INVALID_TRANSITION'; end if;
  if not exists(select 1 from public.work_sessions where profile_id=p_actor_id and checked_out_at is null) then raise exception 'ATTENDANCE_REQUIRED'; end if;
  if task.status='giao_tram_sac' or (task.status='chua_sac' and task.assigned_profile_id is null) then
    if not public.can_access_station(task.to_station_id) then raise exception 'TASK_ACTION_FORBIDDEN'; end if;
  elsif task.assigned_profile_id is distinct from p_actor_id then raise exception 'TASK_ACTION_FORBIDDEN'; end if;
  if task.status not in ('chua_sac','nhan_xe_dau_ben','giao_tram_sac','nhan_tram_sac','giao_dau_ben') then raise exception 'TASK_INVALID_TRANSITION'; end if;
  if task.status in ('chua_sac','giao_tram_sac') and exists(select 1 from public.dispatch_tasks where id<>p_task_id and assigned_profile_id=p_actor_id and status in ('nhan_xe_dau_ben','nhan_tram_sac') and task_type='di_chuyen') then raise exception 'EMPLOYEE_ACTIVE_TASK'; end if;
  return task;
end $$;

drop function if exists public.enforce_vehicle_handover_transition();
drop function if exists public.assert_vehicle_handover_ready(public.dispatch_tasks);

-- Keep the existing signature for a rolling deploy so older workers can still record progress.
create or replace function public.save_shift_sheet_progress(p_source text, p_plan uuid, p_date date, p_next_row integer, p_require_report boolean)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform pg_advisory_xact_lock(hashtextextended(p_source,2));
  insert into public.vehicle_shift_sheet_progress(source_key, service_date, next_row)
    values(p_source, p_date, p_next_row)
    on conflict (source_key) do update set
      service_date=excluded.service_date,
      next_row=case when vehicle_shift_sheet_progress.service_date=excluded.service_date
        then greatest(vehicle_shift_sheet_progress.next_row,excluded.next_row) else excluded.next_row end,
      synced_at=clock_timestamp()
    where vehicle_shift_sheet_progress.service_date<=excluded.service_date;
end $$;

update public.daily_plans set require_depot_handover=false where require_depot_handover;

notify pgrst, 'reload schema';
commit;
