begin;

alter table public.overnight_plan_configs add column name text;
update public.overnight_plan_configs set name=left(coalesce(nullif(source_name,''),'PA '||version),120) where name is null;
alter table public.overnight_plan_configs alter column name set not null;
alter table public.overnight_plan_configs add constraint overnight_config_name_length check (char_length(name) between 1 and 120);
-- Keep the currently deployed importer working between SQL rollout and deploy.
create function public.complete_overnight_config_name()
returns trigger language plpgsql set search_path=public as $$
begin
  new.name:=coalesce(nullif(btrim(new.name),''),left(coalesce(nullif(btrim(new.source_name),''),'PA '||new.version),120));
  return new;
end $$;
create trigger complete_overnight_config_name before insert on public.overnight_plan_configs
  for each row execute function public.complete_overnight_config_name();
alter table public.overnight_plan_config_ends
  add column outbound_km numeric(10,2) check (outbound_km >= 0),
  add column return_km numeric(10,2) check (return_km >= 0);
alter table public.plan_route_ends
  add column outbound_km numeric(10,2) check (outbound_km >= 0),
  add column return_km numeric(10,2) check (return_km >= 0);
alter table public.daily_plans add column operating_config_id uuid references public.overnight_plan_configs(id);
alter table public.dispatch_tasks add column routing jsonb not null default '{}';

create table public.overnight_plan_transfers (
  config_id uuid not null references public.overnight_plan_configs on delete cascade,
  from_station_id uuid not null references public.charging_stations,
  to_station_id uuid not null references public.charging_stations,
  distance_km numeric(10,2) not null check (distance_km >= 0),
  travel_minutes integer not null check (travel_minutes >= 0),
  primary key(config_id,from_station_id,to_station_id),
  check (from_station_id <> to_station_id)
);

create table public.plan_station_assignments (
  daily_plan_id uuid not null references public.daily_plans on delete cascade,
  profile_id uuid not null references public.profiles on delete cascade,
  charging_station_id uuid not null references public.charging_stations,
  primary key(daily_plan_id,profile_id,charging_station_id)
);

create table public.dispatch_trips (
  id uuid primary key default gen_random_uuid(),
  daily_plan_id uuid not null references public.daily_plans,
  task_id uuid not null references public.dispatch_tasks,
  vehicle_id uuid references public.vehicles,
  driver_id uuid not null references public.profiles,
  work_session_id uuid references public.work_sessions,
  start_event_id uuid not null unique references public.task_events,
  completion_event_id uuid unique references public.task_events,
  kind text not null check (kind in ('outbound','return','transfer')),
  state text not null default 'active' check (state in ('active','completed','cancelled')),
  from_id uuid, from_name text not null,
  to_id uuid, to_name text not null,
  station_id uuid references public.charging_stations,
  depot_name text not null,
  config_id uuid references public.overnight_plan_configs,
  plan_name text, plan_version integer,
  started_at timestamptz, completed_at timestamptz,
  legacy boolean not null default false,
  deadline_at timestamptz,
  distance_km numeric(10,2) check (distance_km >= 0),
  adjustment_km numeric(10,2) not null default 0,
  adjustment_note text,
  adjusted_by uuid references public.profiles,
  reroutes jsonb not null default '[]',
  check (distance_km is null or distance_km + adjustment_km >= 0)
);
create unique index dispatch_trips_one_active_task on public.dispatch_trips(task_id) where state='active';
create index dispatch_trips_plan_driver on public.dispatch_trips(daily_plan_id,driver_id,started_at,id);
create index dispatch_trips_task_history on public.dispatch_trips(task_id,started_at,id);

alter table public.overnight_plan_transfers enable row level security;
alter table public.plan_station_assignments enable row level security;
alter table public.dispatch_trips enable row level security;
revoke all on public.overnight_plan_transfers, public.plan_station_assignments, public.dispatch_trips from public,anon,authenticated;
grant select on public.overnight_plan_transfers, public.plan_station_assignments, public.dispatch_trips to service_role;

-- Choosing the default is for new operating dates. Existing shifts are changed
-- only by the explicit, transactional switch below.
drop trigger if exists sync_pa_ends_after_activation on public.overnight_plan_configs;

create function public.actor_can_access_plan_station(p_actor uuid,p_plan uuid,p_station uuid)
returns boolean language sql stable security definer set search_path=public as $$
  select exists(select 1 from profiles where id=p_actor and is_active) and (
    exists(select 1 from profiles where id=p_actor and role='admin')
    or exists(select 1 from employee_station_base_assignments where profile_id=p_actor and charging_station_id=p_station and is_active)
    or exists(select 1 from plan_station_assignments where profile_id=p_actor and daily_plan_id=p_plan and charging_station_id=p_station));
$$;

create or replace function public.can_access_station(station_id uuid)
returns boolean language sql stable security definer set search_path=public as $$
  select exists(select 1 from profiles where id=auth.uid() and is_active) and (public.current_role()='admin'
    or exists(select 1 from public.employee_station_base_assignments where profile_id=auth.uid() and charging_station_id=station_id and is_active)
    or exists(select 1 from public.plan_station_assignments a join public.daily_plans p on p.id=a.daily_plan_id
      where a.profile_id=auth.uid() and a.charging_station_id=station_id and p.status<>'superseded'
      and p.service_date=(select max(service_date) from public.daily_plans)));
$$;

