begin;
-- Resolve norms for the actual depot of a task, including a trip retained at
-- its old depot while pending vehicles have adopted the refreshed PA1 depot.
create or replace function public.resolved_depot_scenario_end(p_config uuid,p_route text,p_end text,p_depot uuid,p_baseline uuid default null)
returns public.overnight_plan_config_ends language plpgsql stable security definer set search_path=public as $$
declare e overnight_plan_config_ends; b overnight_plan_config_ends;
begin
  select * into e from overnight_plan_config_ends where config_id=p_config and route_code=p_route and route_end_key=p_end;
  if e.id is null then return null; end if;
  if p_depot is not null and e.overnight_depot_id is distinct from p_depot then
    e.overnight_depot_id:=p_depot;
    select * into b from overnight_plan_config_ends where config_id=p_baseline and route_code=p_route and route_end_key=p_end;
    if b.overnight_depot_id=p_depot and b.charging_station_id=e.charging_station_id then
      e.outbound_km:=b.outbound_km; e.return_km:=b.return_km; e.mobilization_minutes:=b.mobilization_minutes;
    else e.outbound_km:=null; e.return_km:=null;
      select travel_minutes into e.mobilization_minutes from cached_road_distance('depot',p_depot,'station',e.charging_station_id);
      e.mobilization_minutes:=coalesce(e.mobilization_minutes,0);
    end if;
  end if;
  if e.outbound_km is null then select distance_km into e.outbound_km from cached_road_distance('depot',e.overnight_depot_id,'station',e.charging_station_id); end if;
  if e.return_km is null then select distance_km into e.return_km from cached_road_distance('station',e.charging_station_id,'depot',e.overnight_depot_id); end if;
  return e;
end $$;

create or replace function public.depot_scenario_distance_provenance(p_config uuid,p_route text,p_end text,p_depot uuid,p_baseline uuid default null)
returns jsonb language plpgsql stable security definer set search_path=public as $$
declare raw overnight_plan_config_ends; b overnight_plan_config_ends;
begin
  select * into raw from overnight_plan_config_ends where config_id=p_config and route_code=p_route and route_end_key=p_end;
  if p_depot is null or p_depot=raw.overnight_depot_id then return scenario_distance_provenance(p_config,p_route,p_end); end if;
  select * into b from overnight_plan_config_ends where config_id=p_baseline and route_code=p_route and route_end_key=p_end;
  if b.overnight_depot_id=p_depot and b.charging_station_id=raw.charging_station_id then
    return scenario_distance_provenance(p_baseline,p_route,p_end)||jsonb_build_object('baseline_config_id',p_baseline);
  end if;
  return jsonb_build_object('baseline_config_id',p_baseline,'outbound_source','openrouteservice','return_source','openrouteservice',
    'outbound_evidence',(select to_jsonb(r) from cached_road_distance('depot',p_depot,'station',raw.charging_station_id) r),
    'return_evidence',(select to_jsonb(r) from cached_road_distance('station',raw.charging_station_id,'depot',p_depot) r));
end $$;

-- A refreshed shift pins PA1 as the depot baseline. Alternative PAs contribute
-- station destinations; their old depot fields cannot change return locations.
create or replace function public.resolved_shift_overnight_ends(p_config uuid,p_plan uuid,p_baseline uuid default null)
returns setof public.overnight_plan_config_ends language plpgsql stable security definer set search_path=public as $$
declare e overnight_plan_config_ends; b overnight_plan_config_ends; old plan_route_ends; baseline uuid; desired uuid; raw_depot uuid;
begin
  for e in select * from resolved_overnight_ends(p_config) loop
    select * into old from plan_route_ends where daily_plan_id=p_plan and route_code=e.route_code and route_end_key=e.route_end_key;
    baseline:=coalesce(p_baseline,(old.metadata->>'baseline_config_id')::uuid);
    if baseline is null then return next e; continue; end if;
    select * into b from resolved_overnight_ends(baseline) where route_code=e.route_code and route_end_key=e.route_end_key;
    desired:=case when p_baseline is not null then b.overnight_depot_id else old.overnight_depot_id end;
    if desired is null then return next e; continue; end if;
    e:=resolved_depot_scenario_end(p_config,e.route_code,e.route_end_key,desired,baseline);
    return next e;
  end loop;
