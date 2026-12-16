-- Run after 202612080001. No objects or historical photos are deleted.
create or replace function public.drive_photo_pipeline_ready()
returns boolean language sql as $$ select true $$;
revoke all on function public.drive_photo_pipeline_ready() from public, anon, authenticated;
grant execute on function public.drive_photo_pipeline_ready() to service_role;

-- Only the trusted server can submit Drive metadata, after successful upload.
create or replace function public.commit_drive_task_proof(
  p_actor_id uuid, p_task_id uuid, p_expected_status public.dispatch_task_status,
  p_next_status public.dispatch_task_status, p_latitude numeric, p_longitude numeric,
  p_accuracy_m numeric, p_photos jsonb
) returns public.task_events
language plpgsql security definer set search_path = public as $$
declare task public.dispatch_tasks; event public.task_events; photo jsonb;
begin
  if not exists(select 1 from public.profiles where id=p_actor_id and role='lai_xe' and is_active) then raise exception 'TASK_ACTION_FORBIDDEN'; end if;
  if jsonb_typeof(p_photos) is distinct from 'array' or jsonb_array_length(p_photos) not between 1 and 5 then raise exception 'PHOTO_REQUIRED'; end if;
  perform set_config('request.jwt.claim.sub',p_actor_id::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',p_actor_id,'role','authenticated')::text,true);
  -- Serialize receives by the same driver, including receives of different cars.
  perform pg_advisory_xact_lock(hashtextextended(p_actor_id::text,0));
  select * into task from public.dispatch_tasks where id=p_task_id for update;
  if task.id is null or task.status is distinct from p_expected_status then raise exception 'TASK_INVALID_TRANSITION'; end if;
  if not exists(select 1 from public.work_sessions where profile_id=p_actor_id and checked_out_at is null) then raise exception 'ATTENDANCE_REQUIRED'; end if;
  if task.status='chua_sac' and task.assigned_profile_id is null then perform public.claim_dispatch_task(p_task_id); end if;
  event := public.transition_dispatch_task(p_task_id,p_next_status,p_latitude,p_longitude,p_accuracy_m,null);
  for photo in select value from jsonb_array_elements(p_photos) loop
    if coalesce(photo->>'id','')='' or coalesce((photo->>'size')::integer,0) not between 1 and 200000 or coalesce(photo->>'mimeType','') not in ('image/webp','image/jpeg') then raise exception 'INVALID_PHOTO'; end if;
    insert into public.task_event_photos(task_event_id,storage_path,storage_provider,drive_file_id,drive_folder_path,drive_synced_at,mime_type,bytes,captured_at,latitude,longitude)
    values(event.id,'drive://'||(photo->>'id'),'google_drive',photo->>'id',photo->>'folderPath',now(),photo->>'mimeType',(photo->>'size')::integer,now(),p_latitude,p_longitude);
  end loop;
  return event;
end $$;
revoke all on function public.commit_drive_task_proof(uuid,uuid,public.dispatch_task_status,public.dispatch_task_status,numeric,numeric,numeric,jsonb) from public, anon, authenticated;
grant execute on function public.commit_drive_task_proof(uuid,uuid,public.dispatch_task_status,public.dispatch_task_status,numeric,numeric,numeric,jsonb) to service_role;