create function public.save_overnight_scenario(p_actor uuid,p_name text,p_effective_from date,p_source text,p_rows jsonb,p_transfers jsonb)
returns uuid language plpgsql security definer set search_path=public as $$
declare config uuid; next_version integer;
begin
  if not exists(select 1 from profiles where id=p_actor and is_active and role in('admin','dieu_do')) then raise exception 'PLAN_FORBIDDEN'; end if;
  if p_name is null or char_length(btrim(p_name)) not between 1 and 120 or p_effective_from is null
    or jsonb_typeof(p_rows) is distinct from 'array' or jsonb_array_length(p_rows) not between 1 and 5000
    or jsonb_typeof(p_transfers) is distinct from 'array' then raise exception 'PLAN_INVALID'; end if;
  perform pg_advisory_xact_lock(hashtextextended('overnight-scenarios',90));
  select coalesce(max(version),0)+1 into next_version from overnight_plan_configs;
  insert into overnight_plan_configs(name,version,effective_from,source_name,imported_by)
    values(btrim(p_name),next_version,p_effective_from,p_source,p_actor) returning id into config;
  insert into overnight_plan_config_ends(config_id,route_code,route_name,route_end_name,route_end_key,
    overnight_depot_id,charging_station_id,planned_vehicle_count,mobilization_minutes,buffer_minutes,note,outbound_km,return_km)
  select config,r.route_code,r.route_name,r.route_end_name,r.route_end_key,r.overnight_depot_id,r.charging_station_id,
    r.planned_vehicle_count,r.mobilization_minutes,r.buffer_minutes,r.note,r.outbound_km,r.return_km
  from jsonb_to_recordset(p_rows) as r(route_code text,route_name text,route_end_name text,route_end_key text,
    overnight_depot_id uuid,charging_station_id uuid,planned_vehicle_count integer,mobilization_minutes integer,
    buffer_minutes integer,note text,outbound_km numeric,return_km numeric);
  if exists(select 1 from overnight_plan_config_ends e
    join depots d on d.id=e.overnight_depot_id join charging_stations s on s.id=e.charging_station_id
    where e.config_id=config and (not d.is_active or not s.is_active)) then raise exception 'PLAN_INACTIVE_LOCATION'; end if;
  insert into overnight_plan_transfers
    select config,t.from_station_id,t.to_station_id,t.distance_km,t.travel_minutes
    from jsonb_to_recordset(p_transfers) as t(from_station_id uuid,to_station_id uuid,distance_km numeric,travel_minutes integer);
  return config;
end $$;

create function public.set_default_overnight_scenario(p_actor uuid,p_config uuid)
returns void language plpgsql security definer set search_path=public as $$
begin
  if not exists(select 1 from profiles where id=p_actor and role='admin' and is_active) then raise exception 'PLAN_FORBIDDEN'; end if;
  perform pg_advisory_xact_lock(hashtextextended('overnight-scenarios',90));
  perform 1 from overnight_plan_configs where id=p_config;
  if not found then raise exception 'PLAN_NOT_FOUND'; end if;
  if exists(select 1 from overnight_plan_config_ends where config_id=p_config and (outbound_km is null or return_km is null)) then raise exception 'PLAN_DISTANCE_REQUIRED'; end if;
  update overnight_plan_configs set status='archived' where status='active' and id<>p_config;
  update overnight_plan_configs set status='active',activated_by=p_actor,activated_at=clock_timestamp() where id=p_config;
end $$;

create or replace function public.snapshot_active_overnight_config(p_service_date date,p_actor_id uuid default null)
returns public.daily_plans language plpgsql security definer set search_path=public as $$
declare config overnight_plan_configs; plan daily_plans;
begin
  if not exists(select 1 from profiles where id=p_actor_id and is_active and role in('admin','dieu_do')) then raise exception 'PLAN_FORBIDDEN'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_service_date::text,91));
  select * into plan from daily_plans where service_date=p_service_date for update;
  if found then return plan; end if;
  select * into config from overnight_plan_configs where status='active' and effective_from<=p_service_date;
  if not found then raise exception 'NO_ACTIVE_OVERNIGHT_CONFIG'; end if;
  insert into daily_plans(service_date,shift_started_at,shift_ends_at,source_name,imported_by,operating_config_id)
  values(p_service_date,(p_service_date+time '20:00') at time zone 'Asia/Ho_Chi_Minh',
    (p_service_date+1+time '08:00') at time zone 'Asia/Ho_Chi_Minh',config.name,p_actor_id,config.id)
  returning * into plan;
  insert into plan_route_ends(daily_plan_id,route_code,route_name,route_end_name,route_end_key,
    overnight_depot_id,charging_station_id,planned_vehicle_count,mobilization_minutes,buffer_minutes,metadata,outbound_km,return_km)
  select plan.id,route_code,route_name,route_end_name,route_end_key,overnight_depot_id,charging_station_id,
    planned_vehicle_count,mobilization_minutes,buffer_minutes,
    jsonb_build_object('overnight_config_id',config.id,'overnight_config_version',config.version),outbound_km,return_km
  from overnight_plan_config_ends where config_id=config.id;
  insert into daily_plan_versions(daily_plan_id,version,imported_by,source_name,payload)
    values(plan.id,1,p_actor_id,config.name,jsonb_build_object('overnight_config_id',config.id,'overnight_config_version',config.version));
  return plan;
end $$;

create function public.routing_for_end(p_end uuid)
returns jsonb language sql stable security definer set search_path=public as $$
  select jsonb_build_object('config_id',c.id,'plan_name',c.name,'plan_version',c.version,
    'outbound_km',e.outbound_km,'return_km',e.return_km,'travel_minutes',e.mobilization_minutes,
    'depot_name',d.name,'station_name',s.name)
  from plan_route_ends e left join overnight_plan_configs c on c.id=(e.metadata->>'overnight_config_id')::uuid
  left join depots d on d.id=e.overnight_depot_id join charging_stations s on s.id=e.charging_station_id
  where e.id=p_end;
$$;

create function public.initialize_task_routing()
returns trigger language plpgsql security definer set search_path=public as $$
begin
  if new.task_type='di_chuyen' and new.daily_vehicle_schedule_id is not null then
    new.routing:=coalesce((select routing_for_end(plan_route_end_id) from daily_vehicle_schedules where id=new.daily_vehicle_schedule_id),'{}')||new.routing;
  end if;
  return new;
end $$;
create trigger initialize_task_routing before insert on public.dispatch_tasks
  for each row execute function public.initialize_task_routing();

update public.dispatch_tasks t set routing=coalesce(public.routing_for_end(s.plan_route_end_id),'{}')
from public.daily_vehicle_schedules s where t.daily_vehicle_schedule_id=s.id and t.task_type='di_chuyen';
update public.daily_plans p set operating_config_id=x.config_id
from (select distinct on(daily_plan_id) daily_plan_id,(metadata->>'overnight_config_id')::uuid config_id
  from public.plan_route_ends where metadata ? 'overnight_config_id' order by daily_plan_id,id) x where x.daily_plan_id=p.id;

create function public.record_dispatch_trip_event(p_event_id uuid,p_legacy boolean default false)
returns void language plpgsql security definer set search_path=public as $$
declare e task_events; t dispatch_tasks; current_trip dispatch_trips; trip_kind text; is_start boolean;
  origin uuid; destination uuid; origin_name text; destination_name text; km numeric; station_name text; depot_name text;
