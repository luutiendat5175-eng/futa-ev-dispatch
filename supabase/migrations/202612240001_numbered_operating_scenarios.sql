begin;

-- A PA number identifies an operating scenario. Config rows remain immutable
-- revisions so existing shifts and completed trips retain their exact references.
create table public.operating_scenarios (
  id uuid primary key default gen_random_uuid(),
  number integer not null unique check(number between 1 and 9999),
  label text not null default '' check(char_length(label)<=100),
  current_config_id uuid references public.overnight_plan_configs(id),
  created_at timestamptz not null default clock_timestamp()
);
alter table public.overnight_plan_configs
  add column scenario_id uuid references public.operating_scenarios(id),
  add column scenario_revision integer check(scenario_revision>0);

-- Older filename-based snapshots are historical versions of PA1. Explicitly
-- numbered PA2/PA3 imports keep their numbers. The active baseline stays PA1.
do $$
declare c record; pa_number integer; family uuid;
begin
  for c in select * from overnight_plan_configs order by version,id loop
    pa_number:=case when c.status='active' then 1
      when c.name ~* '^\s*PA\s*[0-9]{1,4}([^0-9]|$)' then
        ((regexp_match(c.name,'^\s*PA\s*([0-9]{1,4})([^0-9]|$)','i'))[1])::integer
      else 1 end;
    if pa_number<1 then pa_number:=1; end if;
    insert into operating_scenarios(number,label)
      values(pa_number,case when pa_number=1 then 'Mặc định' else '' end)
      on conflict(number) do nothing;
    select id into family from operating_scenarios where number=pa_number;
    update overnight_plan_configs set scenario_id=family,
      scenario_revision=(select count(*)+1 from overnight_plan_configs where scenario_id=family) where id=c.id;
    update operating_scenarios set current_config_id=c.id,
      label=case when pa_number=1 then 'Mặc định' else left(regexp_replace(c.name,'^\s*PA\s*[0-9]+[\s_:–—-]*','','i'),100) end
      where id=family;
  end loop;
  insert into operating_scenarios(number,label) values(1,'Mặc định') on conflict(number) do nothing;
end $$;
alter table public.overnight_plan_configs alter column scenario_id set not null;
alter table public.overnight_plan_configs alter column scenario_revision set not null;
alter table public.overnight_plan_configs add constraint overnight_scenario_revision_unique unique(scenario_id,scenario_revision);
alter table public.operating_scenarios enable row level security;
revoke all on public.operating_scenarios from public,anon,authenticated;
grant select on public.operating_scenarios to service_role;

create view public.operating_scenario_library as
select s.id,s.number,s.label,c.id config_id,c.name,c.scenario_revision revision,c.effective_from,c.source_name,
  (select count(*)::integer from overnight_plan_config_ends e where e.config_id=c.id) row_count,
  (select count(*)::integer from overnight_plan_config_ends e where e.config_id=c.id and (e.outbound_km is null or e.return_km is null)) missing_distance_rows
from operating_scenarios s left join overnight_plan_configs c on c.id=s.current_config_id;
revoke all on public.operating_scenario_library from public,anon,authenticated;
grant select on public.operating_scenario_library to service_role;

