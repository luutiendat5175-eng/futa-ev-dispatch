begin;

-- Settings and operator choices are scoped to one working day. They never
-- alter completed work or imply that a vehicle has physically moved.
create table public.plan_charge_policies (
  daily_plan_id uuid primary key references public.daily_plans on delete cascade,
  target_soc numeric(5,2) not null default 100 check(target_soc between 1 and 100),
  max_age_minutes integer not null default 20 check(max_age_minutes between 5 and 120),
  updated_by uuid references public.profiles,
  updated_at timestamptz not null default clock_timestamp()
);
create table public.plan_vehicle_dispositions (
  task_id uuid primary key references public.dispatch_tasks on delete cascade,
  decision text not null check(decision in('return','transfer')),
  updated_by uuid not null references public.profiles,
  updated_at timestamptz not null default clock_timestamp()
);
create table public.road_distance_estimates (
  from_kind text not null check(from_kind in('depot','station')), from_id uuid not null,
  to_kind text not null check(to_kind in('depot','station')), to_id uuid not null,
  profile text not null default 'bus' check(profile='bus'),
  from_lat numeric not null, from_lng numeric not null, to_lat numeric not null, to_lng numeric not null,
  distance_km numeric(10,2) not null check(distance_km between 0 and 10000),
  travel_minutes integer not null check(travel_minutes between 0 and 10080),
  source text not null check(source='openrouteservice'),
  calculated_at timestamptz not null default clock_timestamp(),
  primary key(from_kind,from_id,to_kind,to_id,profile)
);
create table public.road_distance_requests (
  pair_key text primary key, lease_until timestamptz not null
);
create table public.road_distance_budget (
  singleton boolean primary key default true check(singleton),
  day date not null default current_date, used integer not null default 0,
  last_requested_at timestamptz not null default '-infinity'
);
insert into public.road_distance_budget(singleton) values(true);
alter table public.dispatch_trips add column distance_source text,
  add column distance_metadata jsonb;

alter table public.plan_charge_policies enable row level security;
alter table public.plan_vehicle_dispositions enable row level security;
alter table public.road_distance_estimates enable row level security;
alter table public.road_distance_requests enable row level security;
alter table public.road_distance_budget enable row level security;
revoke all on public.plan_charge_policies,public.plan_vehicle_dispositions,public.road_distance_estimates,
  public.road_distance_requests,public.road_distance_budget from public,anon,authenticated;
grant select on public.plan_charge_policies,public.plan_vehicle_dispositions,public.road_distance_estimates to service_role;

create function public.route_point(p_kind text,p_id uuid)
returns table(lat numeric,lng numeric) language sql stable security definer set search_path=public as $$
  select x,y from depots where p_kind='depot' and id=p_id
  union all select x,y from charging_stations where p_kind='station' and id=p_id;
$$;
create function public.cached_road_distance(p_from_kind text,p_from uuid,p_to_kind text,p_to uuid)
returns setof public.road_distance_estimates language sql stable security definer set search_path=public as $$
  select r.* from road_distance_estimates r
    join route_point(p_from_kind,p_from) a on a.lat=r.from_lat and a.lng=r.from_lng
    join route_point(p_to_kind,p_to) b on b.lat=r.to_lat and b.lng=r.to_lng
  where r.from_kind=p_from_kind and r.from_id=p_from and r.to_kind=p_to_kind and r.to_id=p_to and r.profile='bus';
$$;
create function public.resolved_overnight_ends(p_config uuid)
returns setof public.overnight_plan_config_ends language plpgsql stable security definer set search_path=public as $$
declare e overnight_plan_config_ends;
begin
  for e in select * from overnight_plan_config_ends where config_id=p_config loop
    if e.outbound_km is null then select distance_km into e.outbound_km from cached_road_distance('depot',e.overnight_depot_id,'station',e.charging_station_id); end if;
    if e.return_km is null then select distance_km into e.return_km from cached_road_distance('station',e.charging_station_id,'depot',e.overnight_depot_id); end if;
    return next e;
  end loop;
end $$;
create function public.resolved_station_transfer(p_config uuid,p_from uuid,p_to uuid)
returns table(distance_km numeric,travel_minutes integer,source text,calculated_at timestamptz)
language sql stable security definer set search_path=public as $$
  select 0::numeric,0,'same_station',null::timestamptz where p_from=p_to
  union all select t.distance_km,t.travel_minutes,'import',null::timestamptz from overnight_plan_transfers t
    where t.config_id=p_config and t.from_station_id=p_from and t.to_station_id=p_to
  union all select r.distance_km,r.travel_minutes,r.source,r.calculated_at
    from cached_road_distance('station',p_from,'station',p_to) r
    where p_from<>p_to and not exists(select 1 from overnight_plan_transfers t
      where t.config_id=p_config and t.from_station_id=p_from and t.to_station_id=p_to);
$$;

create function public.scenario_distance_provenance(p_config uuid,p_route text,p_end text)
returns jsonb language sql stable security definer set search_path=public as $$
  select jsonb_build_object(
    'outbound_source',case when e.outbound_km is null then 'openrouteservice' else 'import' end,
    'return_source',case when e.return_km is null then 'openrouteservice' else 'import' end,
    'outbound_evidence',case when e.outbound_km is null then (select to_jsonb(r) from cached_road_distance('depot',e.overnight_depot_id,'station',e.charging_station_id) r)
      else jsonb_build_object('config_id',e.config_id,'end_id',e.id,'distance_km',e.outbound_km) end,
    'return_evidence',case when e.return_km is null then (select to_jsonb(r) from cached_road_distance('station',e.charging_station_id,'depot',e.overnight_depot_id) r)
      else jsonb_build_object('config_id',e.config_id,'end_id',e.id,'distance_km',e.return_km) end)
  from overnight_plan_config_ends e where config_id=p_config and route_code=p_route and route_end_key=p_end;