begin
  select * into e from task_events where id=p_event_id;
  select * into t from dispatch_tasks where id=e.task_id;
  if t.task_type<>'di_chuyen' then return; end if;
  if e.event_type in('rollback','system_expire') then
    update dispatch_trips set state='cancelled' where task_id=t.id and state='active';
    if e.to_status='chua_sac' then
      update dispatch_trips set state='cancelled' where task_id=t.id;
    elsif e.to_status in('giao_tram_sac','doi_sac','nhan_xe_dau_ben') then
      update dispatch_trips set state='cancelled' where task_id=t.id and kind='return';
      if e.to_status='nhan_xe_dau_ben' then
        update dispatch_trips set state='active',completed_at=null,completion_event_id=null
          where id=(select id from dispatch_trips where task_id=t.id and kind in('outbound','transfer') order by started_at desc nulls last,id desc limit 1);
      end if;
    elsif e.to_status='nhan_tram_sac' then
      update dispatch_trips set state='active',completed_at=null,completion_event_id=null
        where id=(select id from dispatch_trips where task_id=t.id and kind='return' order by started_at desc nulls last,id desc limit 1);
    end if;
    return;
  end if;
  if e.event_type<>'transition' then return; end if;
  if e.actor_profile_id is null then
    if not p_legacy then raise exception 'TRIP_DRIVER_REQUIRED'; end if;
    update dispatch_trips set state='cancelled' where task_id=t.id and state='active';
    return;
  end if;
  is_start:=e.to_status in('nhan_xe_dau_ben','nhan_tram_sac');
  if not is_start and not (e.to_status in('giao_tram_sac','giao_dau_ben')
    or (e.to_status='hoan_thanh' and e.from_status='nhan_tram_sac')) then return; end if;
  select * into current_trip from dispatch_trips where task_id=t.id and state='active' for update;
  if not is_start and current_trip.id is not null then
    if current_trip.driver_id=e.actor_profile_id then
      update dispatch_trips set state='completed',completed_at=e.occurred_at,completion_event_id=e.id where id=current_trip.id;
      return;
    elsif not p_legacy then raise exception 'TRIP_DRIVER_MISMATCH';
    else update dispatch_trips set state='cancelled' where id=current_trip.id; end if;
  end if;
  if is_start then
    update dispatch_trips set state='cancelled' where task_id=t.id and state='active';
  end if;
  select name into station_name from charging_stations where id=t.to_station_id;
  select name into depot_name from depots where id=t.from_depot_id;
  trip_kind:=case when e.to_status in('nhan_tram_sac','giao_dau_ben','hoan_thanh') then 'return'
    when t.routing ? 'origin_station_id' then 'transfer' else 'outbound' end;
  if trip_kind='return' then
    origin:=t.to_station_id; origin_name:=station_name; destination:=t.from_depot_id; destination_name:=depot_name;
    km:=(t.routing->>'return_km')::numeric;
  else
    origin:=coalesce((t.routing->>'origin_station_id')::uuid,t.from_depot_id);
    origin_name:=coalesce(t.routing->>'origin_station_name',depot_name);
    destination:=t.to_station_id; destination_name:=station_name;
    km:=case when trip_kind='transfer' then (t.routing->>'transfer_distance_km')::numeric else (t.routing->>'outbound_km')::numeric end;
  end if;
  insert into dispatch_trips(daily_plan_id,task_id,vehicle_id,driver_id,work_session_id,start_event_id,completion_event_id,
    kind,state,from_id,from_name,to_id,to_name,station_id,depot_name,config_id,plan_name,plan_version,started_at,completed_at,deadline_at,distance_km,legacy)
  values(t.daily_plan_id,t.id,t.vehicle_id,e.actor_profile_id,
    (select id from work_sessions where profile_id=e.actor_profile_id and checked_in_at<=e.occurred_at
      and (checked_out_at is null or checked_out_at>=e.occurred_at) order by checked_in_at desc limit 1),
    e.id,case when not is_start then e.id end,trip_kind,case when is_start then 'active' else 'completed' end,
    origin,coalesce(origin_name,'Chưa xác định'),destination,coalesce(destination_name,'Chưa xác định'),t.to_station_id,
    coalesce(depot_name,'Chưa xác định'),case when not p_legacy then (t.routing->>'config_id')::uuid end,
    case when not p_legacy then t.routing->>'plan_name' end,case when not p_legacy then (t.routing->>'plan_version')::integer end,
    case when is_start then e.occurred_at end,case when not is_start then e.occurred_at end,t.priority_lct_at,
    case when not p_legacy then km end,p_legacy)
  on conflict(start_event_id) do nothing;
end $$;

-- Legacy trips retain their counts. Unknown historical distance stays blank.
do $$
declare event_id uuid;
begin
  for event_id in select id from task_events order by occurred_at,id
  loop perform public.record_dispatch_trip_event(event_id,true); end loop;
end $$;

create function public.snapshot_trip_event_route()
returns trigger language plpgsql security definer set search_path=public as $$
begin
  select new.metadata||jsonb_build_object('route_snapshot',jsonb_build_object(
    'station_id',t.to_station_id,'station_name',s.name,'depot_id',t.from_depot_id,'depot_name',d.name,
    'route_code',e.route_code,'routing',t.routing)) into new.metadata
  from dispatch_tasks t left join charging_stations s on s.id=t.to_station_id
    left join depots d on d.id=t.from_depot_id left join daily_vehicle_schedules v on v.id=t.daily_vehicle_schedule_id
    left join plan_route_ends e on e.id=v.plan_route_end_id where t.id=new.task_id;
  return new;
end $$;
create trigger snapshot_trip_event_route before insert on public.task_events for each row execute function public.snapshot_trip_event_route();

create function public.track_dispatch_trip()
returns trigger language plpgsql security definer set search_path=public as $$
begin perform record_dispatch_trip_event(new.id,false); return null; end $$;
create trigger track_dispatch_trip after insert on public.task_events for each row execute function public.track_dispatch_trip();

create or replace function public.transition_dispatch_task(p_task_id uuid,p_next_status public.dispatch_task_status,
  p_latitude numeric default null,p_longitude numeric default null,p_accuracy_m numeric default null,p_note text default null)