create function public.save_numbered_scenario(
  p_actor uuid,p_scenario uuid,p_label text,p_effective_from date,p_source text,p_rows jsonb,p_transfers jsonb,
  p_expected_config uuid,p_expected_number integer
) returns jsonb language plpgsql security definer set search_path=public as $$
declare s operating_scenarios; config uuid; global_version integer; revision integer; next_number integer; display_name text;
begin
  if not exists(select 1 from profiles where id=p_actor and is_active and role in('admin','dieu_do')) then raise exception 'PLAN_FORBIDDEN'; end if;
  if p_effective_from is null or p_label is null or char_length(btrim(p_label))>100
    or jsonb_typeof(p_rows) is distinct from 'array' or jsonb_array_length(p_rows) not between 1 and 5000
    or jsonb_typeof(p_transfers) is distinct from 'array' then raise exception 'PLAN_INVALID'; end if;
  perform pg_advisory_xact_lock(hashtextextended('overnight-scenarios',90));
  if p_scenario is null then
    select coalesce(max(number),0)+1 into next_number from operating_scenarios;
    if p_expected_number is distinct from next_number or p_expected_config is not null then raise exception 'SCENARIO_VERSION_CHANGED'; end if;
    insert into operating_scenarios(number,label) values(next_number,btrim(p_label)) returning * into s;
  else
    select * into s from operating_scenarios where id=p_scenario for update;
    if not found then raise exception 'PLAN_NOT_FOUND'; end if;
    if s.current_config_id is distinct from p_expected_config or s.number is distinct from p_expected_number then raise exception 'SCENARIO_VERSION_CHANGED'; end if;
  end if;
  select coalesce(max(version),0)+1 into global_version from overnight_plan_configs;
  select coalesce(max(scenario_revision),0)+1 into revision from overnight_plan_configs where scenario_id=s.id;
  display_name:='PA'||s.number||case when btrim(p_label)='' then '' else ' – '||btrim(p_label) end;
  insert into overnight_plan_configs(name,version,scenario_id,scenario_revision,effective_from,source_name,imported_by)
    values(display_name,global_version,s.id,revision,p_effective_from,p_source,p_actor) returning id into config;
  insert into overnight_plan_config_ends(config_id,route_code,route_name,route_end_name,route_end_key,
    overnight_depot_id,charging_station_id,planned_vehicle_count,mobilization_minutes,buffer_minutes,note,outbound_km,return_km)
  select config,r.route_code,r.route_name,r.route_end_name,r.route_end_key,r.overnight_depot_id,r.charging_station_id,
    r.planned_vehicle_count,r.mobilization_minutes,r.buffer_minutes,r.note,r.outbound_km,r.return_km
  from jsonb_to_recordset(p_rows) as r(route_code text,route_name text,route_end_name text,route_end_key text,
    overnight_depot_id uuid,charging_station_id uuid,planned_vehicle_count integer,mobilization_minutes integer,
    buffer_minutes integer,note text,outbound_km numeric,return_km numeric);
  if exists(select 1 from overnight_plan_config_ends e join depots d on d.id=e.overnight_depot_id
    join charging_stations st on st.id=e.charging_station_id where e.config_id=config and (not d.is_active or not st.is_active)) then raise exception 'PLAN_INACTIVE_LOCATION'; end if;
  insert into overnight_plan_transfers
    select config,t.from_station_id,t.to_station_id,t.distance_km,t.travel_minutes
    from jsonb_to_recordset(p_transfers) as t(from_station_id uuid,to_station_id uuid,distance_km numeric,travel_minutes integer);
  update operating_scenarios set current_config_id=config,label=btrim(p_label) where id=s.id;
  -- PA1 is the baseline for new shifts. Existing shifts still require an
  -- explicit preview/apply, and an incomplete revision stays draft.
  if s.number=1 and not exists(select 1 from overnight_plan_config_ends where config_id=config and (outbound_km is null or return_km is null)) then
    update overnight_plan_configs set status='archived' where status='active';
    update overnight_plan_configs set status='active',activated_by=p_actor,activated_at=clock_timestamp() where id=config;
  end if;
  insert into audit_logs(actor_profile_id,entity_type,entity_id,action,after_data)
    values(p_actor,'operating_scenario',s.id,'save_scenario_revision',jsonb_build_object('config_id',config,'number',s.number,'revision',revision));
  return jsonb_build_object('id',config,'scenarioId',s.id,'number',s.number,'revision',revision);
end $$;

-- Old importer calls must not create an unnumbered or unreviewed plan during
-- the short interval between applying this migration and deploying the UI.
create or replace function public.save_overnight_scenario(p_actor uuid,p_name text,p_effective_from date,p_source text,p_rows jsonb,p_transfers jsonb)
returns uuid language plpgsql security definer set search_path=public as $$
begin raise exception 'SCENARIO_SELECTION_REQUIRED'; end $$;

create or replace function public.set_default_overnight_scenario(p_actor uuid,p_config uuid)
returns void language plpgsql security definer set search_path=public as $$
begin
  if not exists(select 1 from profiles where id=p_actor and role='admin' and is_active) then raise exception 'PLAN_FORBIDDEN'; end if;
  perform pg_advisory_xact_lock(hashtextextended('overnight-scenarios',90));
  if not exists(select 1 from operating_scenarios where number=1 and current_config_id=p_config) then raise exception 'SCENARIO_BASELINE_ONLY'; end if;
  if exists(select 1 from overnight_plan_config_ends where config_id=p_config and (outbound_km is null or return_km is null)) then raise exception 'PLAN_DISTANCE_REQUIRED'; end if;
  update overnight_plan_configs set status='archived' where status='active' and id<>p_config;
  update overnight_plan_configs set status='active',activated_by=p_actor,activated_at=clock_timestamp() where id=p_config;
end $$;

-- New shifts select the latest effective, complete PA1 revision. A future-dated
-- PA1 revision cannot prevent importing a roster for an earlier working day.
create function public.default_overnight_config(p_service_date date)
returns uuid language sql stable security definer set search_path=public as $$
  select c.id from overnight_plan_configs c join operating_scenarios s on s.id=c.scenario_id
  where s.number=1 and c.status in('active','archived') and c.effective_from<=p_service_date
  order by c.scenario_revision desc limit 1;
$$;

create function public.apply_numbered_scenario(p_actor uuid,p_scenario uuid,p_config uuid,p_service_date date,p_preview boolean,p_token text default null)
returns jsonb language plpgsql security definer set search_path=public as $$
begin
  if not exists(select 1 from profiles where id=p_actor and role='admin' and is_active) then raise exception 'PLAN_FORBIDDEN'; end if;
  perform pg_advisory_xact_lock(hashtextextended('overnight-scenarios',90));
  if not exists(select 1 from operating_scenarios where id=p_scenario and current_config_id=p_config) then raise exception 'SCENARIO_VERSION_CHANGED'; end if;
  return apply_overnight_scenario(p_actor,p_config,p_service_date,p_preview,p_token);
