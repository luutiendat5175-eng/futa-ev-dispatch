begin;

alter table public.daily_plans add column if not exists require_depot_handover boolean not null default false;

create table if not exists public.vehicle_shift_reports (
  daily_plan_id uuid not null references public.daily_plans(id),
  vehicle_id uuid not null references public.vehicles(id),
  reported_at timestamptz not null,
  imported_by uuid not null references public.profiles(id),
  primary key (daily_plan_id, vehicle_id)
);

create table if not exists public.vehicle_depot_checks (
  id uuid primary key default gen_random_uuid(),
  daily_plan_id uuid not null references public.daily_plans(id),
  vehicle_id uuid not null references public.vehicles(id),
  depot_id uuid not null references public.depots(id),
  reported_at timestamptz not null,
  decision text not null check (decision in ('confirmed', 'wrong_depot', 'revoked')),
  checked_by uuid not null references public.profiles(id),
  checked_at timestamptz not null default clock_timestamp()
);
create index if not exists vehicle_depot_checks_latest_idx
  on public.vehicle_depot_checks(daily_plan_id, vehicle_id, checked_at desc, id desc);

create table if not exists public.vehicle_charging_observations (
  daily_plan_id uuid not null references public.daily_plans(id),
  vehicle_id uuid not null references public.vehicles(id),
  station_id uuid not null references public.charging_stations(id),
  session_id text not null,
  state text not null check (state in ('charging', 'finished')),
  soc numeric check (soc between 0 and 100),
  started_at timestamptz not null,
  finished_at timestamptz,
  observed_at timestamptz not null,
  source text not null check (source in ('excel', 'station_reader')),
  primary key (daily_plan_id, vehicle_id),
  check ((state = 'finished') = (finished_at is not null)),
  check (observed_at >= coalesce(finished_at, started_at) and (finished_at is null or finished_at >= started_at))
);

alter table public.vehicle_shift_reports enable row level security;
alter table public.vehicle_depot_checks enable row level security;
alter table public.vehicle_charging_observations enable row level security;
revoke all on public.vehicle_shift_reports, public.vehicle_depot_checks, public.vehicle_charging_observations from public, anon, authenticated;
grant select, insert, update on public.vehicle_shift_reports, public.vehicle_charging_observations to service_role;
grant select, insert on public.vehicle_depot_checks to service_role;

create or replace function public.vehicle_handover_status(p_plan uuid, p_vehicle uuid, p_depot uuid)
returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce((
    select jsonb_build_object('reportedAt', report.reported_at, 'checkedAt', checked.checked_at,
      'decision', case when checked.depot_id = p_depot and checked.reported_at = report.reported_at then checked.decision end)
    from public.vehicle_shift_reports report
    left join lateral (
      select depot_id, reported_at, decision, checked_at from public.vehicle_depot_checks
      where daily_plan_id = p_plan and vehicle_id = p_vehicle order by checked_at desc, id desc limit 1
    ) checked on true
    where report.daily_plan_id = p_plan and report.vehicle_id = p_vehicle
  ), '{}'::jsonb);
$$;

create or replace function public.check_vehicle_handover(p_actor uuid, p_task uuid, p_decision text, p_reported_at timestamptz)
returns void language plpgsql security definer set search_path = public as $$
declare task public.dispatch_tasks; actor_role public.app_role; report public.vehicle_shift_reports;
begin
  select role into actor_role from public.profiles where id = p_actor and is_active;
  if actor_role is null or actor_role not in ('admin', 'dieu_phoi') then raise exception 'HANDOVER_FORBIDDEN'; end if;
  select * into task from public.dispatch_tasks where id = p_task for update;
  if task.id is null or task.task_type <> 'di_chuyen' or task.status <> 'chua_sac' or task.from_depot_id is null then
    raise exception 'HANDOVER_TASK_CHANGED';
  end if;
  if actor_role = 'dieu_phoi' and not exists (
    select 1 from public.employee_station_base_assignments
    where profile_id = p_actor and charging_station_id = task.to_station_id and is_active
  ) then raise exception 'HANDOVER_FORBIDDEN'; end if;
  select * into report from public.vehicle_shift_reports
    where daily_plan_id = task.daily_plan_id and vehicle_id = task.vehicle_id for share;
  if report.reported_at is null or report.reported_at is distinct from p_reported_at then raise exception 'HANDOVER_REPORT_CHANGED'; end if;
  if (public.vehicle_handover_status(task.daily_plan_id, task.vehicle_id, task.from_depot_id)->>'decision') = p_decision then return; end if;
  insert into public.vehicle_depot_checks(daily_plan_id, vehicle_id, depot_id, reported_at, decision, checked_by)
    values (task.daily_plan_id, task.vehicle_id, task.from_depot_id, report.reported_at, p_decision, p_actor);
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
      where r.reported_at >= ((plan.service_date - 1) + time '12:00') at time zone 'Asia/Ho_Chi_Minh'
        and r.reported_at < (plan.service_date + time '12:00') at time zone 'Asia/Ho_Chi_Minh'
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

create or replace function public.assert_vehicle_handover_ready(p_task public.dispatch_tasks)
returns void language plpgsql security definer set search_path = public as $$
declare required boolean;
begin
  if p_task.task_type = 'di_chuyen' and p_task.status = 'chua_sac' then
    select require_depot_handover into required from public.daily_plans where id = p_task.daily_plan_id for share;
    if not coalesce(required, false) then return; end if;
    -- Keep this report stable while the receiving transaction commits.
    perform 1 from public.vehicle_shift_reports where daily_plan_id=p_task.daily_plan_id and vehicle_id=p_task.vehicle_id for share;
    if (public.vehicle_handover_status(p_task.daily_plan_id, p_task.vehicle_id, p_task.from_depot_id)->>'decision') is distinct from 'confirmed' then
      raise exception 'VEHICLE_HANDOVER_REQUIRED';
    end if;
  end if;
end $$;

create or replace function public.enforce_vehicle_handover_transition()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if old.status='chua_sac' and (new.status='nhan_xe_dau_ben'
      or (new.status='chua_sac' and old.assigned_profile_id is distinct from new.assigned_profile_id and new.assigned_profile_id is not null)) then
    perform public.assert_vehicle_handover_ready(old);
  end if;
  return new;
end $$;
drop trigger if exists enforce_vehicle_handover_transition on public.dispatch_tasks;
create trigger enforce_vehicle_handover_transition before update of status, assigned_profile_id on public.dispatch_tasks
  for each row execute function public.enforce_vehicle_handover_transition();

-- Keep the photo preparation permission checks in their existing entry point.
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
  perform public.assert_vehicle_handover_ready(task);
  return task;
end $$;

revoke all on function public.vehicle_handover_status(uuid,uuid,uuid), public.check_vehicle_handover(uuid,uuid,text,timestamptz),
  public.import_vehicle_signals(uuid,text,jsonb,uuid), public.assert_vehicle_handover_ready(public.dispatch_tasks),
  public.enforce_vehicle_handover_transition(), public.assert_early_photo_access(uuid,uuid,public.dispatch_task_status) from public, anon, authenticated;
grant execute on function public.vehicle_handover_status(uuid,uuid,uuid), public.check_vehicle_handover(uuid,uuid,text,timestamptz),
  public.import_vehicle_signals(uuid,text,jsonb,uuid), public.assert_early_photo_access(uuid,uuid,public.dispatch_task_status) to service_role;

notify pgrst, 'reload schema';
commit;