$$;

-- A global provider budget and a pair lease prevent duplicate calls and quota
-- bursts across serverless instances. Receiving/delivering never calls routing.
create function public.claim_road_distance(p_actor uuid,p_key text)
returns jsonb language plpgsql security definer set search_path=public as $$
declare b road_distance_budget; until_at timestamptz;
begin
  if not exists(select 1 from profiles where id=p_actor and is_active and role='admin') then raise exception 'PLAN_FORBIDDEN'; end if;
  if char_length(p_key)>250 then raise exception 'PLAN_INVALID'; end if;
  select * into b from road_distance_budget where singleton for update;
  if b.day<>current_date then b.used:=0; b.day:=current_date; end if;
  if b.used>=1500 then return jsonb_build_object('claimed',false,'reason','quota','retryMs',0); end if;
  select lease_until into until_at from road_distance_requests where pair_key=p_key;
  if until_at>clock_timestamp() then return jsonb_build_object('claimed',false,'reason','busy','retryMs',3000); end if;
  if b.last_requested_at>clock_timestamp()-interval '2 seconds' then
    return jsonb_build_object('claimed',false,'reason','rate','retryMs',2000);
  end if;
  insert into road_distance_requests values(p_key,clock_timestamp()+interval '30 seconds')
    on conflict(pair_key) do update set lease_until=excluded.lease_until;
  update road_distance_budget set day=b.day,used=b.used+1,last_requested_at=clock_timestamp() where singleton;
  return jsonb_build_object('claimed',true);
end $$;
create function public.save_road_distance(p_actor uuid,p_pair jsonb,p_km numeric,p_minutes integer)
returns void language plpgsql security definer set search_path=public as $$
declare a record; b record;
begin
  if not exists(select 1 from profiles where id=p_actor and is_active and role='admin') then raise exception 'PLAN_FORBIDDEN'; end if;
  select * into a from route_point(p_pair->>'fromKind',(p_pair->>'fromId')::uuid);
  select * into b from route_point(p_pair->>'toKind',(p_pair->>'toId')::uuid);
  if a.lat is null or b.lat is null or a.lat is distinct from (p_pair->>'fromLat')::numeric
    or a.lng is distinct from (p_pair->>'fromLng')::numeric or b.lat is distinct from (p_pair->>'toLat')::numeric
    or b.lng is distinct from (p_pair->>'toLng')::numeric then raise exception 'ROUTE_COORDINATES_CHANGED'; end if;
  insert into road_distance_estimates(from_kind,from_id,to_kind,to_id,from_lat,from_lng,to_lat,to_lng,distance_km,travel_minutes,source)
    values(p_pair->>'fromKind',(p_pair->>'fromId')::uuid,p_pair->>'toKind',(p_pair->>'toId')::uuid,a.lat,a.lng,b.lat,b.lng,p_km,p_minutes,'openrouteservice')
    on conflict(from_kind,from_id,to_kind,to_id,profile) do update set from_lat=excluded.from_lat,from_lng=excluded.from_lng,
      to_lat=excluded.to_lat,to_lng=excluded.to_lng,distance_km=excluded.distance_km,travel_minutes=excluded.travel_minutes,
      source=excluded.source,calculated_at=clock_timestamp();
end $$;

create function public.station_vehicle_disposition(p_task uuid)
returns jsonb language plpgsql stable security definer set search_path=public as $$
declare t dispatch_tasks; p daily_plans; o vehicle_charging_observations; choice plan_vehicle_dispositions;
  target numeric; age integer; handover timestamptz; valid boolean:=false; decision text; reason text;
begin
  select * into t from dispatch_tasks where id=p_task;
  select * into p from daily_plans where id=t.daily_plan_id;
  select * into choice from plan_vehicle_dispositions where task_id=t.id;
  select target_soc,max_age_minutes into target,age from plan_charge_policies where daily_plan_id=p.id;
  target:=coalesce(target,100); age:=coalesce(age,20);
  select max(occurred_at) into handover from task_events where task_id=t.id and event_type='transition' and to_status='giao_tram_sac';
  select * into o from vehicle_charging_observations where daily_plan_id=p.id and vehicle_id=t.vehicle_id;
  valid:=coalesce(o.station_id=t.to_station_id and o.soc is not null and handover is not null
    and o.started_at>=handover-interval '5 minutes' and o.observed_at>=handover
    and o.started_at>=p.shift_started_at and o.started_at<p.shift_ends_at
    and o.observed_at>=clock_timestamp()-make_interval(mins=>age)
    and o.observed_at<=clock_timestamp()+interval '1 minute',false);
  if choice.decision is not null then decision:=choice.decision; reason:='manual';
  elsif t.routing->>'dispatch_disposition'='return'
    and coalesce((t.routing->'charge_decision_evidence'->>'soc')::numeric,-1)>=target
    and o.station_id=t.to_station_id
    and o.session_id is not distinct from t.routing->'charge_decision_evidence'->>'sessionId'
    and (o.soc is null or o.soc>=target) then decision:='return'; reason:='retained_return';
  elsif valid then decision:=case when o.soc>=target then 'return' else 'transfer' end; reason:='soc';
  else decision:='unknown'; reason:='missing_or_stale'; end if;
  return jsonb_build_object('taskId',t.id,'vehicleId',t.vehicle_id,'plate',(select license_plate from vehicles where id=t.vehicle_id),
    'stationId',t.to_station_id,'stationName',(select name from charging_stations where id=t.to_station_id),
    'soc',o.soc,'observedAt',o.observed_at,'validSoc',valid,'sessionId',o.session_id,'updatedAt',t.updated_at,
    'choice',coalesce(choice.decision,'auto'),'choiceUpdatedAt',choice.updated_at,
    'decision',decision,'reason',reason,'targetSoc',target);
