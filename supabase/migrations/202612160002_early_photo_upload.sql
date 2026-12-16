-- Apply after 202612160001. Keeps all existing evidence; no Storage files deleted.
create table if not exists public.task_photo_uploads (
  id uuid primary key default gen_random_uuid(),
  actor_id uuid not null references public.profiles(id),
  -- An untouched roster may still be deleted by admin after a draft upload.
  -- Keep the file registry and original task ID for reconciliation in that case.
  task_id uuid references public.dispatch_tasks(id) on delete set null,
  original_task_id uuid not null,
  expected_status public.dispatch_task_status not null,
  task_version timestamptz not null,
  photo_key text not null check (photo_key ~ '^[a-f0-9]{64}$'),
  state text not null default 'pending' check (state in ('pending','uploading','uploaded','committed')),
  lease_token uuid, lease_until timestamptz,
  drive_file_id text unique, folder_path text, mime_type text, bytes integer,
  latitude numeric not null, longitude numeric not null, accuracy_m numeric,
  task_event_id uuid references public.task_events(id),
  created_at timestamptz not null default now(), uploaded_at timestamptz,
  unique(actor_id,task_id,expected_status,task_version,photo_key),
  check (bytes is null or bytes between 1 and 200000)
);
create table if not exists public.task_proof_commits (
  request_id uuid primary key, actor_id uuid not null references public.profiles(id),
  task_id uuid not null references public.dispatch_tasks(id),
  expected_status public.dispatch_task_status not null, next_status public.dispatch_task_status not null,
  upload_ids uuid[] not null, task_event_id uuid not null references public.task_events(id),
  result jsonb not null, created_at timestamptz not null default now()
);
alter table public.task_photo_uploads enable row level security;
alter table public.task_proof_commits enable row level security;
revoke all on public.task_photo_uploads,public.task_proof_commits from anon,authenticated;
grant all on public.task_photo_uploads,public.task_proof_commits to service_role;
create index if not exists task_photo_uploads_pending_idx on public.task_photo_uploads(state,created_at) where state <> 'committed';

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
  return task;
end $$;

create or replace function public.reserve_early_photo(p_actor_id uuid,p_task_id uuid,p_expected_status public.dispatch_task_status,p_photo_key text,p_latitude numeric,p_longitude numeric,p_accuracy_m numeric)
returns jsonb language plpgsql security definer set search_path=public as $$
declare upload public.task_photo_uploads; task public.dispatch_tasks;
begin
  if p_latitude is null or p_longitude is null or abs(p_latitude)>90 or abs(p_longitude)>180 then raise exception 'GPS_REQUIRED'; end if;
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

create or replace function public.commit_early_task_proof(p_actor_id uuid,p_task_id uuid,p_request_id uuid,p_expected_status public.dispatch_task_status,p_next_status public.dispatch_task_status,p_upload_ids uuid[])
returns jsonb language plpgsql security definer set search_path=public as $$
declare prior public.task_proof_commits; task public.dispatch_tasks; photo public.task_photo_uploads;
  photos jsonb:='[]'; event public.task_events; ids uuid[]; count_photos integer:=0; result jsonb;
  latitude numeric; longitude numeric; accuracy numeric;
begin
  select array_agg(id order by id) into ids from unnest(p_upload_ids) id;
  if coalesce(cardinality(ids),0) not between 1 and 5 or cardinality(ids)<>(select count(distinct id) from unnest(ids) id) then raise exception 'PHOTO_REQUIRED'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text,1));
  select * into prior from public.task_proof_commits where request_id=p_request_id;
  if found then
    if prior.actor_id<>p_actor_id or prior.task_id<>p_task_id or prior.expected_status<>p_expected_status or prior.next_status<>p_next_status or prior.upload_ids<>ids then raise exception 'IDEMPOTENCY_CONFLICT'; end if;
    -- A deliberate rollback to the source state starts a new operation. Never
    -- let a cached receipt report the previous operation as newly completed.
    if exists(select 1 from public.dispatch_tasks where id=p_task_id and status=p_expected_status) then raise exception 'PHOTO_NOT_READY'; end if;
    return prior.result||jsonb_build_object('replayed',true);
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_actor_id::text,0));
  select * into task from public.dispatch_tasks where id=p_task_id for update;
  -- Also recover a confirmed operation if the browser lost its local request ID.
  select * into prior from public.task_proof_commits where actor_id=p_actor_id and task_id=p_task_id and expected_status=p_expected_status and next_status=p_next_status and upload_ids=ids limit 1;
  if found then
    if task.status=p_expected_status then raise exception 'PHOTO_NOT_READY'; end if;
    return prior.result||jsonb_build_object('replayed',true);
  end if;
  perform public.assert_early_photo_access(p_actor_id,p_task_id,p_expected_status);
  for photo in select * from public.task_photo_uploads where id=any(ids) order by id for update loop
    if photo.actor_id<>p_actor_id or photo.task_id<>p_task_id or photo.expected_status<>p_expected_status or photo.task_version is distinct from task.updated_at or photo.state<>'uploaded' or photo.drive_file_id is null then raise exception 'PHOTO_NOT_READY'; end if;
    count_photos:=count_photos+1;
    photos:=photos||jsonb_build_array(jsonb_build_object('id',photo.drive_file_id,'size',photo.bytes,'mimeType',photo.mime_type,'folderPath',photo.folder_path));
    latitude:=photo.latitude; longitude:=photo.longitude; accuracy:=photo.accuracy_m;
  end loop;
  if count_photos<>cardinality(ids) then raise exception 'PHOTO_NOT_READY'; end if;
  -- Existing function enforces the state machine and atomically inserts evidence.
  event:=public.commit_drive_task_proof(p_actor_id,p_task_id,p_expected_status,p_next_status,latitude,longitude,accuracy,photos);
  update public.task_photo_uploads set state='committed',task_event_id=event.id,lease_until=null,lease_token=null where id=any(ids);
  select * into task from public.dispatch_tasks where id=p_task_id;
  result:=jsonb_build_object('event',to_jsonb(event),'photoCount',count_photos,'task',jsonb_build_object('id',task.id,'status',task.status,'assigned_profile_id',task.assigned_profile_id,'updated_at',task.updated_at,'completed_at',task.completed_at));
  insert into public.task_proof_commits(request_id,actor_id,task_id,expected_status,next_status,upload_ids,task_event_id,result)
  values(p_request_id,p_actor_id,p_task_id,p_expected_status,p_next_status,ids,event.id,result);
  return result;
end $$;
revoke all on function public.assert_early_photo_access(uuid,uuid,public.dispatch_task_status) from public,anon,authenticated;
revoke all on function public.reserve_early_photo(uuid,uuid,public.dispatch_task_status,text,numeric,numeric,numeric) from public,anon,authenticated;
revoke all on function public.commit_early_task_proof(uuid,uuid,uuid,public.dispatch_task_status,public.dispatch_task_status,uuid[]) from public,anon,authenticated;
grant execute on function public.assert_early_photo_access(uuid,uuid,public.dispatch_task_status) to service_role;
grant execute on function public.reserve_early_photo(uuid,uuid,public.dispatch_task_status,text,numeric,numeric,numeric) to service_role;
grant execute on function public.commit_early_task_proof(uuid,uuid,uuid,public.dispatch_task_status,public.dispatch_task_status,uuid[]) to service_role;
