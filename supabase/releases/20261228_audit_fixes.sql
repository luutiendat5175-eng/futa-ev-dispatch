-- Apply once before deploying the web release. No operational rows are changed.
begin;
create temporary table audit_release_before on commit drop as select (select md5(coalesce(string_agg(to_jsonb(t)::text,'' order by id),'')) from public.dispatch_trips t) trips,(select md5(coalesce(string_agg(to_jsonb(t)::text,'' order by id),'')) from public.dispatch_tasks t) tasks;

-- 202612280001_audit_security_boundaries.sql
-- Security and consistency fixes only. No task, trip or approved km is rewritten.

create or replace function public.current_role()
returns public.app_role language sql stable security definer set search_path=public as $$
  select role from public.profiles where id=auth.uid() and is_active
$$;
create or replace function public.replace_route_roster(
  p_daily_plan_id uuid, p_route_code text, p_schedules jsonb
) returns integer language plpgsql security definer set search_path = public as $$
declare generated_count integer;
begin
  if auth.uid() is null or not exists(select 1 from public.profiles where id=auth.uid() and is_active and role in ('admin','dieu_do')) then raise exception 'IMPORT_FORBIDDEN'; end if;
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
  if auth.uid() is null or not exists(select 1 from public.profiles where id=auth.uid() and is_active and role in ('admin','dieu_do')) then raise exception 'IMPORT_FORBIDDEN'; end if;
  if jsonb_typeof(p_routes)<>'array' or jsonb_array_length(p_routes)=0 then raise exception 'EMPTY_BATCH'; end if;
  perform 1 from public.daily_plans where id=p_daily_plan_id for update;
  for item in select value from jsonb_array_elements(p_routes)
  loop
    generated:=public.replace_route_roster(p_daily_plan_id,item->>'routeCode',item->'schedules');
    results:=results||jsonb_build_array(jsonb_build_object('routeCode',item->>'routeCode','tasksGenerated',generated));
  end loop;
  return results;
end $$;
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
  if auth.uid() is null or coalesce(public.current_role()::text,'') not in ('admin', 'dieu_phoi') then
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
-- GPS is collected at check-in, not at every handover. NULL is not a fictitious position.
alter table public.task_photo_uploads alter column latitude drop not null, alter column longitude drop not null;
alter table public.task_events alter column latitude drop not null, alter column longitude drop not null;
alter table public.task_event_photos alter column latitude drop not null, alter column longitude drop not null;
create or replace function public.reserve_early_photo(p_actor_id uuid,p_task_id uuid,p_expected_status public.dispatch_task_status,p_photo_key text,p_latitude numeric,p_longitude numeric,p_accuracy_m numeric)
returns jsonb language plpgsql security definer set search_path=public as $$
declare upload public.task_photo_uploads; task public.dispatch_tasks;
begin
  if (p_latitude is null) <> (p_longitude is null) or abs(p_latitude)>90 or abs(p_longitude)>180 then raise exception 'INVALID_GPS'; end if;
  task:=public.assert_early_photo_access(p_actor_id,p_task_id,p_expected_status);
  insert into public.task_photo_uploads(actor_id,task_id,original_task_id,expected_status,task_version,photo_key,latitude,longitude,accuracy_m)
  values(p_actor_id,p_task_id,p_task_id,p_expected_status,task.updated_at,p_photo_key,p_latitude,p_longitude,p_accuracy_m)
  on conflict(actor_id,task_id,expected_status,task_version,photo_key) do nothing;
  select * into upload from public.task_photo_uploads where actor_id=p_actor_id and task_id=p_task_id and expected_status=p_expected_status and task_version=task.updated_at and photo_key=p_photo_key for update;
  if upload.state in ('uploaded','committed') then return jsonb_build_object('upload',to_jsonb(upload),'acquired',false,'plate',(select license_plate from public.vehicles where id=task.vehicle_id)); end if;
  if upload.lease_until>now() then return jsonb_build_object('upload',to_jsonb(upload),'acquired',false); end if;
  update public.task_photo_uploads set state='uploading',lease_token=gen_random_uuid(),lease_until=now()+interval '90 seconds' where id=upload.id returning * into upload;
  return jsonb_build_object('upload',to_jsonb(upload),'acquired',true,'plate',(select license_plate from public.vehicles where id=task.vehicle_id));