end $$;

create function public.save_plan_charge_policy(p_actor uuid,p_service_date date,p_target numeric,p_max_age integer)
returns void language plpgsql security definer set search_path=public as $$
declare p daily_plans;
begin
  if not exists(select 1 from profiles where id=p_actor and is_active and role='admin') then raise exception 'PLAN_FORBIDDEN'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_service_date::text,91));
  select * into p from daily_plans where service_date=p_service_date for update;
  if not found then raise exception 'PLAN_NOT_FOUND'; end if;
  if p.status='superseded' then raise exception 'PLAN_SHIFT_CLOSED'; end if;
  insert into plan_charge_policies(daily_plan_id,target_soc,max_age_minutes,updated_by) values(p.id,p_target,p_max_age,p_actor)
    on conflict(daily_plan_id) do update set target_soc=excluded.target_soc,max_age_minutes=excluded.max_age_minutes,updated_by=p_actor,updated_at=clock_timestamp();
  insert into audit_logs(actor_profile_id,entity_type,entity_id,action,after_data)
    values(p_actor,'daily_plan',p.id,'set_charge_policy',jsonb_build_object('target_soc',p_target,'max_age_minutes',p_max_age));
end $$;
create function public.save_plan_vehicle_dispositions(p_actor uuid,p_service_date date,p_choices jsonb)
returns void language plpgsql security definer set search_path=public as $$
declare p daily_plans; row record; t dispatch_tasks;
begin
  if not exists(select 1 from profiles where id=p_actor and is_active and role in('admin','dieu_phoi')) then raise exception 'PLAN_DISPOSITION_FORBIDDEN'; end if;
  if jsonb_typeof(p_choices) is distinct from 'array' or jsonb_array_length(p_choices) not between 1 and 2000 then raise exception 'PLAN_INVALID'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_service_date::text,91));
  select * into p from daily_plans where service_date=p_service_date for update;
  if not found then raise exception 'PLAN_NOT_FOUND'; end if;
  if p.status='superseded' then raise exception 'PLAN_SHIFT_CLOSED'; end if;
  for row in select * from jsonb_to_recordset(p_choices) as r("taskId" uuid,decision text,"updatedAt" timestamptz) order by "taskId" loop
    select * into t from dispatch_tasks where id=row."taskId" and daily_plan_id=p.id for update;
    if not found or t.task_type<>'di_chuyen' or t.status not in('giao_tram_sac','doi_sac')
      or t.updated_at is distinct from row."updatedAt" then raise exception 'PLAN_DISPOSITION_CHANGED'; end if;
    if not actor_can_access_plan_station(p_actor,p.id,t.to_station_id) then raise exception 'PLAN_DISPOSITION_FORBIDDEN'; end if;
    if row.decision not in('auto','return','transfer') or row.decision is null then raise exception 'PLAN_INVALID'; end if;
    if row.decision='auto' then
      delete from plan_vehicle_dispositions where task_id=t.id;
      update dispatch_tasks set routing=routing-'dispatch_disposition'-'charge_decision_evidence',updated_at=clock_timestamp() where id=t.id;
    else insert into plan_vehicle_dispositions(task_id,decision,updated_by) values(t.id,row.decision,p_actor)
      on conflict(task_id) do update set decision=excluded.decision,updated_by=p_actor,updated_at=clock_timestamp(); end if;
  end loop;
  insert into audit_logs(actor_profile_id,entity_type,entity_id,action,after_data)
    values(p_actor,'daily_plan',p.id,'choose_station_vehicle_flow',p_choices);
end $$;

create function public.read_plan_charge_dispatch(p_actor uuid,p_service_date date)
returns jsonb language plpgsql stable security definer set search_path=public as $$
declare p daily_plans; rows jsonb; policy jsonb;
begin
  if not exists(select 1 from profiles where id=p_actor and is_active and role in('admin','dieu_phoi')) then raise exception 'PLAN_DISPOSITION_FORBIDDEN'; end if;
  select * into p from daily_plans where service_date=p_service_date;
  select jsonb_build_object('targetSoc',target_soc,'maxAgeMinutes',max_age_minutes) into policy from plan_charge_policies where daily_plan_id=p.id;
  select coalesce(jsonb_agg(station_vehicle_disposition(t.id) order by t.to_station_id,v.license_plate),'[]') into rows
    from dispatch_tasks t join vehicles v on v.id=t.vehicle_id where t.daily_plan_id=p.id and t.task_type='di_chuyen'
      and t.status in('giao_tram_sac','doi_sac') and actor_can_access_plan_station(p_actor,p.id,t.to_station_id);
  return jsonb_build_object('policy',coalesce(policy,'{"targetSoc":100,"maxAgeMinutes":20}'::jsonb),
    'vehicles',rows,'canSetPolicy',exists(select 1 from profiles where id=p_actor and role='admin'),
    'serviceDate',p.service_date);
