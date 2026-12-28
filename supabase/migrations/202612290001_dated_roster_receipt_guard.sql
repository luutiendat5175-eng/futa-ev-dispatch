-- Date selection is read-only outside the operational day. No rows are rewritten.
begin;
create or replace function public.assert_early_photo_access(p_actor_id uuid,p_task_id uuid,p_expected_status public.dispatch_task_status)
returns public.dispatch_tasks language plpgsql security definer set search_path=public as $$
declare task public.dispatch_tasks;
begin
  if not exists(select 1 from profiles where id=p_actor_id and role='lai_xe' and is_active) then raise exception 'TASK_ACTION_FORBIDDEN'; end if;
  perform set_config('request.jwt.claim.sub',p_actor_id::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',p_actor_id,'role','authenticated')::text,true);
  select * into task from dispatch_tasks where id=p_task_id;
  if task.id is null then raise exception 'TASK_NOT_FOUND'; end if;
  if task.status is distinct from p_expected_status then raise exception 'TASK_INVALID_TRANSITION'; end if;
  -- A dated roster preview never authorizes a new physical receipt.
  -- A driver may still finish their own journey from an earlier shift.
  if task.status in('chua_sac','giao_tram_sac','doi_sac') and not exists(
    select 1 from daily_plans where id=task.daily_plan_id
      and service_date=((clock_timestamp() at time zone 'Asia/Ho_Chi_Minh')-interval '8 hours')::date
  ) then raise exception 'TASK_SHIFT_NOT_ACTIVE'; end if;
  if not exists(select 1 from work_sessions where profile_id=p_actor_id and checked_out_at is null) then raise exception 'ATTENDANCE_REQUIRED'; end if;
  if task.status in('giao_tram_sac','doi_sac') or (task.status='chua_sac' and task.assigned_profile_id is null) then
    if not actor_can_access_plan_station(p_actor_id,task.daily_plan_id,task.to_station_id) then raise exception 'TASK_ACTION_FORBIDDEN'; end if;
  elsif task.assigned_profile_id is distinct from p_actor_id then raise exception 'TASK_ACTION_FORBIDDEN'; end if;
  if task.status not in('chua_sac','nhan_xe_dau_ben','giao_tram_sac','doi_sac','nhan_tram_sac','giao_dau_ben') then raise exception 'TASK_INVALID_TRANSITION'; end if;
  if task.task_type='di_chuyen' and task.status in('chua_sac','giao_tram_sac','doi_sac') then
    perform assert_vehicle_receiving_unlocked(task.daily_plan_id,task.vehicle_id);
    if exists(select 1 from dispatch_tasks where id<>p_task_id and assigned_profile_id=p_actor_id
      and status in('nhan_xe_dau_ben','nhan_tram_sac') and task_type='di_chuyen') then raise exception 'EMPLOYEE_ACTIVE_TASK'; end if;
  end if;
  return task;
end $$;
revoke all on function public.assert_early_photo_access(uuid,uuid,public.dispatch_task_status) from public,anon,authenticated;
grant execute on function public.assert_early_photo_access(uuid,uuid,public.dispatch_task_status) to service_role;
notify pgrst,'reload schema';
commit;
