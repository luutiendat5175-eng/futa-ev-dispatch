-- Align newly imported Form reports with the evening-named roster. Existing rows are not rewritten.
begin;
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
commit;