end $$;

create or replace function public.shift_scenario_distance_provenance(p_config uuid,p_plan uuid,p_route text,p_end text,p_baseline uuid default null)
returns jsonb language plpgsql stable security definer set search_path=public as $$
declare raw overnight_plan_config_ends; b overnight_plan_config_ends; baseline uuid; desired uuid;
begin
  select * into raw from overnight_plan_config_ends where config_id=p_config and route_code=p_route and route_end_key=p_end;
  select coalesce(p_baseline,(metadata->>'baseline_config_id')::uuid),overnight_depot_id into baseline,desired from plan_route_ends where daily_plan_id=p_plan and route_code=p_route and route_end_key=p_end;
  if p_baseline is not null then select overnight_depot_id into desired from overnight_plan_config_ends where config_id=p_baseline and route_code=p_route and route_end_key=p_end; end if;
  return depot_scenario_distance_provenance(p_config,p_route,p_end,desired,baseline);
end $$;

create or replace function public.routing_for_end(p_end uuid)
returns jsonb language sql stable security definer set search_path=public as $$
  select jsonb_build_object('config_id',c.id,'plan_name',c.name,'plan_version',c.scenario_revision,
    'outbound_km',e.outbound_km,'return_km',e.return_km,'travel_minutes',e.mobilization_minutes,
    'depot_name',d.name,'station_name',s.name)
    ||case when e.metadata ? 'baseline_config_id' then
      coalesce(shift_scenario_distance_provenance(c.id,e.daily_plan_id,e.route_code,e.route_end_key),'{}')
      ||jsonb_build_object('baseline_config_id',e.metadata->>'baseline_config_id') else '{}'::jsonb end
  from plan_route_ends e left join overnight_plan_configs c on c.id=(e.metadata->>'overnight_config_id')::uuid
  left join depots d on d.id=e.overnight_depot_id join charging_stations s on s.id=e.charging_station_id
  where e.id=p_end;
$$;