returns public.task_events language plpgsql security definer set search_path=public as $$
declare t dispatch_tasks; e task_events; taking_return boolean; taking_transfer boolean; allowed boolean; new_routing jsonb; destination uuid;
begin
  if not exists(select 1 from profiles where id=auth.uid() and is_active) then raise exception 'TASK_ACTION_FORBIDDEN'; end if;
  perform pg_advisory_xact_lock(hashtextextended(auth.uid()::text,0));
  select * into t from dispatch_tasks where id=p_task_id for update;
  if not found then raise exception 'TASK_NOT_FOUND'; end if;
  taking_return:=t.status in('giao_tram_sac','doi_sac') and p_next_status='nhan_tram_sac';
  taking_transfer:=t.status in('giao_tram_sac','doi_sac') and p_next_status='nhan_xe_dau_ben' and t.routing ? 'transfer_station_id';
  if not actor_can_access_plan_station(auth.uid(),t.daily_plan_id,t.to_station_id) and t.assigned_profile_id is distinct from auth.uid() then raise exception 'TASK_STATION_FORBIDDEN'; end if;
  if not taking_return and not taking_transfer and t.assigned_profile_id is distinct from auth.uid() and not is_dispatch_manager() then raise exception 'TASK_ACTION_FORBIDDEN'; end if;
  if taking_return and t.routing ? 'transfer_station_id' then raise exception 'TASK_TRANSFER_REQUIRED'; end if;
  if public.current_role()='lai_xe' and p_next_status in('nhan_xe_dau_ben','nhan_tram_sac') and exists(
    select 1 from dispatch_tasks where id<>t.id and assigned_profile_id=auth.uid()
      and task_type='di_chuyen' and status in('nhan_xe_dau_ben','nhan_tram_sac')) then raise exception 'EMPLOYEE_ACTIVE_TASK'; end if;
  if t.task_type='di_chuyen' then
    allowed:=taking_transfer or (t.status,p_next_status) in(
      ('chua_sac','nhan_xe_dau_ben'),('nhan_xe_dau_ben','giao_tram_sac'),
      ('giao_tram_sac','nhan_tram_sac'),('doi_sac','nhan_tram_sac'),
      ('nhan_tram_sac','hoan_thanh'),('nhan_tram_sac','giao_dau_ben'),('giao_dau_ben','hoan_thanh'));
  else allowed:=(t.status,p_next_status) in(('moi','dang_xu_ly'),('dang_xu_ly','hoan_thanh')); end if;
  if not coalesce(allowed,false) then raise exception 'TASK_INVALID_TRANSITION'; end if;
  if t.status in('chua_sac','giao_tram_sac','doi_sac') then perform assert_vehicle_receiving_unlocked(t.daily_plan_id,t.vehicle_id); end if;
  new_routing:=t.routing; destination:=t.to_station_id;
  if taking_transfer then
    destination:=(t.routing->>'transfer_station_id')::uuid;
    new_routing:=(t.routing-'transfer_station_id'-'transfer_station_name')||jsonb_build_object(
      'origin_station_id',t.to_station_id,'origin_station_name',(select name from charging_stations where id=t.to_station_id),
      'station_name',(select name from charging_stations where id=destination));
  end if;
  update dispatch_tasks set status=p_next_status,routing=new_routing,to_station_id=destination,
    assigned_profile_id=case when p_next_status='giao_tram_sac' then null when taking_return or taking_transfer then auth.uid() else assigned_profile_id end,
    assigned_by=case when p_next_status='giao_tram_sac' then null when taking_return or taking_transfer then auth.uid() else assigned_by end,
    completed_at=case when p_next_status='hoan_thanh' then clock_timestamp() else null end,updated_at=clock_timestamp()
  where id=t.id;
  insert into task_events(task_id,event_type,from_status,to_status,actor_profile_id,occurred_at,latitude,longitude,gps_accuracy_m,note)
    values(t.id,'transition',t.status,p_next_status,auth.uid(),clock_timestamp(),p_latitude,p_longitude,p_accuracy_m,p_note) returning * into e;
  return e;
end $$;

-- Atomic plan switch and its preview use the same validation.
create function public.apply_overnight_scenario(p_actor uuid,p_config uuid,p_service_date date,p_preview boolean,p_token text default null)
returns jsonb language plpgsql security definer set search_path=public as $$
declare c overnight_plan_configs; p daily_plans; fingerprint text; changed_at timestamptz:=clock_timestamp();
  result jsonb; missing text; conflict_end text; t dispatch_tasks; candidate record; r jsonb; new_destination uuid;
  affected integer:=0; created_shift boolean:=false;
