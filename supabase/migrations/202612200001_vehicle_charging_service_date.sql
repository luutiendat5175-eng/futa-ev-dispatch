-- Charging data belongs to the roster date at the start of the overnight shift.
create or replace function public.import_vehicle_charging_shift(p_plan uuid, p_rows jsonb, p_actor uuid default null)
returns integer language plpgsql security definer set search_path = public as $$
declare matched integer; plan public.daily_plans; actor_role public.app_role;
begin
  select * into plan from public.daily_plans where id = p_plan;
  if plan.id is null then raise exception 'SIGNAL_PLAN_NOT_FOUND'; end if;
  if p_actor is not null then
    select role into actor_role from public.profiles where id=p_actor and is_active;
    if actor_role is null or actor_role not in ('admin','dieu_phoi') then raise exception 'HANDOVER_FORBIDDEN'; end if;
  end if;
  insert into public.vehicle_charging_observations(daily_plan_id, vehicle_id, station_id, session_id, state, soc, started_at, finished_at, observed_at, source)
    select p_plan, r.vehicle_id, r.station_id, r.session_id, r.state, r.soc, r.started_at, r.finished_at, r.observed_at,
      case when p_actor is null then 'station_reader' else 'excel' end
    from jsonb_to_recordset(p_rows) as r(vehicle_id uuid, station_id uuid, session_id text, state text, soc numeric, started_at timestamptz, finished_at timestamptz, observed_at timestamptz)
    where r.started_at >= (plan.service_date + time '20:00') at time zone 'Asia/Ho_Chi_Minh'
      and r.started_at < ((plan.service_date + 1) + time '08:00') at time zone 'Asia/Ho_Chi_Minh'
      and r.observed_at < ((plan.service_date + 1) + time '08:00') at time zone 'Asia/Ho_Chi_Minh'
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
  get diagnostics matched = row_count;
  return matched;
end $$;

revoke all on function public.import_vehicle_charging_shift(uuid,jsonb,uuid) from public, anon, authenticated;
grant execute on function public.import_vehicle_charging_shift(uuid,jsonb,uuid) to service_role;