end $$;
-- Explicit grants matter: hosted defaults also grant anon/authenticated directly.
do $$ declare f record; begin
  for f in select p.oid::regprocedure signature,p.proname,p.prosrc from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.prosecdef loop
    execute format('revoke all on function %s from public,anon',f.signature);
    if f.proname not in ('current_role','is_admin','is_dispatch_manager','can_access_station','can_access_dispatch_task','replace_route_roster','replace_route_rosters_batch','rollback_dispatch_task','cancel_mistaken_receiving') then
      execute format('revoke all on function %s from authenticated',f.signature);
    end if;
    execute format('grant execute on function %s to service_role',f.signature);
  end loop;
end $$;
revoke all on function public.claim_dispatch_task(uuid),public.transition_dispatch_task(uuid,public.dispatch_task_status,numeric,numeric,numeric,text) from public,anon,authenticated;
grant execute on function public.current_role(),public.is_admin(),public.is_dispatch_manager(),public.can_access_station(uuid) to authenticated;
grant execute on function public.replace_route_roster(uuid,text,jsonb),public.replace_route_rosters_batch(uuid,jsonb),public.rollback_dispatch_task(uuid,public.dispatch_task_status,text),public.cancel_mistaken_receiving(uuid,timestamptz,text) to authenticated;

-- Storage object permissions mirror metadata ownership / assigned task station.
create or replace function public.can_read_task_evidence(p_path text)
returns boolean language sql stable security definer set search_path=public as $$
 select exists(select 1 from profiles where id=auth.uid() and is_active) and exists(
   select 1 from task_event_photos photo join task_events event on event.id=photo.task_event_id join dispatch_tasks task on task.id=event.task_id
   where photo.storage_path=p_path and (event.actor_profile_id=auth.uid() or public.current_role() in ('admin','dieu_do') or public.actor_can_access_plan_station(auth.uid(),task.daily_plan_id,task.to_station_id)))
$$;
create or replace function public.can_read_attendance_evidence(p_path text)
returns boolean language sql stable security definer set search_path=public as $$
 select exists(select 1 from profiles where id=auth.uid() and is_active) and exists(
  select 1 from work_session_photos photo join work_sessions session on session.id=photo.work_session_id
  where photo.storage_path=p_path and (session.profile_id=auth.uid() or public.current_role()='admin' or
   (public.current_role()='dieu_phoi' and exists(select 1 from plan_station_assignments target
      where target.daily_plan_id=session.daily_plan_id and target.profile_id=session.profile_id
      and public.actor_can_access_plan_station(auth.uid(),target.daily_plan_id,target.charging_station_id))) or
   (public.current_role()='dieu_phoi' and exists(select 1 from employee_station_base_assignments target
      where target.profile_id=session.profile_id and target.is_active
      and public.actor_can_access_plan_station(auth.uid(),session.daily_plan_id,target.charging_station_id)))))
$$;
revoke all on function public.can_read_task_evidence(text),public.can_read_attendance_evidence(text) from public,anon;
grant execute on function public.can_read_task_evidence(text),public.can_read_attendance_evidence(text) to authenticated,service_role;
drop policy if exists "authenticated upload task proof" on storage.objects;
drop policy if exists "authenticated upload attendance proof" on storage.objects;
drop policy if exists "staff read permitted task proof" on storage.objects;
create policy "staff read permitted task proof" on storage.objects for select to authenticated using(bucket_id='task-proof' and public.can_read_task_evidence(name));
drop policy if exists "staff read attendance proof" on storage.objects;
create policy "staff read attendance proof" on storage.objects for select to authenticated using(bucket_id='attendance-proof' and public.can_read_attendance_evidence(name));

-- One DB refresh per plan/minute even when many browsers request it together.
create table if not exists public.operational_alert_refreshes(plan_id uuid primary key references daily_plans(id) on delete cascade, refreshed_at timestamptz not null);
alter table public.operational_alert_refreshes enable row level security;
revoke all on public.operational_alert_refreshes from anon,authenticated;
grant all on public.operational_alert_refreshes to service_role;
create or replace function public.refresh_operational_alerts_throttled(p_daily_plan_id uuid)
returns integer language plpgsql security definer set search_path=public as $$
declare affected integer;
begin
 if not pg_try_advisory_xact_lock(hashtextextended('alerts:'||p_daily_plan_id::text,0)) then return 0; end if;
 if exists(select 1 from operational_alert_refreshes where plan_id=p_daily_plan_id and refreshed_at>clock_timestamp()-interval '55 seconds') then return 0; end if;
 affected:=public.refresh_operational_alerts(p_daily_plan_id);
 insert into operational_alert_refreshes values(p_daily_plan_id,clock_timestamp()) on conflict(plan_id) do update set refreshed_at=excluded.refreshed_at;
 return affected;
