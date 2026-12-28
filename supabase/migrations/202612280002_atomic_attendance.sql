-- Upload first; change the session and attach all evidence in one transaction.
begin;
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
commit;