end $$;

-- Pair IDs are directional. Missing coordinates stay unresolved, with no
-- straight-line fallback or replacement of imported/approved kilometre norms.
create function public.missing_scenario_road_pairs(p_config uuid,p_plan uuid)
returns jsonb language sql stable security definer set search_path=public as $$
  with pairs as (
    select 'depot' fk,e.overnight_depot_id fi,'station' tk,e.charging_station_id ti from resolved_overnight_ends(p_config) e where e.outbound_km is null
    union select 'station',e.charging_station_id,'depot',e.overnight_depot_id from resolved_overnight_ends(p_config) e where e.return_km is null
    union select 'station',t.to_station_id,'station',n.charging_station_id from dispatch_tasks t
      join daily_vehicle_schedules s on s.id=t.daily_vehicle_schedule_id join plan_route_ends e on e.id=s.plan_route_end_id
      join overnight_plan_config_ends n on n.config_id=p_config and n.route_code=e.route_code and n.route_end_key=e.route_end_key
      where t.daily_plan_id=p_plan and t.task_type='di_chuyen' and t.status in('giao_tram_sac','doi_sac')
        and t.to_station_id<>n.charging_station_id and station_vehicle_disposition(t.id)->>'decision'='transfer'
        and not exists(select 1 from resolved_station_transfer(p_config,t.to_station_id,n.charging_station_id))
    union select 'station',(t.routing->>'origin_station_id')::uuid,'station',n.charging_station_id from dispatch_tasks t
      join daily_vehicle_schedules s on s.id=t.daily_vehicle_schedule_id join plan_route_ends e on e.id=s.plan_route_end_id
      join overnight_plan_config_ends n on n.config_id=p_config and n.route_code=e.route_code and n.route_end_key=e.route_end_key
      where t.daily_plan_id=p_plan and t.status='nhan_xe_dau_ben' and t.routing ? 'origin_station_id'
        and not exists(select 1 from resolved_station_transfer(p_config,(t.routing->>'origin_station_id')::uuid,n.charging_station_id))
    union select 'station',t.to_station_id,'depot',t.from_depot_id from dispatch_tasks t
      where t.daily_plan_id=p_plan and t.task_type='di_chuyen' and t.status in('giao_tram_sac','doi_sac')
        and station_vehicle_disposition(t.id)->>'decision'='return'
        and coalesce(t.routing->'station_return_snapshot',t.routing)->>'return_km' is null
        and not exists(select 1 from cached_road_distance('station',t.to_station_id,'depot',t.from_depot_id))
  ) select coalesce(jsonb_agg(jsonb_build_object('fromKind',fk,'fromId',fi,'toKind',tk,'toId',ti,
      'fromName',coalesce(d1.name,s1.name),'toName',coalesce(d2.name,s2.name),
      'fromLat',a.lat,'fromLng',a.lng,'toLat',b.lat,'toLng',b.lng) order by fk,fi,tk,ti),'[]')
    from pairs left join lateral route_point(fk,fi) a on true left join lateral route_point(tk,ti) b on true
      left join depots d1 on fk='depot' and d1.id=fi left join charging_stations s1 on fk='station' and s1.id=fi
      left join depots d2 on tk='depot' and d2.id=ti left join charging_stations s2 on tk='station' and s2.id=ti;
$$;

create function public.trip_distance_provenance()
returns trigger language plpgsql security definer set search_path=public as $$
declare r jsonb; k text;
begin
  select routing into r from dispatch_tasks where id=new.task_id;
  k:=case new.kind when 'return' then 'return_source' when 'transfer' then 'transfer_source' else 'outbound_source' end;
  new.distance_source:=coalesce(r->>k,case when new.distance_km is not null then 'import' end);
  new.distance_metadata:=jsonb_build_object('routing',r,'captured_at',clock_timestamp());
  return new;
end $$;
create trigger capture_trip_distance_source before insert on public.dispatch_trips for each row execute function public.trip_distance_provenance();
create or replace function public.apply_overnight_scenario(p_actor uuid,p_config uuid,p_service_date date,p_preview boolean,p_token text default null)
returns jsonb language plpgsql security definer set search_path=public as $$
declare c overnight_plan_configs; p daily_plans; fingerprint text; changed_at timestamptz:=clock_timestamp();
  result jsonb; missing text; conflict_end text; t dispatch_tasks; candidate record; r jsonb; new_destination uuid;
  affected integer:=0; created_shift boolean:=false;
  missing_pairs jsonb; decisions jsonb; decision jsonb; snap jsonb; readiness boolean; unknown_count integer;
  original_end overnight_plan_config_ends; xfer record; old_return jsonb;