begin
  if not exists(select 1 from profiles where id=p_actor and role='admin' and is_active) then raise exception 'PLAN_FORBIDDEN'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_service_date::text,91));
  select * into c from overnight_plan_configs where id=p_config;
  if not found then raise exception 'PLAN_NOT_FOUND'; end if;
  if c.effective_from>p_service_date then raise exception 'PLAN_NOT_EFFECTIVE'; end if;
  if exists(select 1 from overnight_plan_config_ends where config_id=c.id and (outbound_km is null or return_km is null)) then raise exception 'PLAN_DISTANCE_REQUIRED'; end if;
  select * into p from daily_plans where service_date=p_service_date for update;
  if not found then
    if p_preview then return jsonb_build_object('newShift',true,'token',p_config::text,'planName',c.name,'changes','[]'::jsonb); end if;
    if p_token is distinct from p_config::text then raise exception 'PLAN_PREVIEW_CHANGED'; end if;
    insert into daily_plans(service_date,shift_started_at,shift_ends_at,source_name,imported_by)
      values(p_service_date,(p_service_date+time '20:00') at time zone 'Asia/Ho_Chi_Minh',
        (p_service_date+1+time '08:00') at time zone 'Asia/Ho_Chi_Minh',c.name,p_actor) returning * into p;
    created_shift:=true;
  end if;
  if p.status='superseded' then raise exception 'PLAN_SHIFT_CLOSED'; end if;
  perform 1 from dispatch_tasks where daily_plan_id=p.id order by id for update;
  select string_agg(e.route_code||' · '||e.route_end_name,', ') into missing
    from plan_route_ends e left join overnight_plan_config_ends n
      on n.config_id=c.id and n.route_code=e.route_code and n.route_end_key=e.route_end_key
    where e.daily_plan_id=p.id and n.id is null;
  if missing is not null then raise exception 'PLAN_MISSING_ENDS: %',missing; end if;
  select string_agg(e.route_code||' · '||e.route_end_name,', ') into conflict_end
    from plan_route_ends e join overnight_plan_config_ends n on n.config_id=c.id and n.route_code=e.route_code and n.route_end_key=e.route_end_key
    where e.daily_plan_id=p.id and e.overnight_depot_id is distinct from n.overnight_depot_id;
  if conflict_end is not null then raise exception 'PLAN_DEPOT_CHANGED: %',conflict_end; end if;
  if exists(select 1 from overnight_plan_config_ends where config_id=c.id and (outbound_km is null or return_km is null)) then raise exception 'PLAN_DISTANCE_REQUIRED'; end if;
  if exists(select 1 from overnight_plan_config_ends e join charging_stations s on s.id=e.charging_station_id
    where e.config_id=c.id and not s.is_active) then raise exception 'PLAN_INACTIVE_LOCATION'; end if;
  if exists(select 1 from dispatch_tasks live_task join daily_vehicle_schedules s on s.id=live_task.daily_vehicle_schedule_id
    join plan_route_ends e on e.id=s.plan_route_end_id
    join overnight_plan_config_ends n on n.config_id=c.id and n.route_code=e.route_code and n.route_end_key=e.route_end_key
    where live_task.daily_plan_id=p.id and live_task.status in('giao_tram_sac','doi_sac') and live_task.to_station_id<>n.charging_station_id
    and not exists(select 1 from overnight_plan_transfers x where x.config_id=c.id and x.from_station_id=live_task.to_station_id and x.to_station_id=n.charging_station_id))
    then raise exception 'PLAN_TRANSFER_DISTANCE_REQUIRED'; end if;
  if exists(select 1 from dispatch_tasks moving join daily_vehicle_schedules s on s.id=moving.daily_vehicle_schedule_id
    join plan_route_ends e on e.id=s.plan_route_end_id
    join overnight_plan_config_ends n on n.config_id=c.id and n.route_code=e.route_code and n.route_end_key=e.route_end_key
    where moving.daily_plan_id=p.id and moving.status='nhan_xe_dau_ben' and moving.routing ? 'origin_station_id'
      and (moving.routing->>'origin_station_id')::uuid<>n.charging_station_id
      and not exists(select 1 from overnight_plan_transfers x where x.config_id=c.id
        and x.from_station_id=(moving.routing->>'origin_station_id')::uuid and x.to_station_id=n.charging_station_id))
    then raise exception 'PLAN_TRANSFER_DISTANCE_REQUIRED'; end if;
  select md5(c.id::text||p.id::text||p.version::text||coalesce(string_agg(live_task.id::text||live_task.updated_at::text||live_task.status::text,',' order by live_task.id),'')) into fingerprint
    from dispatch_tasks live_task where live_task.daily_plan_id=p.id;
  select coalesce(jsonb_agg(jsonb_build_object('routeCode',e.route_code,'routeEnd',e.route_end_name,
      'fromStation',old_s.name,'toStation',new_s.name,'vehicles',(select count(*) from dispatch_tasks live_task
        join daily_vehicle_schedules s on s.id=live_task.daily_vehicle_schedule_id where s.plan_route_end_id=e.id and live_task.status not in('hoan_thanh','qua_han','giao_dau_ben','nhan_tram_sac')))), '[]') into result
    from plan_route_ends e join overnight_plan_config_ends n on n.config_id=c.id and n.route_code=e.route_code and n.route_end_key=e.route_end_key
    join charging_stations old_s on old_s.id=e.charging_station_id join charging_stations new_s on new_s.id=n.charging_station_id
    where e.daily_plan_id=p.id and (e.charging_station_id<>n.charging_station_id or e.outbound_km is distinct from n.outbound_km or e.return_km is distinct from n.return_km);
  if p_preview then return jsonb_build_object('token',fingerprint,'planName',c.name,'changes',result,'newShift',false); end if;
  if p.operating_config_id=c.id then return jsonb_build_object('applied',true,'affected',0,'planName',c.name); end if;
  if (not created_shift and p_token is distinct from fingerprint)
    or (created_shift and p_token is distinct from c.id::text) then raise exception 'PLAN_PREVIEW_CHANGED'; end if;
  for candidate in
    select task.id,n.charging_station_id,n.outbound_km,n.return_km,n.mobilization_minutes,n.buffer_minutes,
      s.earliest_departure_at,vt.charge_minutes,ns.name new_name,os.name old_name,n.overnight_depot_id
    from dispatch_tasks task join daily_vehicle_schedules s on s.id=task.daily_vehicle_schedule_id
    join plan_route_ends e on e.id=s.plan_route_end_id
    join overnight_plan_config_ends n on n.config_id=c.id and n.route_code=e.route_code and n.route_end_key=e.route_end_key
    join charging_stations ns on ns.id=n.charging_station_id join charging_stations os on os.id=task.to_station_id
    join vehicles v on v.id=task.vehicle_id left join vehicle_types vt on vt.code=v.vehicle_type_code
    where task.daily_plan_id=p.id and task.task_type='di_chuyen' and task.status not in('hoan_thanh','qua_han','giao_dau_ben','nhan_tram_sac')
    order by task.id
  loop
    select * into t from dispatch_tasks where id=candidate.id;
    r:=(t.routing-'transfer_station_id'-'transfer_station_name'-'transfer_distance_km'-'transfer_minutes'-'previous_station_name')||
      jsonb_build_object('config_id',c.id,'plan_name',c.name,'plan_version',c.version,'changed_at',changed_at,'outbound_km',candidate.outbound_km,
        'return_km',candidate.return_km,'travel_minutes',candidate.mobilization_minutes);
    new_destination:=candidate.charging_station_id;
    if t.to_station_id<>new_destination then
      insert into plan_station_assignments(daily_plan_id,profile_id,charging_station_id)
        select p.id,a.profile_id,new_destination from (
          select profile_id from employee_station_base_assignments where charging_station_id=t.to_station_id and is_active
          union select profile_id from plan_station_assignments where daily_plan_id=p.id and charging_station_id=t.to_station_id
        ) a on conflict do nothing;
      r:=r||jsonb_build_object('previous_station_name',candidate.old_name,'changed_at',changed_at);
    end if;
    if t.status in('giao_tram_sac','doi_sac') then
      if t.to_station_id<>new_destination then
        select r||jsonb_build_object('transfer_station_id',new_destination,'transfer_station_name',candidate.new_name,
          'transfer_distance_km',x.distance_km,'transfer_minutes',x.travel_minutes) into r
          from overnight_plan_transfers x where x.config_id=c.id and x.from_station_id=t.to_station_id and x.to_station_id=new_destination;
      end if;
      new_destination:=t.to_station_id;
    else
      r:=r||jsonb_build_object('station_name',candidate.new_name);
      if t.routing ? 'origin_station_id' then
        r:=r||jsonb_build_object('transfer_distance_km',case when (t.routing->>'origin_station_id')::uuid=new_destination then 0
          else (select distance_km from overnight_plan_transfers where config_id=c.id
            and from_station_id=(t.routing->>'origin_station_id')::uuid and to_station_id=new_destination) end);
      end if;
      update dispatch_trips set to_id=new_destination,to_name=candidate.new_name,station_id=new_destination,
        distance_km=case when kind='transfer' then (r->>'transfer_distance_km')::numeric else candidate.outbound_km end,
        deadline_at=candidate.earliest_departure_at-make_interval(mins=>coalesce(candidate.charge_minutes,0)+candidate.mobilization_minutes+candidate.buffer_minutes),
        config_id=c.id,plan_name=c.name,plan_version=c.version,
        reroutes=reroutes||jsonb_build_array(jsonb_build_object('at',changed_at,'from',to_name,'to',candidate.new_name,'by',p_actor))
      where task_id=t.id and state='active' and (to_id<>new_destination or config_id is distinct from c.id);
    end if;
    update dispatch_tasks set to_station_id=new_destination,routing=r,priority_lct_at=candidate.earliest_departure_at
      -make_interval(mins=>coalesce(candidate.charge_minutes,0)+candidate.mobilization_minutes+candidate.buffer_minutes),
      eta_at=case when t.status='nhan_xe_dau_ben' then changed_at+make_interval(mins=>candidate.mobilization_minutes) else eta_at end,
      updated_at=changed_at where id=t.id;
    affected:=affected+1;
  end loop;
  update plan_route_ends e set charging_station_id=n.charging_station_id,planned_vehicle_count=n.planned_vehicle_count,
    mobilization_minutes=n.mobilization_minutes,buffer_minutes=n.buffer_minutes,outbound_km=n.outbound_km,return_km=n.return_km,
    metadata=e.metadata||jsonb_build_object('overnight_config_id',c.id,'overnight_config_version',c.version)
  from overnight_plan_config_ends n where e.daily_plan_id=p.id and n.config_id=c.id and e.route_code=n.route_code and e.route_end_key=n.route_end_key;
  insert into plan_route_ends(daily_plan_id,route_code,route_name,route_end_name,route_end_key,overnight_depot_id,charging_station_id,
    planned_vehicle_count,mobilization_minutes,buffer_minutes,outbound_km,return_km,metadata)
  select p.id,n.route_code,n.route_name,n.route_end_name,n.route_end_key,n.overnight_depot_id,n.charging_station_id,
    n.planned_vehicle_count,n.mobilization_minutes,n.buffer_minutes,n.outbound_km,n.return_km,
    jsonb_build_object('overnight_config_id',c.id,'overnight_config_version',c.version)
  from overnight_plan_config_ends n where n.config_id=c.id and not exists(select 1 from plan_route_ends e
    where e.daily_plan_id=p.id and e.route_code=n.route_code and e.route_end_key=n.route_end_key);
  update daily_vehicle_schedules s set lct_at=s.earliest_departure_at-make_interval(mins=>coalesce(vt.charge_minutes,0)+e.mobilization_minutes+e.buffer_minutes)
    from plan_route_ends e,vehicles v left join vehicle_types vt on vt.code=v.vehicle_type_code
    where s.plan_route_end_id=e.id and s.vehicle_id=v.id and s.daily_plan_id=p.id;
  update daily_plans set operating_config_id=c.id,source_name=c.name,
    version=case when created_shift then version else version+1 end,updated_at=changed_at where id=p.id returning * into p;
  insert into daily_plan_versions(daily_plan_id,version,imported_by,source_name,payload)
    values(p.id,p.version,p_actor,c.name,jsonb_build_object('config_id',c.id,'changes',result,'affected',affected));
  insert into audit_logs(actor_profile_id,entity_type,entity_id,action,after_data)
    values(p_actor,'daily_plan',p.id,'switch_operating_plan',jsonb_build_object('config_id',c.id,'affected',affected));
  insert into vehicle_shift_feed_updates(daily_plan_id) values(p.id)
    on conflict(daily_plan_id) do update set changed_at=clock_timestamp();
  return jsonb_build_object('applied',true,'affected',affected,'planName',c.name);