end $$;
revoke all on function public.refresh_operational_alerts_throttled(uuid) from public,anon,authenticated;
grant execute on function public.refresh_operational_alerts_throttled(uuid) to service_role;


-- 202612280002_atomic_attendance.sql
-- Upload first; change the session and attach all evidence in one transaction.

create table public.attendance_requests (
  id uuid primary key, actor_id uuid not null references public.profiles(id),
  action text not null check(action in ('in','out')), fingerprint text not null,
  expected_session_id uuid references public.work_sessions(id),
  daily_plan_id uuid references public.daily_plans(id),
  photos jsonb not null, latitude numeric, longitude numeric,
  result jsonb, created_at timestamptz not null default now(), committed_at timestamptz
);
alter table public.attendance_requests enable row level security;
revoke all on public.attendance_requests from anon,authenticated;
grant all on public.attendance_requests to service_role;

create function public.prepare_attendance_request(p_id uuid,p_actor uuid,p_action text,p_fingerprint text,p_plan uuid,p_photos jsonb,p_latitude numeric,p_longitude numeric,p_expected_session uuid)
returns public.attendance_requests language plpgsql security definer set search_path=public as $$
declare request public.attendance_requests; active_id uuid;
begin
  if not exists(select 1 from profiles where id=p_actor and is_active and role in ('admin','dieu_phoi','lai_xe')) then raise exception 'ATTENDANCE_FORBIDDEN'; end if;
  if p_action not in ('in','out') or coalesce(jsonb_array_length(p_photos),0) not between 1 and 5 then raise exception 'PHOTO_REQUIRED'; end if;
  if p_action='in' and (p_latitude is null or p_longitude is null or abs(p_latitude)>90 or abs(p_longitude)>180) then raise exception 'GPS_REQUIRED'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_actor::text,0));
  select * into request from attendance_requests where id=p_id for update;
  if found then
    if request.actor_id<>p_actor or request.fingerprint<>p_fingerprint or request.action<>p_action then raise exception 'IDEMPOTENCY_CONFLICT'; end if;
    return request;
  end if;
  select id into active_id from work_sessions where profile_id=p_actor and checked_out_at is null;
  if (p_action='in' and active_id is not null) or (p_action='out' and (active_id is null or active_id is distinct from p_expected_session)) then raise exception 'ATTENDANCE_CHANGED'; end if;
  if p_plan is not null and not exists(select 1 from daily_plans where id=p_plan and service_date=((clock_timestamp() at time zone 'Asia/Ho_Chi_Minh')-interval '8 hours')::date) then raise exception 'ATTENDANCE_PLAN_CHANGED'; end if;
  insert into attendance_requests(id,actor_id,action,fingerprint,expected_session_id,daily_plan_id,photos,latitude,longitude)
    values(p_id,p_actor,p_action,p_fingerprint,active_id,p_plan,p_photos,p_latitude,p_longitude) returning * into request;
  return request;
end $$;

create function public.commit_attendance_request(p_id uuid,p_actor uuid)
returns jsonb language plpgsql security definer set search_path=public as $$
declare request attendance_requests; session work_sessions; photo jsonb; v_result jsonb;
begin
  if not exists(select 1 from profiles where id=p_actor and is_active and role in ('admin','dieu_phoi','lai_xe')) then raise exception 'ATTENDANCE_FORBIDDEN'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_actor::text,0));
  select * into request from attendance_requests where id=p_id and actor_id=p_actor for update;
  if not found then raise exception 'ATTENDANCE_REQUEST_MISSING'; end if;
  if request.result is not null then return request.result; end if;
  if exists(select 1 from jsonb_array_elements(request.photos) p where not exists(
    select 1 from storage.objects o where o.bucket_id='attendance-proof' and o.name=p->>'path'
      and (o.metadata->>'size')::bigint=(p->>'bytes')::bigint and o.metadata->>'mimetype'=p->>'mime_type')) then raise exception 'PHOTO_NOT_READY'; end if;
  if request.action='in' then
    if exists(select 1 from work_sessions where profile_id=p_actor and checked_out_at is null) then raise exception 'ATTENDANCE_CHANGED'; end if;
    insert into work_sessions(profile_id,daily_plan_id,check_in_latitude,check_in_longitude)
      values(p_actor,request.daily_plan_id,request.latitude,request.longitude) returning * into session;
  else
    update work_sessions set checked_out_at=clock_timestamp(),check_out_latitude=request.latitude,check_out_longitude=request.longitude
      where id=request.expected_session_id and profile_id=p_actor and checked_out_at is null returning * into session;
    if not found then raise exception 'ATTENDANCE_CHANGED'; end if;
  end if;
  for photo in select value from jsonb_array_elements(request.photos) loop
    insert into work_session_photos(work_session_id,action,storage_path,mime_type,bytes,latitude,longitude)
      values(session.id,request.action,photo->>'path',photo->>'mime_type',(photo->>'bytes')::integer,request.latitude,request.longitude);
  end loop;
  v_result:=jsonb_build_object('session',to_jsonb(session),'photoCount',jsonb_array_length(request.photos));
  update attendance_requests set result=v_result,committed_at=clock_timestamp() where id=p_id;
  return v_result;
