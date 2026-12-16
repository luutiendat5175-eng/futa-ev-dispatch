-- Run after 202612160002. No photo files, tasks or history are deleted.
-- One preparation at a time per driver, shared across devices/tabs.
create table if not exists public.task_photo_operations (
  id uuid primary key default gen_random_uuid(),
  actor_id uuid not null references public.profiles(id),
  task_id uuid references public.dispatch_tasks(id) on delete set null,
  expected_status public.dispatch_task_status not null,
  task_version timestamptz not null,
  state text not null default 'open' check(state in ('open','confirmed','cancelled')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists task_photo_operations_one_open_idx on public.task_photo_operations(actor_id) where state='open';
alter table public.task_photo_operations enable row level security;
revoke all on public.task_photo_operations from anon,authenticated;
grant all on public.task_photo_operations to service_role;
alter table public.task_photo_uploads add column if not exists operation_id uuid references public.task_photo_operations(id);

create or replace function public.get_open_photo_operation(p_actor_id uuid)
returns jsonb language plpgsql security definer set search_path=public as $$
declare op public.task_photo_operations; task public.dispatch_tasks;
begin
  if not exists(select 1 from public.profiles where id=p_actor_id and role='lai_xe' and is_active) then raise exception 'TASK_ACTION_FORBIDDEN'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_actor_id::text,0));
  select * into op from public.task_photo_operations where actor_id=p_actor_id and state='open' for update;
  if not found then return null; end if;
  select * into task from public.dispatch_tasks where id=op.task_id;
  if task.id is null or task.status<>op.expected_status or task.updated_at is distinct from op.task_version then
    update public.task_photo_operations set state='cancelled',updated_at=now() where id=op.id;
    return null;
  end if;
  return jsonb_build_object('id',op.id,'taskId',op.task_id,'expectedStatus',op.expected_status,'vehiclePlate',(select license_plate from public.vehicles where id=task.vehicle_id));
end $$;

create or replace function public.open_photo_operation(p_actor_id uuid,p_task_id uuid,p_expected_status public.dispatch_task_status)
returns jsonb language plpgsql security definer set search_path=public as $$
declare current_op jsonb; task public.dispatch_tasks; op public.task_photo_operations;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_actor_id::text,0));
  current_op:=public.get_open_photo_operation(p_actor_id);
  if current_op is not null then
    if (current_op->>'taskId')::uuid=p_task_id and current_op->>'expectedStatus'=p_expected_status::text then return current_op; end if;
    raise exception 'PHOTO_OPERATION_PENDING';
  end if;
  task:=public.assert_early_photo_access(p_actor_id,p_task_id,p_expected_status);
  insert into public.task_photo_operations(actor_id,task_id,expected_status,task_version)
  values(p_actor_id,p_task_id,p_expected_status,task.updated_at) returning * into op;
  return jsonb_build_object('id',op.id,'taskId',op.task_id,'expectedStatus',op.expected_status,'vehiclePlate',(select license_plate from public.vehicles where id=task.vehicle_id));
end $$;

create or replace function public.cancel_photo_operation(p_actor_id uuid,p_operation_id uuid)
returns jsonb language plpgsql security definer set search_path=public as $$
declare op public.task_photo_operations;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_actor_id::text,0));
  select * into op from public.task_photo_operations where id=p_operation_id and actor_id=p_actor_id for update;
  if not found then raise exception 'TASK_ACTION_FORBIDDEN'; end if;
  if op.state='open' then update public.task_photo_operations set state='cancelled',updated_at=now() where id=op.id returning * into op; end if;
  -- If confirm won the race, report confirmed, never pretend it was cancelled.
  return jsonb_build_object('state',op.state);
end $$;

create or replace function public.reserve_operation_photo(p_actor_id uuid,p_task_id uuid,p_operation_id uuid,p_expected_status public.dispatch_task_status,p_photo_key text,p_latitude numeric,p_longitude numeric,p_accuracy_m numeric)
returns jsonb language plpgsql security definer set search_path=public as $$
declare op public.task_photo_operations; result jsonb;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_actor_id::text,0));
  select * into op from public.task_photo_operations where id=p_operation_id and actor_id=p_actor_id and task_id=p_task_id for update;
  if not found or op.state<>'open' or op.expected_status<>p_expected_status then raise exception 'PHOTO_OPERATION_CLOSED'; end if;
  if not exists(select 1 from public.dispatch_tasks where id=p_task_id and updated_at=op.task_version and status=p_expected_status) then raise exception 'TASK_INVALID_TRANSITION'; end if;
  result:=public.reserve_early_photo(p_actor_id,p_task_id,p_expected_status,p_photo_key,p_latitude,p_longitude,p_accuracy_m);
  update public.task_photo_uploads set operation_id=p_operation_id where id=(result->'upload'->>'id')::uuid;
  return result;
end $$;

create or replace function public.commit_operation_task_proof(p_actor_id uuid,p_task_id uuid,p_operation_id uuid,p_request_id uuid,p_expected_status public.dispatch_task_status,p_next_status public.dispatch_task_status,p_upload_ids uuid[])
returns jsonb language plpgsql security definer set search_path=public as $$
declare op public.task_photo_operations; result jsonb;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text,1));
  perform pg_advisory_xact_lock(hashtextextended(p_actor_id::text,0));
  select * into op from public.task_photo_operations where id=p_operation_id and actor_id=p_actor_id and task_id=p_task_id for update;
  if not found or op.state='cancelled' or op.expected_status<>p_expected_status then raise exception 'PHOTO_OPERATION_CLOSED'; end if;
  if exists(select 1 from unnest(p_upload_ids) item left join public.task_photo_uploads photo on photo.id=item where photo.id is null or photo.operation_id is distinct from p_operation_id) then raise exception 'PHOTO_NOT_READY'; end if;
  result:=public.commit_early_task_proof(p_actor_id,p_task_id,p_request_id,p_expected_status,p_next_status,p_upload_ids);
  update public.task_photo_operations set state='confirmed',updated_at=now() where id=op.id;
  return result;
end $$;

revoke all on function public.get_open_photo_operation(uuid) from public,anon,authenticated;
revoke all on function public.open_photo_operation(uuid,uuid,public.dispatch_task_status) from public,anon,authenticated;
revoke all on function public.cancel_photo_operation(uuid,uuid) from public,anon,authenticated;
revoke all on function public.reserve_operation_photo(uuid,uuid,uuid,public.dispatch_task_status,text,numeric,numeric,numeric) from public,anon,authenticated;
revoke all on function public.commit_operation_task_proof(uuid,uuid,uuid,uuid,public.dispatch_task_status,public.dispatch_task_status,uuid[]) from public,anon,authenticated;
grant execute on function public.get_open_photo_operation(uuid) to service_role;
grant execute on function public.open_photo_operation(uuid,uuid,public.dispatch_task_status) to service_role;
grant execute on function public.cancel_photo_operation(uuid,uuid) to service_role;
grant execute on function public.reserve_operation_photo(uuid,uuid,uuid,public.dispatch_task_status,text,numeric,numeric,numeric) to service_role;
grant execute on function public.commit_operation_task_proof(uuid,uuid,uuid,uuid,public.dispatch_task_status,public.dispatch_task_status,uuid[]) to service_role;