end $$;

create function public.adjust_trip_distance(p_actor uuid,p_trip uuid,p_adjustment numeric,p_note text)
returns void language plpgsql security definer set search_path=public as $$
declare trip dispatch_trips;
begin
  if not exists(select 1 from profiles where id=p_actor and role='admin' and is_active) then raise exception 'PLAN_FORBIDDEN'; end if;
  select * into trip from dispatch_trips where id=p_trip for update;
  if not found or trip.state<>'completed' or trip.distance_km is null then raise exception 'TRIP_NOT_ADJUSTABLE'; end if;
  if p_adjustment is null or trip.distance_km+p_adjustment<0 or char_length(btrim(coalesce(p_note,''))) not between 1 and 500 then raise exception 'TRIP_ADJUSTMENT_INVALID'; end if;
  update dispatch_trips set adjustment_km=p_adjustment,adjustment_note=btrim(p_note),adjusted_by=p_actor where id=p_trip;
  insert into audit_logs(actor_profile_id,entity_type,entity_id,action,before_data,after_data)
    values(p_actor,'dispatch_trip',p_trip,'adjust_trip_distance',jsonb_build_object('adjustment_km',trip.adjustment_km),
      jsonb_build_object('adjustment_km',p_adjustment,'note',p_note));
end $$;