end $$;

revoke all on function public.save_numbered_scenario(uuid,uuid,text,date,text,jsonb,jsonb,uuid,integer),
  public.default_overnight_config(date),public.apply_numbered_scenario(uuid,uuid,uuid,date,boolean,text) from public,anon,authenticated;
grant execute on function public.save_numbered_scenario(uuid,uuid,text,date,text,jsonb,jsonb,uuid,integer),
  public.default_overnight_config(date),public.apply_numbered_scenario(uuid,uuid,uuid,date,boolean,text) to service_role;

create or replace function public.snapshot_active_overnight_config(p_service_date date,p_actor_id uuid default null)
returns public.daily_plans language plpgsql security definer set search_path=public as $$
declare config overnight_plan_configs; plan daily_plans;
begin
  if not exists(select 1 from profiles where id=p_actor_id and is_active and role in('admin','dieu_do')) then raise exception 'PLAN_FORBIDDEN'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_service_date::text,91));
  select * into plan from daily_plans where service_date=p_service_date for update;
  if found then return plan; end if;
  select c.* into config from overnight_plan_configs c join operating_scenarios s on s.id=c.scenario_id
    where s.number=1 and c.status in('active','archived') and c.effective_from<=p_service_date
    order by c.scenario_revision desc limit 1;
  if not found then raise exception 'NO_ACTIVE_OVERNIGHT_CONFIG'; end if;
  insert into daily_plans(service_date,shift_started_at,shift_ends_at,source_name,imported_by,operating_config_id)
  values(p_service_date,(p_service_date+time '20:00') at time zone 'Asia/Ho_Chi_Minh',
    (p_service_date+1+time '08:00') at time zone 'Asia/Ho_Chi_Minh',config.name,p_actor_id,config.id)
  returning * into plan;
  insert into plan_route_ends(daily_plan_id,route_code,route_name,route_end_name,route_end_key,
    overnight_depot_id,charging_station_id,planned_vehicle_count,mobilization_minutes,buffer_minutes,metadata,outbound_km,return_km)
  select plan.id,route_code,route_name,route_end_name,route_end_key,overnight_depot_id,charging_station_id,
    planned_vehicle_count,mobilization_minutes,buffer_minutes,
    jsonb_build_object('overnight_config_id',config.id,'overnight_config_version',config.scenario_revision),outbound_km,return_km
  from overnight_plan_config_ends where config_id=config.id;
  insert into daily_plan_versions(daily_plan_id,version,imported_by,source_name,payload)
    values(plan.id,1,p_actor_id,config.name,jsonb_build_object('overnight_config_id',config.id,'overnight_config_version',config.scenario_revision));
  return plan;
end $$;

create or replace function public.routing_for_end(p_end uuid)
returns jsonb language sql stable security definer set search_path=public as $$
  select jsonb_build_object('config_id',c.id,'plan_name',c.name,'plan_version',c.scenario_revision,
    'outbound_km',e.outbound_km,'return_km',e.return_km,'travel_minutes',e.mobilization_minutes,
    'depot_name',d.name,'station_name',s.name)
  from plan_route_ends e left join overnight_plan_configs c on c.id=(e.metadata->>'overnight_config_id')::uuid
  left join depots d on d.id=e.overnight_depot_id join charging_stations s on s.id=e.charging_station_id
  where e.id=p_end;
$$;

create or replace function public.apply_overnight_scenario(p_actor uuid,p_config uuid,p_service_date date,p_preview boolean,p_token text default null)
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
      jsonb_build_object('config_id',c.id,'plan_name',c.name,'plan_version',c.scenario_revision,'changed_at',changed_at,'outbound_km',candidate.outbound_km,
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
        config_id=c.id,plan_name=c.name,plan_version=c.scenario_revision,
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
    metadata=e.metadata||jsonb_build_object('overnight_config_id',c.id,'overnight_config_version',c.scenario_revision)
  from overnight_plan_config_ends n where e.daily_plan_id=p.id and n.config_id=c.id and e.route_code=n.route_code and e.route_end_key=n.route_end_key;
  insert into plan_route_ends(daily_plan_id,route_code,route_name,route_end_name,route_end_key,overnight_depot_id,charging_station_id,
    planned_vehicle_count,mobilization_minutes,buffer_minutes,outbound_km,return_km,metadata)
  select p.id,n.route_code,n.route_name,n.route_end_name,n.route_end_key,n.overnight_depot_id,n.charging_station_id,
    n.planned_vehicle_count,n.mobilization_minutes,n.buffer_minutes,n.outbound_km,n.return_km,
    jsonb_build_object('overnight_config_id',c.id,'overnight_config_version',c.scenario_revision)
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

notify pgrst,'reload schema';
commit;