end $$;
revoke all on function public.prepare_attendance_request(uuid,uuid,text,text,uuid,jsonb,numeric,numeric,uuid),public.commit_attendance_request(uuid,uuid) from public,anon,authenticated;
grant execute on function public.prepare_attendance_request(uuid,uuid,text,text,uuid,jsonb,numeric,numeric,uuid),public.commit_attendance_request(uuid,uuid) to service_role;


-- 202612280003_scoped_map_events.sql

create index if not exists task_events_actor_transition_time_idx on public.task_events(actor_profile_id,occurred_at desc,id desc) where event_type='transition';
create or replace function public.map_latest_physical_event_ids(p_plan uuid,p_stations uuid[])
returns table(id uuid) language sql stable security definer set search_path=public as $$
 select latest.id from (
   select distinct on(event.actor_profile_id) event.id,event.actor_profile_id
   from task_events event join dispatch_tasks task on task.id=event.task_id
   where event.event_type='transition' and event.actor_profile_id is not null
     and task.to_station_id=any(p_stations)
     and (task.daily_plan_id=p_plan or (task.status in('nhan_xe_dau_ben','nhan_tram_sac') and task.assigned_profile_id=event.actor_profile_id))
   order by event.actor_profile_id,event.occurred_at desc,event.id desc
 ) latest
$$;
revoke all on function public.map_latest_physical_event_ids(uuid,uuid[]) from public,anon,authenticated;
grant execute on function public.map_latest_physical_event_ids(uuid,uuid[]) to service_role;

-- RLS and server routes must agree about station assignments.
create or replace function public.can_access_dispatch_task(p_task_id uuid)
returns boolean language sql stable security definer set search_path=public as $$
 select exists(select 1 from profiles where id=auth.uid() and is_active) and exists(
  select 1 from dispatch_tasks task where task.id=p_task_id and (
   public.current_role() in('admin','dieu_do') or task.assigned_profile_id=auth.uid()
   or public.actor_can_access_plan_station(auth.uid(),task.daily_plan_id,task.to_station_id)))
$$;
revoke all on function public.can_access_dispatch_task(uuid) from public,anon;
grant execute on function public.can_access_dispatch_task(uuid) to authenticated,service_role;
drop policy if exists "staff read permitted tasks" on public.dispatch_tasks;
create policy "staff read permitted tasks" on public.dispatch_tasks for select to authenticated using(public.can_access_dispatch_task(id));
drop policy if exists "staff read own events" on public.task_events;
create policy "staff read own events" on public.task_events for select to authenticated using(
 exists(select 1 from profiles where id=auth.uid() and is_active) and (actor_profile_id=auth.uid() or public.can_access_dispatch_task(task_id)));


-- 202612280004_attendance_read_scope.sql

create or replace function public.can_read_work_session(p_session uuid)
returns boolean language sql stable security definer set search_path=public as $$
 select exists(select 1 from profiles where id=auth.uid() and is_active) and exists(
 select 1 from work_sessions session where session.id=p_session and (
  session.profile_id=auth.uid() or public.current_role()='admin' or
  (public.current_role()='dieu_phoi' and (exists(select 1 from employee_station_base_assignments target
    where target.profile_id=session.profile_id and target.is_active
    and public.actor_can_access_plan_station(auth.uid(),session.daily_plan_id,target.charging_station_id))
   or exists(select 1 from plan_station_assignments target where target.profile_id=session.profile_id and target.daily_plan_id=session.daily_plan_id
    and public.actor_can_access_plan_station(auth.uid(),session.daily_plan_id,target.charging_station_id))))))