create or replace function public.claim_dispatch_task(p_task_id uuid)
returns public.dispatch_tasks language plpgsql security definer set search_path = public as $$
declare task public.dispatch_tasks; claimed public.dispatch_tasks; active_task uuid;
begin
  if public.current_role() not in ('lai_xe','admin') then raise exception 'TASK_CLAIM_FORBIDDEN'; end if;
  perform pg_advisory_xact_lock(hashtextextended(auth.uid()::text,0));
  select * into task from public.dispatch_tasks where id=p_task_id for update;
  if task.id is null then raise exception 'TASK_NOT_FOUND'; end if;
  if task.status not in ('chua_sac','moi') then raise exception 'TASK_NOT_AVAILABLE'; end if;
  if task.assigned_profile_id is not null and task.assigned_profile_id<>auth.uid() then raise exception 'TASK_ALREADY_CLAIMED'; end if;
  if public.current_role()<>'admin' and not public.actor_can_access_plan_station(auth.uid(),task.daily_plan_id,task.to_station_id) then raise exception 'TASK_STATION_NOT_ASSIGNED'; end if;
  select id into active_task from public.dispatch_tasks
    where assigned_profile_id=auth.uid() and task_type='di_chuyen' and id<>task.id
      and status in ('nhan_xe_dau_ben','nhan_tram_sac') limit 1 for update;
  if active_task is not null then raise exception 'EMPLOYEE_ACTIVE_TASK'; end if;
  update public.dispatch_tasks set assigned_profile_id=auth.uid(),assigned_by=auth.uid(),updated_at=now() where id=task.id returning * into claimed;
  perform public.record_priority_violation_for_claim(claimed.id,auth.uid());
  return claimed;
end $$;


-- Corrections use permanent or temporary station access for the exact shift.
-- Evidence and the full event history remain intact.
create or replace function public.rollback_dispatch_task(
  p_task_id uuid,
  p_target_status public.dispatch_task_status,
  p_note text default null
) returns public.task_events
language plpgsql security definer set search_path = public
as $$
declare
  task public.dispatch_tasks;
  created_event public.task_events;
  target_is_valid boolean;
begin
  if public.current_role() not in ('admin', 'dieu_phoi') then
    raise exception 'TASK_ROLLBACK_FORBIDDEN';
  end if;
  select * into task from public.dispatch_tasks where id = p_task_id for update;
  if task.id is null then raise exception 'TASK_NOT_FOUND'; end if;
  if public.current_role() = 'dieu_phoi' and not public.actor_can_access_plan_station(auth.uid(),task.daily_plan_id,task.to_station_id) then
    raise exception 'TASK_ROLLBACK_STATION_FORBIDDEN';
  end if;
  target_is_valid := case when task.task_type = 'di_chuyen'
    then p_target_status in ('chua_sac','nhan_xe_dau_ben','giao_tram_sac','doi_sac','nhan_tram_sac','giao_dau_ben','hoan_thanh')
    else p_target_status in ('moi','dang_xu_ly','hoan_thanh') end;
  if not target_is_valid then raise exception 'TASK_INVALID_TARGET_STATUS'; end if;

  update public.dispatch_tasks set status = p_target_status,
    completed_at = case when p_target_status = 'hoan_thanh' then now() else null end,
    updated_at = now() where id = task.id;
  insert into public.task_events (task_id, event_type, from_status, to_status, actor_profile_id, note, metadata)
  values (task.id, 'rollback', task.status, p_target_status, auth.uid(), p_note,
    jsonb_build_object('reason', 'manager_manual_rollback', 'actor_role', public.current_role()))
  returning * into created_event;
  insert into public.audit_logs (actor_profile_id, entity_type, entity_id, action, before_data, after_data)
  values (auth.uid(), 'dispatch_task', task.id, 'rollback',
    jsonb_build_object('status', task.status), jsonb_build_object('status', p_target_status, 'task_event_id', created_event.id));
  return created_event;
end $$;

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

create or replace function public.set_vehicle_receiving_control(
  p_actor_id uuid, p_task_id uuid, p_locked boolean, p_note text, p_updated_at timestamptz
)
returns public.vehicle_receiving_controls
language plpgsql security definer set search_path = public
as $$
declare
  actor_role text;
  task public.dispatch_tasks;
  control public.vehicle_receiving_controls;
begin
  select role::text into actor_role from public.profiles
  where id = p_actor_id and is_active;
  if actor_role is null or actor_role not in ('admin', 'dieu_phoi') then
    raise exception 'TASK_ACTION_FORBIDDEN';
  end if;
  select * into task from public.dispatch_tasks where id = p_task_id for update;
  if not found or task.daily_plan_id is null or task.vehicle_id is null
    or task.task_type <> 'di_chuyen' or task.status = 'qua_han' then
    raise exception 'TASK_NOT_FOUND';
  end if;
  if actor_role = 'dieu_phoi' and not public.actor_can_access_plan_station(p_actor_id,task.daily_plan_id,task.to_station_id) then
    raise exception 'TASK_ACTION_FORBIDDEN';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(task.daily_plan_id::text || ':' || task.vehicle_id::text, 72));
  select * into control from public.vehicle_receiving_controls
  where daily_plan_id = task.daily_plan_id and vehicle_id = task.vehicle_id;
  if control.updated_at is distinct from p_updated_at then
    raise exception 'RECEIVING_CONTROL_CHANGED';
  end if;
  insert into public.vehicle_receiving_controls (daily_plan_id, vehicle_id, locked, note, updated_by)
  values (task.daily_plan_id, task.vehicle_id, p_locked, btrim(coalesce(p_note, '')), p_actor_id)
  on conflict (daily_plan_id, vehicle_id) do update
  set locked = excluded.locked, note = excluded.note, updated_by = excluded.updated_by, updated_at = clock_timestamp()
  returning * into control;
  return control;
end
$$;