begin
  if not exists(select 1 from profiles where id=p_actor and role='admin' and is_active) then raise exception 'PLAN_FORBIDDEN'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_service_date::text,91));
  select * into c from overnight_plan_configs where id=p_config;
  if not found then raise exception 'PLAN_NOT_FOUND'; end if;
  if c.effective_from>p_service_date then raise exception 'PLAN_NOT_EFFECTIVE'; end if;
  select * into p from daily_plans where service_date=p_service_date for update;
  if not found then
    if p_preview then
      missing_pairs:=missing_scenario_road_pairs(c.id,null);
      return jsonb_build_object('newShift',true,'token',p_config::text,'planName',c.name,'changes','[]'::jsonb,
        'canApply',jsonb_array_length(missing_pairs)=0,'missingPairs',missing_pairs,'stationDecisions','[]'::jsonb,'unknownCount',0);
    end if;
    if p_token is distinct from p_config::text then raise exception 'PLAN_PREVIEW_CHANGED'; end if;
    insert into daily_plans(service_date,shift_started_at,shift_ends_at,source_name,imported_by)
      values(p_service_date,(p_service_date+time '20:00') at time zone 'Asia/Ho_Chi_Minh',
        (p_service_date+1+time '08:00') at time zone 'Asia/Ho_Chi_Minh',c.name,p_actor) returning * into p;
    created_shift:=true;
  end if;
  if p.status='superseded' then raise exception 'PLAN_SHIFT_CLOSED'; end if;
  if not p_preview then
    perform 1 from dispatch_tasks where daily_plan_id=p.id order by id for update;
    perform 1 from vehicle_charging_observations where daily_plan_id=p.id order by vehicle_id for share;
    perform 1 from road_distance_estimates order by from_kind,from_id,to_kind,to_id for share;
    perform 1 from charging_stations order by id for share;
    perform 1 from depots order by id for share;
  end if;
  select string_agg(e.route_code||' · '||e.route_end_name,', ') into missing
    from plan_route_ends e left join overnight_plan_config_ends n
      on n.config_id=c.id and n.route_code=e.route_code and n.route_end_key=e.route_end_key
    where e.daily_plan_id=p.id and n.id is null;
  if missing is not null then raise exception 'PLAN_MISSING_ENDS: %',missing; end if;
  select string_agg(e.route_code||' · '||e.route_end_name,', ') into conflict_end
    from plan_route_ends e join overnight_plan_config_ends n on n.config_id=c.id and n.route_code=e.route_code and n.route_end_key=e.route_end_key
    where e.daily_plan_id=p.id and e.overnight_depot_id is distinct from n.overnight_depot_id;
  if conflict_end is not null then raise exception 'PLAN_DEPOT_CHANGED: %',conflict_end; end if;
  if exists(select 1 from overnight_plan_config_ends e join charging_stations s on s.id=e.charging_station_id
    where e.config_id=c.id and not s.is_active) then raise exception 'PLAN_INACTIVE_LOCATION'; end if;
  missing_pairs:=missing_scenario_road_pairs(c.id,p.id);
  select coalesce(jsonb_agg(flow.value||jsonb_build_object(
      'destinationName',case when flow.value->>'decision'='return' then (select name from depots where id=parked.from_depot_id)
        else (select name from charging_stations where id=n.charging_station_id) end,
      'distanceKm',case when flow.value->>'decision'='return' then coalesce(
        (coalesce(parked.routing->'station_return_snapshot',parked.routing)->>'return_km')::numeric,
        (select distance_km from cached_road_distance('station',parked.to_station_id,'depot',parked.from_depot_id)))
        else (select distance_km from resolved_station_transfer(c.id,parked.to_station_id,n.charging_station_id)) end)
      order by parked.id),'[]') into decisions
    from dispatch_tasks parked join daily_vehicle_schedules s on s.id=parked.daily_vehicle_schedule_id
    join plan_route_ends e on e.id=s.plan_route_end_id join overnight_plan_config_ends n
      on n.config_id=c.id and n.route_code=e.route_code and n.route_end_key=e.route_end_key
    cross join lateral (select station_vehicle_disposition(parked.id) value) flow
    where parked.daily_plan_id=p.id and parked.task_type='di_chuyen' and parked.status in('giao_tram_sac','doi_sac')
      and (parked.to_station_id<>n.charging_station_id or parked.routing ? 'transfer_station_id');
  select count(*) into unknown_count from jsonb_array_elements(decisions) x where x->>'decision'='unknown';
  readiness:=unknown_count=0 and jsonb_array_length(missing_pairs)=0;
  snap:=jsonb_build_object('choices',decisions,'missingPairs',missing_pairs,
    'policy',(select to_jsonb(q) from plan_charge_policies q where q.daily_plan_id=p.id),
    'distances',(select jsonb_agg(to_jsonb(n) order by n.id) from resolved_overnight_ends(c.id) n),
    'estimates',(select jsonb_agg(to_jsonb(estimate) order by from_kind,from_id,to_kind,to_id) from road_distance_estimates estimate),
    'transferNorms',(select jsonb_agg(to_jsonb(x) order by from_station_id,to_station_id) from overnight_plan_transfers x where config_id=c.id));
  select md5(c.id::text||p.id::text||p.version::text||coalesce(string_agg(live_task.id::text||live_task.updated_at::text||live_task.status::text,',' order by live_task.id),'')) into fingerprint
    from dispatch_tasks live_task where live_task.daily_plan_id=p.id;
  fingerprint:=md5(fingerprint||snap::text);
  select coalesce(jsonb_agg(jsonb_build_object('routeCode',e.route_code,'routeEnd',e.route_end_name,
      'outboundKm',n.outbound_km,'returnKm',n.return_km,
      'fromStation',old_s.name,'toStation',new_s.name,'vehicles',(select count(*) from dispatch_tasks live_task
        join daily_vehicle_schedules s on s.id=live_task.daily_vehicle_schedule_id where s.plan_route_end_id=e.id and live_task.status not in('hoan_thanh','qua_han','giao_dau_ben','nhan_tram_sac')
          and (live_task.status not in('giao_tram_sac','doi_sac') or station_vehicle_disposition(live_task.id)->>'decision'<>'return')))), '[]') into result
    from plan_route_ends e join resolved_overnight_ends(c.id) n on n.config_id=c.id and n.route_code=e.route_code and n.route_end_key=e.route_end_key
    join charging_stations old_s on old_s.id=e.charging_station_id join charging_stations new_s on new_s.id=n.charging_station_id
    where e.daily_plan_id=p.id and (e.charging_station_id<>n.charging_station_id or e.outbound_km is distinct from n.outbound_km or e.return_km is distinct from n.return_km);
  if p_preview then return jsonb_build_object('token',fingerprint,'planName',c.name,'changes',result,'newShift',false,
    'canApply',readiness,'stationDecisions',decisions,'missingPairs',missing_pairs,'unknownCount',unknown_count); end if;
  if unknown_count>0 then raise exception 'PLAN_DISPOSITION_REQUIRED'; end if;
  if jsonb_array_length(missing_pairs)>0 then raise exception 'PLAN_TRANSFER_DISTANCE_REQUIRED'; end if;
  if (not created_shift and p_token is distinct from fingerprint)
    or (created_shift and p_token is distinct from c.id::text) then raise exception 'PLAN_PREVIEW_CHANGED'; end if;
  for candidate in
    select task.id,n.charging_station_id,n.outbound_km,n.return_km,n.mobilization_minutes,n.buffer_minutes,
      s.earliest_departure_at,vt.charge_minutes,ns.name new_name,os.name old_name,n.overnight_depot_id
    from dispatch_tasks task join daily_vehicle_schedules s on s.id=task.daily_vehicle_schedule_id
    join plan_route_ends e on e.id=s.plan_route_end_id
    join resolved_overnight_ends(c.id) n on n.config_id=c.id and n.route_code=e.route_code and n.route_end_key=e.route_end_key
    join charging_stations ns on ns.id=n.charging_station_id join charging_stations os on os.id=task.to_station_id
    join vehicles v on v.id=task.vehicle_id left join vehicle_types vt on vt.code=v.vehicle_type_code
    where task.daily_plan_id=p.id and task.task_type='di_chuyen' and task.status not in('hoan_thanh','qua_han','giao_dau_ben','nhan_tram_sac')
    order by task.id
  loop
    select * into t from dispatch_tasks where id=candidate.id;
    if t.status in('giao_tram_sac','doi_sac') and
      (t.to_station_id<>candidate.charging_station_id or t.routing ? 'transfer_station_id') then
      decision:=station_vehicle_disposition(t.id);
      if decision->>'decision'='return' then
        old_return:=coalesce(t.routing->'station_return_snapshot',t.routing);
        if old_return->>'return_km' is null then
          select old_return||jsonb_build_object('return_km',distance_km,'return_source',source,'return_evidence',to_jsonb(km))
            into old_return from cached_road_distance('station',t.to_station_id,'depot',t.from_depot_id) km;
        end if;
        update dispatch_tasks set routing=(old_return-'transfer_station_id'-'transfer_station_name'-'transfer_distance_km'-'transfer_minutes'-'transfer_source'-'station_return_snapshot')
          ||jsonb_build_object('dispatch_disposition','return','charge_decision_evidence',decision,'changed_at',changed_at),updated_at=changed_at where id=t.id;
        affected:=affected+1;
        continue;
      end if;
    end if;
    select n.* into original_end from overnight_plan_config_ends n join daily_vehicle_schedules s on s.id=t.daily_vehicle_schedule_id
      join plan_route_ends e on e.id=s.plan_route_end_id where n.config_id=c.id and n.route_code=e.route_code and n.route_end_key=e.route_end_key;
    r:=(t.routing-'transfer_station_id'-'transfer_station_name'-'transfer_distance_km'-'transfer_minutes'-'previous_station_name')||
      jsonb_build_object('config_id',c.id,'plan_name',c.name,'plan_version',c.scenario_revision,'changed_at',changed_at,'outbound_km',candidate.outbound_km,
        'return_km',candidate.return_km,'travel_minutes',candidate.mobilization_minutes,
        'outbound_source',case when original_end.outbound_km is null then 'openrouteservice' else 'import' end,
        'return_source',case when original_end.return_km is null then 'openrouteservice' else 'import' end);
    r:=r||scenario_distance_provenance(c.id,original_end.route_code,original_end.route_end_key);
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
        select * into xfer from resolved_station_transfer(c.id,t.to_station_id,new_destination);
        r:=r||jsonb_build_object('transfer_station_id',new_destination,'transfer_station_name',candidate.new_name,
          'transfer_distance_km',xfer.distance_km,'transfer_minutes',xfer.travel_minutes,'transfer_source',xfer.source,
          'transfer_evidence',case when xfer.source='openrouteservice' then (select to_jsonb(km) from cached_road_distance('station',t.to_station_id,'station',new_destination) km)
            else jsonb_build_object('config_id',c.id,'from',t.to_station_id,'to',new_destination,'distance_km',xfer.distance_km) end,
          'station_return_snapshot',coalesce(t.routing->'station_return_snapshot',t.routing),'dispatch_disposition','transfer');
      end if;
      new_destination:=t.to_station_id;
    else
      r:=r||jsonb_build_object('station_name',candidate.new_name);
      if t.routing ? 'origin_station_id' then
        select * into xfer from resolved_station_transfer(c.id,(t.routing->>'origin_station_id')::uuid,new_destination);
        r:=r||jsonb_build_object('transfer_distance_km',xfer.distance_km,'transfer_minutes',xfer.travel_minutes,'transfer_source',xfer.source,
          'transfer_evidence',case when xfer.source='openrouteservice' then (select to_jsonb(km) from cached_road_distance('station',(t.routing->>'origin_station_id')::uuid,'station',new_destination) km)
            else jsonb_build_object('config_id',c.id,'from',t.routing->>'origin_station_id','to',new_destination,'distance_km',xfer.distance_km) end);
      end if;
      update dispatch_trips set to_id=new_destination,to_name=candidate.new_name,station_id=new_destination,
        distance_km=case when kind='transfer' then (r->>'transfer_distance_km')::numeric else candidate.outbound_km end,
        deadline_at=candidate.earliest_departure_at-make_interval(mins=>coalesce(candidate.charge_minutes,0)+candidate.mobilization_minutes+candidate.buffer_minutes),
        config_id=c.id,plan_name=c.name,plan_version=c.scenario_revision,
        distance_source=case when kind='transfer' then r->>'transfer_source' else r->>'outbound_source' end,
        distance_metadata=jsonb_build_object('routing',r,'rerouted_at',changed_at),
        reroutes=reroutes||jsonb_build_array(jsonb_build_object('at',changed_at,'from',to_name,'to',candidate.new_name,'by',p_actor))
      where task_id=t.id and state='active' and (to_id<>new_destination or config_id is distinct from c.id);
    end if;
    update dispatch_tasks set to_station_id=new_destination,routing=r,priority_lct_at=candidate.earliest_departure_at
      -make_interval(mins=>coalesce(candidate.charge_minutes,0)+candidate.mobilization_minutes+candidate.buffer_minutes),
      eta_at=case when t.status='nhan_xe_dau_ben' then changed_at+make_interval(mins=>case when t.routing ? 'origin_station_id' then (r->>'transfer_minutes')::integer else candidate.mobilization_minutes end) else eta_at end,
      updated_at=changed_at where id=t.id;
    affected:=affected+1;
  end loop;
  update plan_route_ends e set charging_station_id=n.charging_station_id,planned_vehicle_count=n.planned_vehicle_count,
    mobilization_minutes=n.mobilization_minutes,buffer_minutes=n.buffer_minutes,outbound_km=n.outbound_km,return_km=n.return_km,
    metadata=e.metadata||jsonb_build_object('overnight_config_id',c.id,'overnight_config_version',c.scenario_revision,
      'distance_provenance',scenario_distance_provenance(c.id,n.route_code,n.route_end_key))
  from resolved_overnight_ends(c.id) n where e.daily_plan_id=p.id and n.config_id=c.id and e.route_code=n.route_code and e.route_end_key=n.route_end_key;
  insert into plan_route_ends(daily_plan_id,route_code,route_name,route_end_name,route_end_key,overnight_depot_id,charging_station_id,
    planned_vehicle_count,mobilization_minutes,buffer_minutes,outbound_km,return_km,metadata)
  select p.id,n.route_code,n.route_name,n.route_end_name,n.route_end_key,n.overnight_depot_id,n.charging_station_id,
    n.planned_vehicle_count,n.mobilization_minutes,n.buffer_minutes,n.outbound_km,n.return_km,
    jsonb_build_object('overnight_config_id',c.id,'overnight_config_version',c.scenario_revision,
      'distance_provenance',scenario_distance_provenance(c.id,n.route_code,n.route_end_key))
  from resolved_overnight_ends(c.id) n where n.config_id=c.id and not exists(select 1 from plan_route_ends e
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
    new_routing:=(t.routing-'transfer_station_id'-'transfer_station_name'-'station_return_snapshot'-'dispatch_disposition'-'charge_decision_evidence')||jsonb_build_object(
      'origin_station_id',t.to_station_id,'origin_station_name',(select name from charging_stations where id=t.to_station_id),
      'station_name',(select name from charging_stations where id=destination));
  end if;
  update dispatch_tasks set status=p_next_status,routing=new_routing,to_station_id=destination,
    eta_at=case when taking_transfer then clock_timestamp()+make_interval(mins=>(new_routing->>'transfer_minutes')::integer) else eta_at end,
    assigned_profile_id=case when p_next_status='giao_tram_sac' then null when taking_return or taking_transfer then auth.uid() else assigned_profile_id end,
    assigned_by=case when p_next_status='giao_tram_sac' then null when taking_return or taking_transfer then auth.uid() else assigned_by end,
    completed_at=case when p_next_status='hoan_thanh' then clock_timestamp() else null end,updated_at=clock_timestamp()
  where id=t.id;
  insert into task_events(task_id,event_type,from_status,to_status,actor_profile_id,occurred_at,latitude,longitude,gps_accuracy_m,note)
    values(t.id,'transition',t.status,p_next_status,auth.uid(),clock_timestamp(),p_latitude,p_longitude,p_accuracy_m,p_note) returning * into e;
  return e;
end $$;
create or replace function public.snapshot_active_overnight_config(p_service_date date,p_actor_id uuid default null)
returns public.daily_plans language plpgsql security definer set search_path=public as $$
declare config overnight_plan_configs; plan daily_plans;
begin
  if not exists(select 1 from profiles where id=p_actor_id and is_active and role in('admin','dieu_do')) then raise exception 'PLAN_FORBIDDEN'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_service_date::text,91));
  select * into plan from daily_plans where service_date=p_service_date for update;
  if found then return plan; end if;
  select * into config from overnight_plan_configs where id=default_overnight_config(p_service_date);
  if not found then raise exception 'NO_ACTIVE_OVERNIGHT_CONFIG'; end if;
  insert into daily_plans(service_date,shift_started_at,shift_ends_at,source_name,imported_by,operating_config_id)
  values(p_service_date,(p_service_date+time '20:00') at time zone 'Asia/Ho_Chi_Minh',
    (p_service_date+1+time '08:00') at time zone 'Asia/Ho_Chi_Minh',config.name,p_actor_id,config.id)
  returning * into plan;
  insert into plan_route_ends(daily_plan_id,route_code,route_name,route_end_name,route_end_key,
    overnight_depot_id,charging_station_id,planned_vehicle_count,mobilization_minutes,buffer_minutes,metadata,outbound_km,return_km)
  select plan.id,route_code,route_name,route_end_name,route_end_key,overnight_depot_id,charging_station_id,
    planned_vehicle_count,mobilization_minutes,buffer_minutes,
    jsonb_build_object('overnight_config_id',config.id,'overnight_config_version',config.scenario_revision,
      'distance_provenance',scenario_distance_provenance(config.id,route_code,route_end_key)),outbound_km,return_km
  from resolved_overnight_ends(config.id) where config_id=config.id;
  insert into daily_plan_versions(daily_plan_id,version,imported_by,source_name,payload)
    values(plan.id,1,p_actor_id,config.name,jsonb_build_object('overnight_config_id',config.id,'overnight_config_version',config.scenario_revision));
  return plan;
