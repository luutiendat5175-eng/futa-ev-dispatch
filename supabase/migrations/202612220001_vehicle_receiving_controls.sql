begin;

create table public.vehicle_receiving_controls (
  daily_plan_id uuid not null references public.daily_plans(id) on delete cascade,
  vehicle_id uuid not null references public.vehicles(id) on delete cascade,
  locked boolean not null default false,
  note text not null default '' check (char_length(note) <= 500),
  updated_at timestamptz not null default clock_timestamp(),
  updated_by uuid references public.profiles(id) on delete set null,
  primary key (daily_plan_id, vehicle_id)
);

alter table public.vehicle_receiving_controls enable row level security;
revoke all on public.vehicle_receiving_controls from public, anon, authenticated;
grant select on public.vehicle_receiving_controls to service_role;

create function public.set_vehicle_receiving_control(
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
  if actor_role = 'dieu_phoi' and not exists (
    select 1 from public.employee_station_base_assignments
    where profile_id = p_actor_id and charging_station_id = task.to_station_id and is_active
  ) then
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

create function public.assert_vehicle_receiving_unlocked(p_plan_id uuid, p_vehicle_id uuid)
returns void language plpgsql security definer set search_path = public
as $$
begin
  if exists (
    select 1 from public.vehicle_receiving_controls
    where daily_plan_id = p_plan_id and vehicle_id = p_vehicle_id and locked
  ) then
    raise exception 'TASK_RECEIVING_LOCKED';
  end if;
end
$$;

create function public.enforce_vehicle_receiving_control()
returns trigger language plpgsql security definer set search_path = public
as $$
begin
  if new.task_type = 'di_chuyen' and new.vehicle_id is not null and new.daily_plan_id is not null
    and (
      (old.status = 'chua_sac' and new.status = 'nhan_xe_dau_ben')
      or (old.status in ('giao_tram_sac', 'doi_sac') and new.status = 'nhan_tram_sac')
      or (old.status = 'chua_sac' and new.status = 'chua_sac'
        and new.assigned_profile_id is not null and new.assigned_profile_id is distinct from old.assigned_profile_id)
    )
  then
    perform pg_advisory_xact_lock(hashtextextended(new.daily_plan_id::text || ':' || new.vehicle_id::text, 72));
    perform public.assert_vehicle_receiving_unlocked(new.daily_plan_id, new.vehicle_id);
  end if;
  return new;
end
$$;

create trigger check_vehicle_receiving_control
  before update of status, assigned_profile_id on public.dispatch_tasks
  for each row execute function public.enforce_vehicle_receiving_control();

alter table public.vehicle_shift_feed_updates add column receiving_controls_changed_at timestamptz;

create function public.notify_vehicle_receiving_control()
returns trigger language plpgsql security definer set search_path = public
as $$
begin
  insert into public.vehicle_shift_feed_updates(daily_plan_id, receiving_controls_changed_at)
    values(new.daily_plan_id, clock_timestamp())
    on conflict (daily_plan_id) do update
    set changed_at = clock_timestamp(), receiving_controls_changed_at = excluded.receiving_controls_changed_at;
  return null;
end
$$;

create trigger notify_vehicle_receiving_control
  after insert or update on public.vehicle_receiving_controls
  for each row execute function public.notify_vehicle_receiving_control();

revoke all on function public.set_vehicle_receiving_control(uuid, uuid, boolean, text, timestamptz),
  public.assert_vehicle_receiving_unlocked(uuid, uuid), public.enforce_vehicle_receiving_control(),
  public.notify_vehicle_receiving_control() from public, anon, authenticated;
grant execute on function public.set_vehicle_receiving_control(uuid, uuid, boolean, text, timestamptz) to service_role;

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
  if task.task_type='di_chuyen' and task.status in ('chua_sac','giao_tram_sac') then
    perform public.assert_vehicle_receiving_unlocked(task.daily_plan_id, task.vehicle_id);
    if exists(select 1 from public.dispatch_tasks where id<>p_task_id and assigned_profile_id=p_actor_id and status in ('nhan_xe_dau_ben','nhan_tram_sac') and task_type='di_chuyen') then raise exception 'EMPLOYEE_ACTIVE_TASK'; end if;
  end if;
  return task;
end $$;

notify pgrst, 'reload schema';
commit;
