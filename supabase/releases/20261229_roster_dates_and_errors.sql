-- Apply only after the 20261228 audit migrations. No production rows are edited.
begin;
create temporary table release_20261229_before on commit drop as select 'tasks' kind,count(*)::bigint n,md5(coalesce(string_agg(to_jsonb(t)::text,'|' order by id),'')) fingerprint from public.dispatch_tasks t union all select 'trips',count(*)::bigint,md5(coalesce(string_agg(to_jsonb(t)::text,'|' order by id),'')) from public.dispatch_trips t;
-- Date selection is read-only outside the operational day. No rows are rewritten.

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

-- Align newly imported Form reports with the evening-named roster. Existing rows are not rewritten.

create or replace function public.import_sheet_shift_reports(p_plan uuid, p_rows jsonb)
returns integer language plpgsql security definer set search_path = public as $$
declare saved integer;
begin
  insert into public.vehicle_shift_reports(daily_plan_id, vehicle_id, reported_at, imported_by)
    select p_plan, r.vehicle_id, max(r.reported_at), null
    from jsonb_to_recordset(p_rows) as r(vehicle_id uuid, reported_at timestamptz)
    join public.daily_plans plan on plan.id=p_plan
    where r.reported_at >= (plan.service_date + time '12:00') at time zone 'Asia/Ho_Chi_Minh'
      and r.reported_at < ((plan.service_date + 1) + time '12:00') at time zone 'Asia/Ho_Chi_Minh'
      and r.reported_at <= now() + interval '1 minute'
      and exists (select 1 from public.dispatch_tasks t where t.daily_plan_id=p_plan and t.vehicle_id=r.vehicle_id and t.task_type='di_chuyen' and t.status <> 'qua_han')
    group by r.vehicle_id
    order by r.vehicle_id
    on conflict (daily_plan_id, vehicle_id) do update set reported_at=excluded.reported_at, imported_by=null
    where excluded.reported_at > vehicle_shift_reports.reported_at;
  get diagnostics saved = row_count;
  return saved;
end $$;

create or replace function public.import_vehicle_signals(p_plan uuid, p_kind text, p_rows jsonb, p_actor uuid default null)
returns integer language plpgsql security definer set search_path = public as $$
declare matched integer; plan public.daily_plans; actor_role public.app_role;
begin
  select * into plan from public.daily_plans where id = p_plan;
  if plan.id is null then raise exception 'SIGNAL_PLAN_NOT_FOUND'; end if;
  if p_actor is not null then
    select role into actor_role from public.profiles where id=p_actor and is_active;
    if actor_role is null or actor_role not in ('admin','dieu_phoi') then raise exception 'HANDOVER_FORBIDDEN'; end if;
  end if;
  if p_kind = 'handover' then
    if p_actor is null then raise exception 'HANDOVER_FORBIDDEN'; end if;
    insert into public.vehicle_shift_reports(daily_plan_id, vehicle_id, reported_at, imported_by)
      select p_plan, r.vehicle_id, r.reported_at, p_actor
      from jsonb_to_recordset(p_rows) as r(vehicle_id uuid, reported_at timestamptz)
      where r.reported_at >= (plan.service_date + time '12:00') at time zone 'Asia/Ho_Chi_Minh'
        and r.reported_at < ((plan.service_date + 1) + time '12:00') at time zone 'Asia/Ho_Chi_Minh'
        and exists (select 1 from public.dispatch_tasks t where t.daily_plan_id=p_plan and t.vehicle_id=r.vehicle_id and t.task_type='di_chuyen' and t.status <> 'qua_han'
          and (actor_role='admin' or exists (select 1 from public.employee_station_base_assignments a where a.profile_id=p_actor and a.charging_station_id=t.to_station_id and a.is_active)))
      on conflict (daily_plan_id, vehicle_id) do update set reported_at=excluded.reported_at, imported_by=excluded.imported_by
      where excluded.reported_at > vehicle_shift_reports.reported_at;
  elsif p_kind = 'charging' then
    insert into public.vehicle_charging_observations(daily_plan_id, vehicle_id, station_id, session_id, state, soc, started_at, finished_at, observed_at, source)
      select p_plan, r.vehicle_id, r.station_id, r.session_id, r.state, r.soc, r.started_at, r.finished_at, r.observed_at,
        case when p_actor is null then 'station_reader' else 'excel' end
      from jsonb_to_recordset(p_rows) as r(vehicle_id uuid, station_id uuid, session_id text, state text, soc numeric, started_at timestamptz, finished_at timestamptz, observed_at timestamptz)
      where r.started_at >= ((plan.service_date - 1) + time '12:00') at time zone 'Asia/Ho_Chi_Minh'
        and r.started_at < (plan.service_date + time '12:00') at time zone 'Asia/Ho_Chi_Minh'
        and exists (select 1 from public.dispatch_tasks t where t.daily_plan_id=p_plan and t.vehicle_id=r.vehicle_id and t.to_station_id=r.station_id and t.task_type='di_chuyen' and t.status <> 'qua_han')
        and (p_actor is null or actor_role='admin' or exists (select 1 from public.employee_station_base_assignments a where a.profile_id=p_actor and a.charging_station_id=r.station_id and a.is_active))
      on conflict (daily_plan_id, vehicle_id) do update set station_id=excluded.station_id, session_id=excluded.session_id,
        state=excluded.state, soc=excluded.soc, started_at=excluded.started_at, finished_at=excluded.finished_at,
        observed_at=excluded.observed_at, source=excluded.source
      where (excluded.started_at > vehicle_charging_observations.started_at)
        or (excluded.started_at = vehicle_charging_observations.started_at
          and excluded.session_id = vehicle_charging_observations.session_id
          and (excluded.state = 'finished' or vehicle_charging_observations.state = 'charging')
          and excluded.observed_at > vehicle_charging_observations.observed_at);
  else raise exception 'SIGNAL_KIND_INVALID';
  end if;
  get diagnostics matched = row_count;
  return matched;
end $$;
revoke all on function public.import_sheet_shift_reports(uuid,jsonb),public.import_vehicle_signals(uuid,text,jsonb,uuid) from public,anon,authenticated;
grant execute on function public.import_sheet_shift_reports(uuid,jsonb),public.import_vehicle_signals(uuid,text,jsonb,uuid) to service_role;
notify pgrst,'reload schema';

create temporary table release_20261229_after on commit drop as select 'tasks' kind,count(*)::bigint n,md5(coalesce(string_agg(to_jsonb(t)::text,'|' order by id),'')) fingerprint from public.dispatch_tasks t union all select 'trips',count(*)::bigint,md5(coalesce(string_agg(to_jsonb(t)::text,'|' order by id),'')) from public.dispatch_trips t;
do $$ begin
 if exists(select * from release_20261229_before except select * from release_20261229_after) or exists(select * from release_20261229_after except select * from release_20261229_before) then raise exception 'RELEASE_CHANGED_OPERATIONAL_DATA'; end if;
end $$;
select '20261229' release,'OK' status,kind,n rows_preserved from release_20261229_after;
commit;