end $$;



create or replace function public.default_overnight_config(p_service_date date)
returns uuid language sql stable security definer set search_path=public as $$
  select c.id from overnight_plan_configs c join operating_scenarios s on s.id=c.scenario_id
  where s.number=1 and c.effective_from<=p_service_date and not exists(
    select 1 from resolved_overnight_ends(c.id) e where e.outbound_km is null or e.return_km is null)
    and exists(select 1 from overnight_plan_config_ends where config_id=c.id)
  order by c.scenario_revision desc limit 1;
$$;
create or replace view public.operating_scenario_library as
select s.id,s.number,s.label,c.id config_id,c.name,c.scenario_revision revision,c.effective_from,c.source_name,
  (select count(*)::integer from overnight_plan_config_ends e where e.config_id=c.id) row_count,
  (select count(*)::integer from resolved_overnight_ends(c.id) e where e.outbound_km is null or e.return_km is null) missing_distance_rows
from operating_scenarios s left join overnight_plan_configs c on c.id=s.current_config_id;

create or replace function public.routing_for_end(p_end uuid)
returns jsonb language sql stable security definer set search_path=public as $$
  select jsonb_build_object('config_id',c.id,'plan_name',c.name,'plan_version',c.scenario_revision,
    'outbound_km',e.outbound_km,'return_km',e.return_km,'travel_minutes',e.mobilization_minutes,
    'outbound_source',case when n.outbound_km is null and c.id is not null then 'openrouteservice' else 'import' end,
    'return_source',case when n.return_km is null and c.id is not null then 'openrouteservice' else 'import' end,
    'depot_name',d.name,'station_name',s.name)||coalesce(e.metadata->'distance_provenance',scenario_distance_provenance(c.id,e.route_code,e.route_end_key),'{}')
  from plan_route_ends e left join overnight_plan_configs c on c.id=(e.metadata->>'overnight_config_id')::uuid
  left join overnight_plan_config_ends n on n.config_id=c.id and n.route_code=e.route_code and n.route_end_key=e.route_end_key
  left join depots d on d.id=e.overnight_depot_id join charging_stations s on s.id=e.charging_station_id where e.id=p_end;
$$;

create function public.consume_station_vehicle_choice()
returns trigger language plpgsql security definer set search_path=public as $$
begin
  if new.status not in('giao_tram_sac','doi_sac') then delete from plan_vehicle_dispositions where task_id=new.id; end if;
  return null;
end $$;
create trigger consume_station_vehicle_choice after update of status on public.dispatch_tasks
  for each row when(old.status is distinct from new.status) execute function public.consume_station_vehicle_choice();

do $$
declare f record;
begin
  for f in select oid::regprocedure signature from pg_proc where pronamespace='public'::regnamespace and proname in(
    'route_point','cached_road_distance','resolved_overnight_ends','resolved_station_transfer','claim_road_distance','save_road_distance',
    'station_vehicle_disposition','save_plan_charge_policy','save_plan_vehicle_dispositions','read_plan_charge_dispatch',
    'missing_scenario_road_pairs','trip_distance_provenance','consume_station_vehicle_choice','scenario_distance_provenance') loop
    execute format('revoke all on function %s from public,anon,authenticated',f.signature);
    execute format('grant execute on function %s to service_role',f.signature);
  end loop;
end $$;
notify pgrst,'reload schema';
commit;