create or replace function public.missing_scenario_road_pairs(p_config uuid,p_plan uuid)
returns jsonb language sql stable security definer set search_path=public as $$
  with pairs as (
    select 'depot' fk,t.from_depot_id fi,'station' tk,n.charging_station_id ti from dispatch_tasks t join daily_vehicle_schedules s on s.id=t.daily_vehicle_schedule_id join plan_route_ends e on e.id=s.plan_route_end_id
      cross join lateral resolved_depot_scenario_end(p_config,e.route_code,e.route_end_key,t.from_depot_id,(e.metadata->>'baseline_config_id')::uuid) n
      where t.daily_plan_id=p_plan and e.metadata ? 'baseline_config_id' and t.from_depot_id is distinct from e.overnight_depot_id and t.status in('chua_sac','nhan_xe_dau_ben','giao_tram_sac','doi_sac') and n.outbound_km is null and (t.to_station_id<>n.charging_station_id or t.routing->>'outbound_km' is null)
    union select 'station',n.charging_station_id,'depot',t.from_depot_id from dispatch_tasks t join daily_vehicle_schedules s on s.id=t.daily_vehicle_schedule_id join plan_route_ends e on e.id=s.plan_route_end_id
      cross join lateral resolved_depot_scenario_end(p_config,e.route_code,e.route_end_key,t.from_depot_id,(e.metadata->>'baseline_config_id')::uuid) n
      where t.daily_plan_id=p_plan and e.metadata ? 'baseline_config_id' and t.from_depot_id is distinct from e.overnight_depot_id and t.status in('chua_sac','nhan_xe_dau_ben','giao_tram_sac','doi_sac') and n.return_km is null and (t.to_station_id<>n.charging_station_id or t.routing->>'return_km' is null)
    union
    select 'depot' fk,e.overnight_depot_id fi,'station' tk,e.charging_station_id ti from resolved_shift_overnight_ends(p_config,p_plan) e where e.outbound_km is null
    union select 'station',e.charging_station_id,'depot',e.overnight_depot_id from resolved_shift_overnight_ends(p_config,p_plan) e where e.return_km is null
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


create or replace function public.apply_overnight_scenario(p_actor uuid,p_config uuid,p_service_date date,p_preview boolean,p_token text default null)
returns jsonb language plpgsql security definer set search_path=public as $$
declare c overnight_plan_configs; p daily_plans; fingerprint text; changed_at timestamptz:=clock_timestamp();
  result jsonb; missing text; conflict_end text; t dispatch_tasks; candidate record; r jsonb; new_destination uuid;
  affected integer:=0; created_shift boolean:=false;
  missing_pairs jsonb; decisions jsonb; decision jsonb; snap jsonb; readiness boolean; unknown_count integer;
  retained_same_route boolean; task_end overnight_plan_config_ends; original_end overnight_plan_config_ends; xfer record; old_return jsonb; baseline_revision boolean;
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
  baseline_revision:=exists(select 1 from overnight_plan_configs previous join operating_scenarios family on family.id=previous.scenario_id
    where previous.id=p.operating_config_id and previous.scenario_id=c.scenario_id and family.number=1);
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
    where e.daily_plan_id=p.id and n.id is null
      and exists(select 1 from daily_vehicle_schedules used where used.plan_route_end_id=e.id);
  if missing is not null then raise exception 'PLAN_MISSING_ENDS: %',missing; end if;
  select string_agg(e.route_code||' · '||e.route_end_name,', ') into conflict_end
    from plan_route_ends e join resolved_shift_overnight_ends(c.id,p.id) n on n.config_id=c.id and n.route_code=e.route_code and n.route_end_key=e.route_end_key
    where e.daily_plan_id=p.id and e.overnight_depot_id is distinct from n.overnight_depot_id
      and (not baseline_revision or exists(
        select 1 from daily_vehicle_schedules used join dispatch_tasks work on work.daily_vehicle_schedule_id=used.id
        where used.plan_route_end_id=e.id and (work.status not in('chua_sac','qua_han')
          or exists(select 1 from dispatch_trips trip where trip.task_id=work.id and trip.state<>'cancelled'))));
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
    'distances',(select jsonb_agg(to_jsonb(n) order by n.id) from resolved_shift_overnight_ends(c.id,p.id) n),
    'estimates',(select jsonb_agg(to_jsonb(estimate) order by from_kind,from_id,to_kind,to_id) from road_distance_estimates estimate),
    'transferNorms',(select jsonb_agg(to_jsonb(x) order by from_station_id,to_station_id) from overnight_plan_transfers x where config_id=c.id));
  select md5(c.id::text||p.id::text||p.version::text||coalesce(string_agg(live_task.id::text||live_task.updated_at::text||live_task.status::text,',' order by live_task.id),'')) into fingerprint
    from dispatch_tasks live_task where live_task.daily_plan_id=p.id;
  fingerprint:=md5(fingerprint||snap::text);
  select coalesce(jsonb_agg(jsonb_build_object('routeCode',e.route_code,'routeEnd',e.route_end_name,
      'outboundKm',n.outbound_km,'returnKm',n.return_km,
      'fromDepot',old_d.name,'toDepot',new_d.name,
      'fromStation',old_s.name,'toStation',new_s.name,'vehicles',(select count(*) from dispatch_tasks live_task
        join daily_vehicle_schedules s on s.id=live_task.daily_vehicle_schedule_id where s.plan_route_end_id=e.id and live_task.status not in('hoan_thanh','qua_han','giao_dau_ben','nhan_tram_sac')
          and (live_task.status not in('giao_tram_sac','doi_sac') or station_vehicle_disposition(live_task.id)->>'decision'<>'return')))), '[]') into result
    from plan_route_ends e join resolved_shift_overnight_ends(c.id,p.id) n on n.config_id=c.id and n.route_code=e.route_code and n.route_end_key=e.route_end_key
    join charging_stations old_s on old_s.id=e.charging_station_id join charging_stations new_s on new_s.id=n.charging_station_id
    left join depots old_d on old_d.id=e.overnight_depot_id join depots new_d on new_d.id=n.overnight_depot_id
    where e.daily_plan_id=p.id and (e.overnight_depot_id is distinct from n.overnight_depot_id or e.charging_station_id<>n.charging_station_id or e.outbound_km is distinct from n.outbound_km or e.return_km is distinct from n.return_km);
  if p_preview then return jsonb_build_object('token',fingerprint,'planName',c.name,'changes',result,'newShift',false,
    'canApply',readiness,'stationDecisions',decisions,'missingPairs',missing_pairs,'unknownCount',unknown_count); end if;
  if unknown_count>0 then raise exception 'PLAN_DISPOSITION_REQUIRED'; end if;
  if jsonb_array_length(missing_pairs)>0 then raise exception 'PLAN_TRANSFER_DISTANCE_REQUIRED'; end if;
  if (not created_shift and p_token is distinct from fingerprint)
    or (created_shift and p_token is distinct from c.id::text) then raise exception 'PLAN_PREVIEW_CHANGED'; end if;
  for candidate in
    select task.id,n.charging_station_id,n.outbound_km,n.return_km,n.mobilization_minutes,n.buffer_minutes,
      s.earliest_departure_at,vt.charge_minutes,ns.name new_name,os.name old_name,n.overnight_depot_id,nd.name new_depot_name,n.route_code,n.route_end_key,(e.metadata->>'baseline_config_id')::uuid baseline_config_id
    from dispatch_tasks task join daily_vehicle_schedules s on s.id=task.daily_vehicle_schedule_id
    join plan_route_ends e on e.id=s.plan_route_end_id
    join resolved_shift_overnight_ends(c.id,p.id) n on n.config_id=c.id and n.route_code=e.route_code and n.route_end_key=e.route_end_key
    join charging_stations ns on ns.id=n.charging_station_id join charging_stations os on os.id=task.to_station_id
    join depots nd on nd.id=n.overnight_depot_id
    join vehicles v on v.id=task.vehicle_id left join vehicle_types vt on vt.code=v.vehicle_type_code
    where task.daily_plan_id=p.id and task.task_type='di_chuyen' and task.status not in('hoan_thanh','qua_han','giao_dau_ben','nhan_tram_sac')
    order by task.id
  loop
    select * into t from dispatch_tasks where id=candidate.id;
    retained_same_route:=false;
    if candidate.baseline_config_id is not null and t.from_depot_id is distinct from candidate.overnight_depot_id then
      task_end:=resolved_depot_scenario_end(c.id,candidate.route_code,candidate.route_end_key,t.from_depot_id,candidate.baseline_config_id);
      candidate.overnight_depot_id:=t.from_depot_id; candidate.outbound_km:=task_end.outbound_km; candidate.return_km:=task_end.return_km; candidate.mobilization_minutes:=task_end.mobilization_minutes;
      select name into candidate.new_depot_name from depots where id=t.from_depot_id;
      retained_same_route:=t.to_station_id=candidate.charging_station_id;
      if retained_same_route then candidate.outbound_km:=(t.routing->>'outbound_km')::numeric; candidate.return_km:=(t.routing->>'return_km')::numeric; candidate.mobilization_minutes:=coalesce((t.routing->>'travel_minutes')::integer,candidate.mobilization_minutes); end if;
    end if;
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
    r:=r||depot_scenario_distance_provenance(c.id,original_end.route_code,original_end.route_end_key,candidate.overnight_depot_id,candidate.baseline_config_id);
    if retained_same_route then r:=r||jsonb_build_object('outbound_source',t.routing->'outbound_source','return_source',t.routing->'return_source','outbound_evidence',t.routing->'outbound_evidence','return_evidence',t.routing->'return_evidence'); end if;
    if baseline_revision and t.status='chua_sac' then
      r:=r||jsonb_build_object('depot_name',candidate.new_depot_name);
    end if;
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
      where task_id=t.id and state='active' and to_id<>new_destination;
    end if;
    update dispatch_tasks set from_depot_id=case when baseline_revision and t.status='chua_sac' then candidate.overnight_depot_id else from_depot_id end,
      to_station_id=new_destination,routing=r,priority_lct_at=candidate.earliest_departure_at
      -make_interval(mins=>coalesce(candidate.charge_minutes,0)+candidate.mobilization_minutes+candidate.buffer_minutes),
      eta_at=case when t.status='nhan_xe_dau_ben' then changed_at+make_interval(mins=>case when t.routing ? 'origin_station_id' then (r->>'transfer_minutes')::integer else candidate.mobilization_minutes end) else eta_at end,
      updated_at=changed_at where id=t.id;
    affected:=affected+1;
  end loop;
  update plan_route_ends e set overnight_depot_id=n.overnight_depot_id,route_name=n.route_name,route_end_name=n.route_end_name,
    charging_station_id=n.charging_station_id,planned_vehicle_count=n.planned_vehicle_count,
    mobilization_minutes=n.mobilization_minutes,buffer_minutes=n.buffer_minutes,outbound_km=n.outbound_km,return_km=n.return_km,
    metadata=e.metadata||jsonb_build_object('overnight_config_id',c.id,'overnight_config_version',c.scenario_revision,
      'distance_provenance',shift_scenario_distance_provenance(c.id,p.id,n.route_code,n.route_end_key))
  from resolved_shift_overnight_ends(c.id,p.id) n where e.daily_plan_id=p.id and n.config_id=c.id and e.route_code=n.route_code and e.route_end_key=n.route_end_key;
  insert into plan_route_ends(daily_plan_id,route_code,route_name,route_end_name,route_end_key,overnight_depot_id,charging_station_id,
    planned_vehicle_count,mobilization_minutes,buffer_minutes,outbound_km,return_km,metadata)
  select p.id,n.route_code,n.route_name,n.route_end_name,n.route_end_key,n.overnight_depot_id,n.charging_station_id,
    n.planned_vehicle_count,n.mobilization_minutes,n.buffer_minutes,n.outbound_km,n.return_km,
    jsonb_build_object('overnight_config_id',c.id,'overnight_config_version',c.scenario_revision,
      'distance_provenance',shift_scenario_distance_provenance(c.id,p.id,n.route_code,n.route_end_key))
  from resolved_shift_overnight_ends(c.id,p.id) n where n.config_id=c.id and not exists(select 1 from plan_route_ends e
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



create or replace function public.refresh_shift_baseline(p_actor uuid,p_baseline uuid,p_service_date date,p_preview boolean,p_token text default null)
returns jsonb language plpgsql security definer set search_path=public as $$
declare p daily_plans; c overnight_plan_configs; changed_at timestamptz:=clock_timestamp(); changes jsonb; missing_pairs jsonb; fingerprint text; retained jsonb; affected integer:=0; candidate record; r jsonb;
begin
  if not exists(select 1 from profiles where id=p_actor and role='admin' and is_active) then raise exception 'PLAN_FORBIDDEN'; end if;
  perform pg_advisory_xact_lock(hashtextextended('overnight-scenarios',90));
  perform pg_advisory_xact_lock(hashtextextended(p_service_date::text,91));
  select c1.* into c from overnight_plan_configs c1 join operating_scenarios s on s.id=c1.scenario_id where s.number=1 and s.current_config_id=p_baseline and c1.id=p_baseline;
  if not found then raise exception 'SCENARIO_VERSION_CHANGED'; end if;
  if c.effective_from>p_service_date then raise exception 'PLAN_NOT_EFFECTIVE'; end if;
  select * into p from daily_plans where service_date=p_service_date for update;
  if not found then raise exception 'BASELINE_SHIFT_REQUIRED'; end if;
  if p.status='superseded' then raise exception 'PLAN_SHIFT_CLOSED'; end if;
  perform 1 from dispatch_tasks where daily_plan_id=p.id order by id for update;
  perform 1 from plan_route_ends where daily_plan_id=p.id order by id for update;
  perform 1 from depots order by id for share;
  perform 1 from charging_stations order by id for share;
  perform 1 from road_distance_estimates order by from_kind,from_id,to_kind,to_id for share;
  if exists(select 1 from plan_route_ends e join daily_vehicle_schedules s on s.plan_route_end_id=e.id left join overnight_plan_config_ends b
    on b.config_id=c.id and b.route_code=e.route_code and b.route_end_key=e.route_end_key where e.daily_plan_id=p.id and b.id is null) then raise exception 'PLAN_MISSING_ENDS'; end if;
  select coalesce(jsonb_agg(jsonb_build_object('taskId',t.id,'plate',(select license_plate from vehicles where id=t.vehicle_id),'routeCode',e.route_code,'depot',(select name from depots where id=t.from_depot_id),'status',t.status) order by t.id),'[]') into retained from plan_route_ends e join overnight_plan_config_ends b
    on b.config_id=c.id and b.route_code=e.route_code and b.route_end_key=e.route_end_key
    join daily_vehicle_schedules s on s.plan_route_end_id=e.id join dispatch_tasks t on t.daily_vehicle_schedule_id=s.id
    where e.daily_plan_id=p.id and e.overnight_depot_id is distinct from b.overnight_depot_id and
      (t.status not in('chua_sac','qua_han') or exists(select 1 from dispatch_trips trip where trip.task_id=t.id and trip.state<>'cancelled'));
  if exists(select 1 from overnight_plan_config_ends b join depots d on d.id=b.overnight_depot_id where b.config_id=c.id and not d.is_active) then raise exception 'PLAN_INACTIVE_LOCATION'; end if;
  with pairs as (
    select 'depot' fk,n.overnight_depot_id fi,'station' tk,n.charging_station_id ti from resolved_shift_overnight_ends(p.operating_config_id,p.id,c.id) n where n.outbound_km is null
    union select 'station',n.charging_station_id,'depot',n.overnight_depot_id from resolved_shift_overnight_ends(p.operating_config_id,p.id,c.id) n where n.return_km is null
  ) select coalesce(jsonb_agg(jsonb_build_object('fromKind',fk,'fromId',fi,'toKind',tk,'toId',ti,
    'fromName',coalesce(d1.name,s1.name),'toName',coalesce(d2.name,s2.name),'fromLat',a.lat,'fromLng',a.lng,'toLat',b.lat,'toLng',b.lng) order by fk,fi,tk,ti),'[]') into missing_pairs
    from pairs left join lateral route_point(fk,fi) a on true left join lateral route_point(tk,ti) b on true left join depots d1 on fk='depot' and d1.id=fi left join charging_stations s1 on fk='station' and s1.id=fi left join depots d2 on tk='depot' and d2.id=ti left join charging_stations s2 on tk='station' and s2.id=ti;
  select coalesce(jsonb_agg(jsonb_build_object('routeCode',e.route_code,'routeEnd',e.route_end_name,'fromDepot',d.name,'toDepot',nd.name,
    'fromStation',s.name,'toStation',s.name,'outboundKm',n.outbound_km,'returnKm',n.return_km,
    'vehicles',(select count(*) from daily_vehicle_schedules vs join dispatch_tasks t on t.daily_vehicle_schedule_id=vs.id where vs.plan_route_end_id=e.id and t.status in('chua_sac','qua_han') and not exists(select 1 from dispatch_trips trip where trip.task_id=t.id and trip.state<>'cancelled'))) order by e.route_code,e.route_end_key),'[]') into changes
    from plan_route_ends e join resolved_shift_overnight_ends(p.operating_config_id,p.id,c.id) n on n.route_code=e.route_code and n.route_end_key=e.route_end_key
    join depots d on d.id=e.overnight_depot_id join depots nd on nd.id=n.overnight_depot_id join charging_stations s on s.id=e.charging_station_id
    where e.daily_plan_id=p.id and e.overnight_depot_id is distinct from n.overnight_depot_id;
  select md5(jsonb_build_object('plan',to_jsonb(p),'baseline',c.id,'changes',changes,'missing',missing_pairs,
    'tasks',(select jsonb_agg(to_jsonb(t) order by id) from dispatch_tasks t where daily_plan_id=p.id),
    'ends',(select jsonb_agg(to_jsonb(n) order by id) from resolved_shift_overnight_ends(p.operating_config_id,p.id,c.id) n))::text) into fingerprint;
  if p_preview then return jsonb_build_object('baseline',true,'token',fingerprint,'planName','Bãi gốc PA1 v'||c.scenario_revision,'changes',changes,
    'retainedTasks',retained,'newShift',false,'canApply',jsonb_array_length(missing_pairs)=0,'missingPairs',missing_pairs,'stationDecisions','[]'::jsonb,'unknownCount',0); end if;
  if p_token is distinct from fingerprint then raise exception 'PLAN_PREVIEW_CHANGED'; end if;
  if jsonb_array_length(missing_pairs)>0 then raise exception 'PLAN_TRANSFER_DISTANCE_REQUIRED'; end if;
  if not exists(select 1 from plan_route_ends where daily_plan_id=p.id and coalesce(metadata->>'baseline_config_id','')<>c.id::text) and jsonb_array_length(changes)=0 then return jsonb_build_object('applied',true,'affected',0,'baseline',true); end if;
  for candidate in select e.id shift_end_id,n.*,d.name depot_name from plan_route_ends e join resolved_shift_overnight_ends(p.operating_config_id,p.id,c.id) n
    on n.route_code=e.route_code and n.route_end_key=e.route_end_key join depots d on d.id=n.overnight_depot_id
    where e.daily_plan_id=p.id and e.overnight_depot_id is distinct from n.overnight_depot_id
  loop
    r:=shift_scenario_distance_provenance(p.operating_config_id,p.id,candidate.route_code,candidate.route_end_key,c.id);
    update dispatch_tasks t set from_depot_id=candidate.overnight_depot_id,
      routing=t.routing||r||jsonb_build_object('baseline_config_id',c.id,'depot_name',candidate.depot_name,'outbound_km',candidate.outbound_km,
        'return_km',candidate.return_km,'travel_minutes',candidate.mobilization_minutes,'baseline_changed_at',changed_at),
      priority_lct_at=s.earliest_departure_at-make_interval(mins=>coalesce(vt.charge_minutes,0)+candidate.mobilization_minutes+candidate.buffer_minutes),updated_at=changed_at
      from daily_vehicle_schedules s,vehicles v left join vehicle_types vt on vt.code=v.vehicle_type_code
      where t.daily_vehicle_schedule_id=s.id and s.plan_route_end_id=candidate.shift_end_id and t.vehicle_id=v.id and t.status in('chua_sac','qua_han') and not exists(select 1 from dispatch_trips trip where trip.task_id=t.id and trip.state<>'cancelled');
    get diagnostics affected = row_count;
    update daily_vehicle_schedules s set lct_at=s.earliest_departure_at-make_interval(mins=>coalesce(vt.charge_minutes,0)+candidate.mobilization_minutes+candidate.buffer_minutes)
      from vehicles v left join vehicle_types vt on vt.code=v.vehicle_type_code where s.plan_route_end_id=candidate.shift_end_id and s.vehicle_id=v.id;
    update plan_route_ends set overnight_depot_id=candidate.overnight_depot_id,outbound_km=candidate.outbound_km,return_km=candidate.return_km,
      mobilization_minutes=candidate.mobilization_minutes where id=candidate.shift_end_id;
  end loop;
  update plan_route_ends set metadata=metadata||jsonb_build_object('baseline_config_id',c.id,'baseline_revision',c.scenario_revision,'baseline_changed_at',changed_at) where daily_plan_id=p.id;
  update daily_plans set version=version+1,updated_at=changed_at where id=p.id returning * into p;
  insert into daily_plan_versions(daily_plan_id,version,imported_by,source_name,payload) values(p.id,p.version,p_actor,p.source_name,
    jsonb_build_object('action','refresh_shift_baseline','baseline_config_id',c.id,'station_config_id',p.operating_config_id,'retainedTasks',retained,'changes',changes));
  insert into audit_logs(actor_profile_id,entity_type,entity_id,action,after_data) values(p_actor,'daily_plan',p.id,'refresh_shift_baseline',
    jsonb_build_object('baseline_config_id',c.id,'station_config_id',p.operating_config_id,'retainedTasks',retained,'changes',changes));
  insert into vehicle_shift_feed_updates(daily_plan_id) values(p.id) on conflict(daily_plan_id) do update set changed_at=clock_timestamp();
  return jsonb_build_object('applied',true,'baseline',true,'changes',changes,'retainedTasks',retained,'affectedEnds',jsonb_array_length(changes));
end $$;

revoke all on function public.resolved_shift_overnight_ends(uuid,uuid,uuid),public.shift_scenario_distance_provenance(uuid,uuid,text,text,uuid),public.refresh_shift_baseline(uuid,uuid,date,boolean,text) from public,anon,authenticated;
revoke all on function public.resolved_depot_scenario_end(uuid,text,text,uuid,uuid),public.depot_scenario_distance_provenance(uuid,text,text,uuid,uuid) from public,anon,authenticated;
grant execute on function public.resolved_depot_scenario_end(uuid,text,text,uuid,uuid),public.depot_scenario_distance_provenance(uuid,text,text,uuid,uuid) to service_role;
grant execute on function public.resolved_shift_overnight_ends(uuid,uuid,uuid),public.shift_scenario_distance_provenance(uuid,uuid,text,text,uuid),public.refresh_shift_baseline(uuid,uuid,date,boolean,text) to service_role;
notify pgrst,'reload schema';
commit;