$$;
revoke all on function public.can_read_work_session(uuid) from public,anon;
grant execute on function public.can_read_work_session(uuid) to authenticated,service_role;
drop policy if exists "staff read work sessions" on public.work_sessions;
create policy "staff read work sessions" on public.work_sessions for select to authenticated using(public.can_read_work_session(id));
drop policy if exists "staff read attendance photos" on public.work_session_photos;
create policy "staff read attendance photos" on public.work_session_photos for select to authenticated using(public.can_read_work_session(work_session_id));


-- 202612280005_history_query_scope.sql

create index if not exists task_events_time_id_idx on public.task_events(occurred_at desc,id desc);
create or replace function public.read_task_history_page(p_actor uuid,p_search text,p_station uuid,p_from timestamptz,p_to timestamptz,p_before_time timestamptz,p_before_id uuid,p_limit integer)
returns table(record jsonb) language sql stable security definer set search_path=public as $$
 select to_jsonb(event)||jsonb_build_object('profiles',jsonb_build_object('full_name',person.full_name,'employee_code',person.employee_code),
  'dispatch_tasks',jsonb_build_object('daily_plan_id',task.daily_plan_id,'status',task.status,'updated_at',task.updated_at,
   'daily_plans',jsonb_build_object('service_date',plan.service_date),'vehicles',jsonb_build_object('license_plate',bus.license_plate),
   'to_station_id',effective.station,'from_depot_id',coalesce((event.metadata->'route_snapshot'->>'depot_id')::uuid,task.from_depot_id),
   'charging_stations',jsonb_build_object('name',coalesce(event.metadata->'route_snapshot'->>'station_name',station.name)),
   'depots',jsonb_build_object('name',coalesce(event.metadata->'route_snapshot'->>'depot_name',depot.name)),
   'daily_vehicle_schedules',jsonb_build_object('plan_route_ends',jsonb_build_object('route_code',effective.route))))
 from task_events event join dispatch_tasks task on task.id=event.task_id
 join profiles actor on actor.id=p_actor and actor.is_active
 left join profiles person on person.id=event.actor_profile_id
 left join vehicles bus on bus.id=task.vehicle_id left join charging_stations station on station.id=task.to_station_id
 left join depots depot on depot.id=task.from_depot_id left join daily_plans plan on plan.id=task.daily_plan_id
 left join daily_vehicle_schedules schedule on schedule.id=task.daily_vehicle_schedule_id
 left join plan_route_ends endpoint on endpoint.id=schedule.plan_route_end_id
 cross join lateral(select coalesce((event.metadata->'route_snapshot'->>'station_id')::uuid,task.to_station_id) station,
  coalesce(event.metadata->'route_snapshot'->>'route_code',endpoint.route_code) route) effective
 where (actor.role in('admin','dieu_do') or event.actor_profile_id=p_actor or public.actor_can_access_plan_station(p_actor,task.daily_plan_id,effective.station))
 and (p_station is null or effective.station=p_station)
 and (p_from is null or event.occurred_at>=p_from) and (p_to is null or event.occurred_at<p_to)
 and (p_before_time is null or (event.occurred_at,event.id)<(p_before_time,p_before_id))
 and (nullif(p_search,'') is null or position(lower(p_search) in lower(concat_ws(' ',bus.license_plate,effective.route,person.full_name,person.employee_code)))>0)
 order by event.occurred_at desc,event.id desc limit greatest(1,least(coalesce(p_limit,1000),1000))
$$;
revoke all on function public.read_task_history_page(uuid,text,uuid,timestamptz,timestamptz,timestamptz,uuid,integer) from public,anon,authenticated;
grant execute on function public.read_task_history_page(uuid,text,uuid,timestamptz,timestamptz,timestamptz,uuid,integer) to service_role;

do $$ begin
 if (select md5(coalesce(string_agg(to_jsonb(t)::text,'' order by id),'')) from public.dispatch_trips t)<>(select trips from audit_release_before) or (select md5(coalesce(string_agg(to_jsonb(t)::text,'' order by id),'')) from public.dispatch_tasks t)<>(select tasks from audit_release_before) then
  raise exception 'Operational data changed during deployment; transaction rolled back. Recheck before retrying.';
 end if;
end $$;
select '20261228_audit_fixes' as release,'OK' as status,(select count(*) from public.dispatch_trips) trips_unchanged,(select count(*) from public.dispatch_tasks) tasks_unchanged;
notify pgrst,'reload schema';
commit;