-- Re-importing a route must never erase evidence. Rows with task events stay;
-- only untouched rows of that route are replaced by the new roster.
create or replace function public.replace_route_roster(
  p_daily_plan_id uuid, p_route_code text, p_schedules jsonb
) returns integer language plpgsql security definer set search_path = public as $$
declare generated_count integer;
begin
  if public.current_role() not in ('admin','dieu_do') then raise exception 'IMPORT_FORBIDDEN'; end if;
  perform 1 from public.daily_plans where id=p_daily_plan_id for update;
  perform pg_advisory_xact_lock(hashtext(p_daily_plan_id::text || ':' || p_route_code));
  if not exists (select 1 from public.daily_plans where id = p_daily_plan_id and status = 'draft') then raise exception 'DAILY_PLAN_LOCKED'; end if;
  if jsonb_typeof(p_schedules) <> 'array' or jsonb_array_length(p_schedules) = 0 then raise exception 'EMPTY_ROUTE_ROSTER'; end if;

  if exists (
    select 1 from public.dispatch_tasks task
    join public.daily_vehicle_schedules schedule on schedule.id = task.daily_vehicle_schedule_id
    join public.plan_route_ends route_end on route_end.id = schedule.plan_route_end_id
    join jsonb_array_elements(p_schedules) item on (item ->> 'vehicle_id')::uuid = schedule.vehicle_id
    where task.daily_plan_id = p_daily_plan_id and route_end.route_code <> p_route_code
      and task.status not in ('hoan_thanh', 'qua_han')
  ) then raise exception 'VEHICLE_USED_BY_ANOTHER_ROUTE'; end if;

  -- Only never-operated, unclaimed tasks may be deleted and rebuilt.
  delete from public.dispatch_tasks task
  using public.daily_vehicle_schedules schedule, public.plan_route_ends route_end
  where task.daily_vehicle_schedule_id = schedule.id and schedule.plan_route_end_id = route_end.id
    and task.daily_plan_id = p_daily_plan_id and route_end.route_code = p_route_code
    and task.assigned_profile_id is null
    and not exists (select 1 from public.task_events event where event.task_id = task.id);

  -- Keep schedules referenced by an historical task; they are its audit trail.
  delete from public.daily_vehicle_schedules schedule
  using public.plan_route_ends route_end
  where schedule.plan_route_end_id = route_end.id and schedule.daily_plan_id = p_daily_plan_id
    and route_end.route_code = p_route_code
    and not exists (select 1 from public.dispatch_tasks task where task.daily_vehicle_schedule_id = schedule.id);

  -- A bus with historical data in this operating day is not recreated.
  insert into public.daily_vehicle_schedules(daily_plan_id, vehicle_id, plan_route_end_id, earliest_departure_at, lct_at, roster_sequence, source_trip_count)
  select p_daily_plan_id, (item ->> 'vehicle_id')::uuid, (item ->> 'plan_route_end_id')::uuid,
    (item ->> 'earliest_departure_at')::timestamptz,
    (item ->> 'earliest_departure_at')::timestamptz-make_interval(mins=>coalesce(kind.charge_minutes,0)+route.mobilization_minutes+route.buffer_minutes),
    nullif(item ->> 'roster_sequence', '')::integer, coalesce(nullif(item ->> 'source_trip_count', '')::integer, 1)
  from jsonb_array_elements(p_schedules) item
  join public.plan_route_ends route on route.id=(item->>'plan_route_end_id')::uuid and route.daily_plan_id=p_daily_plan_id and route.route_code=p_route_code
  join public.vehicles bus on bus.id=(item->>'vehicle_id')::uuid
  left join public.vehicle_types kind on kind.code=bus.vehicle_type_code
  where not exists (
    select 1 from public.daily_vehicle_schedules schedule
    where schedule.daily_plan_id = p_daily_plan_id and schedule.vehicle_id = (item ->> 'vehicle_id')::uuid
  );

  insert into public.dispatch_tasks(daily_plan_id, daily_vehicle_schedule_id, task_type, status, priority_lct_at, vehicle_id, from_depot_id, to_station_id, eta_at, created_at, updated_at)
  select schedule.daily_plan_id, schedule.id, 'di_chuyen', 'chua_sac', schedule.lct_at,
    schedule.vehicle_id, route_end.overnight_depot_id, route_end.charging_station_id, schedule.lct_at, now(), now()
  from public.daily_vehicle_schedules schedule join public.plan_route_ends route_end on route_end.id = schedule.plan_route_end_id
  where schedule.daily_plan_id = p_daily_plan_id and route_end.route_code = p_route_code
    and not exists (select 1 from public.dispatch_tasks task where task.daily_vehicle_schedule_id = schedule.id);
  get diagnostics generated_count = row_count;
  return generated_count;
end $$;

create or replace function public.replace_route_rosters_batch(
  p_daily_plan_id uuid,
  p_routes jsonb
) returns jsonb
language plpgsql security definer set search_path=public as $$
declare item jsonb; generated integer; results jsonb:='[]'::jsonb;
begin
  if public.current_role() not in ('admin','dieu_do') then raise exception 'IMPORT_FORBIDDEN'; end if;
  if jsonb_typeof(p_routes)<>'array' or jsonb_array_length(p_routes)=0 then raise exception 'EMPTY_BATCH'; end if;
  perform 1 from public.daily_plans where id=p_daily_plan_id for update;
  for item in select value from jsonb_array_elements(p_routes)
  loop
    generated:=public.replace_route_roster(p_daily_plan_id,item->>'routeCode',item->'schedules');
    results:=results||jsonb_build_array(jsonb_build_object('routeCode',item->>'routeCode','tasksGenerated',generated));
  end loop;
  return results;
end $$;
grant execute on function public.replace_route_rosters_batch(uuid,jsonb) to authenticated;

revoke all on function public.complete_overnight_config_name(),public.snapshot_trip_event_route(),public.assert_early_photo_access(uuid,uuid,public.dispatch_task_status) from public,anon,authenticated;
grant execute on function public.assert_early_photo_access(uuid,uuid,public.dispatch_task_status) to service_role;
revoke all on function public.actor_can_access_plan_station(uuid,uuid,uuid),public.save_overnight_scenario(uuid,text,date,text,jsonb,jsonb),
  public.set_default_overnight_scenario(uuid,uuid),public.routing_for_end(uuid),public.initialize_task_routing(),
  public.record_dispatch_trip_event(uuid,boolean),public.track_dispatch_trip(),
  public.apply_overnight_scenario(uuid,uuid,date,boolean,text),public.adjust_trip_distance(uuid,uuid,numeric,text)
  from public,anon,authenticated;
revoke all on function public.snapshot_active_overnight_config(date,uuid) from public,anon,authenticated;
grant execute on function public.snapshot_active_overnight_config(date,uuid) to service_role;
grant execute on function public.actor_can_access_plan_station(uuid,uuid,uuid),public.save_overnight_scenario(uuid,text,date,text,jsonb,jsonb),
  public.set_default_overnight_scenario(uuid,uuid),public.apply_overnight_scenario(uuid,uuid,date,boolean,text),
  public.adjust_trip_distance(uuid,uuid,numeric,text) to service_role;

notify pgrst,'reload schema';
commit;
