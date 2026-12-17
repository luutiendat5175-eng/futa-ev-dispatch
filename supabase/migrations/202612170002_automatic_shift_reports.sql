begin;

alter table public.vehicle_shift_reports alter column imported_by drop not null;

create table if not exists public.vehicle_shift_sheet_progress (
  source_key text primary key,
  service_date date not null,
  next_row integer not null check (next_row >= 2),
  gate_applied boolean not null default false,
  synced_at timestamptz not null default clock_timestamp()
);
alter table public.vehicle_shift_sheet_progress add column if not exists gate_applied boolean not null default false;
alter table public.vehicle_shift_sheet_progress enable row level security;
revoke all on public.vehicle_shift_sheet_progress from public, anon, authenticated;
grant select, insert, update on public.vehicle_shift_sheet_progress to service_role;

create table if not exists public.vehicle_shift_feed_updates (
  daily_plan_id uuid primary key references public.daily_plans(id) on delete cascade,
  changed_at timestamptz not null default clock_timestamp()
);
alter table public.vehicle_shift_feed_updates enable row level security;
revoke all on public.vehicle_shift_feed_updates from public, anon, authenticated;
grant select on public.vehicle_shift_feed_updates to authenticated, service_role;
drop policy if exists read_vehicle_shift_feed_updates on public.vehicle_shift_feed_updates;
create policy read_vehicle_shift_feed_updates on public.vehicle_shift_feed_updates
  for select to authenticated using (exists (select 1 from public.profiles where id = auth.uid() and is_active));

do $$ begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') and not exists (
    select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'vehicle_shift_feed_updates'
  ) then
    alter publication supabase_realtime add table public.vehicle_shift_feed_updates;
  end if;
end $$;

create or replace function public.notify_vehicle_shift_feed()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.vehicle_shift_feed_updates(daily_plan_id)
    select distinct daily_plan_id from changed_reports
    on conflict (daily_plan_id) do update set changed_at=clock_timestamp();
  return null;
end $$;

drop trigger if exists notify_shift_report_insert on public.vehicle_shift_reports;
create trigger notify_shift_report_insert after insert on public.vehicle_shift_reports
  referencing new table as changed_reports for each statement execute function public.notify_vehicle_shift_feed();
drop trigger if exists notify_shift_report_update on public.vehicle_shift_reports;
create trigger notify_shift_report_update after update on public.vehicle_shift_reports
  referencing new table as changed_reports for each statement execute function public.notify_vehicle_shift_feed();
drop trigger if exists notify_depot_check_insert on public.vehicle_depot_checks;
create trigger notify_depot_check_insert after insert on public.vehicle_depot_checks
  referencing new table as changed_reports for each statement execute function public.notify_vehicle_shift_feed();

create or replace function public.import_sheet_shift_reports(p_plan uuid, p_rows jsonb)
returns integer language plpgsql security definer set search_path = public as $$
declare saved integer;
begin
  insert into public.vehicle_shift_reports(daily_plan_id, vehicle_id, reported_at, imported_by)
    select p_plan, r.vehicle_id, max(r.reported_at), null
    from jsonb_to_recordset(p_rows) as r(vehicle_id uuid, reported_at timestamptz)
    join public.daily_plans plan on plan.id=p_plan
    where r.reported_at >= ((plan.service_date-1) + time '12:00') at time zone 'Asia/Ho_Chi_Minh'
      and r.reported_at < (plan.service_date + time '12:00') at time zone 'Asia/Ho_Chi_Minh'
      and r.reported_at <= now() + interval '1 minute'
      and exists (select 1 from public.dispatch_tasks t where t.daily_plan_id=p_plan and t.vehicle_id=r.vehicle_id and t.task_type='di_chuyen' and t.status <> 'qua_han')
    group by r.vehicle_id
    order by r.vehicle_id
    on conflict (daily_plan_id, vehicle_id) do update set reported_at=excluded.reported_at, imported_by=null
    where excluded.reported_at > vehicle_shift_reports.reported_at;
  get diagnostics saved = row_count;
  return saved;
end $$;

create or replace function public.save_shift_sheet_progress(p_source text, p_plan uuid, p_date date, p_next_row integer, p_require_report boolean)
returns void language plpgsql security definer set search_path = public as $$
declare previous_date date; previous_applied boolean; apply_gate boolean;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_source,2));
  select service_date, gate_applied into previous_date, previous_applied from public.vehicle_shift_sheet_progress where source_key=p_source;
  if previous_date > p_date then return; end if;
  apply_gate := p_require_report and (previous_date is distinct from p_date or not coalesce(previous_applied,false));
  if apply_gate then
    update public.daily_plans set require_depot_handover=true where id=p_plan and service_date=p_date;
  end if;
  insert into public.vehicle_shift_sheet_progress(source_key,service_date,next_row,gate_applied) values(p_source,p_date,p_next_row,apply_gate)
    on conflict (source_key) do update set service_date=excluded.service_date,
      next_row=case when vehicle_shift_sheet_progress.service_date=excluded.service_date
        then greatest(vehicle_shift_sheet_progress.next_row,excluded.next_row) else excluded.next_row end,
      gate_applied=excluded.gate_applied or (vehicle_shift_sheet_progress.service_date=excluded.service_date and vehicle_shift_sheet_progress.gate_applied),
      synced_at=clock_timestamp();
end $$;

create or replace function public.vehicle_handover_status(p_plan uuid, p_vehicle uuid, p_depot uuid)
returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce((
    select jsonb_build_object('reportedAt', report.reported_at, 'checkedAt', checked.checked_at,
      'decision', case when checked.depot_id=p_depot then checked.decision end,
      'ready', p_depot is not null and coalesce(checked.decision not in ('wrong_depot','revoked') or checked.depot_id is distinct from p_depot, true))
    from public.vehicle_shift_reports report
    left join lateral (
      select depot_id, decision, checked_at from public.vehicle_depot_checks
      where daily_plan_id=p_plan and vehicle_id=p_vehicle order by checked_at desc, id desc limit 1
    ) checked on true
    where report.daily_plan_id=p_plan and report.vehicle_id=p_vehicle
  ), '{}'::jsonb);
$$;

create or replace function public.assert_vehicle_handover_ready(p_task public.dispatch_tasks)
returns void language plpgsql security definer set search_path = public as $$
declare required boolean;
begin
  if p_task.task_type='di_chuyen' and p_task.status='chua_sac' then
    select require_depot_handover into required from public.daily_plans where id=p_task.daily_plan_id for share;
    if not coalesce(required,false) then return; end if;
    perform 1 from public.vehicle_shift_reports where daily_plan_id=p_task.daily_plan_id and vehicle_id=p_task.vehicle_id for share;
    if (public.vehicle_handover_status(p_task.daily_plan_id,p_task.vehicle_id,p_task.from_depot_id)->>'ready') is distinct from 'true' then
      raise exception 'VEHICLE_HANDOVER_REQUIRED';
    end if;
  end if;
end $$;

revoke all on function public.notify_vehicle_shift_feed(), public.import_sheet_shift_reports(uuid,jsonb), public.save_shift_sheet_progress(text,uuid,date,integer,boolean) from public, anon, authenticated;
grant execute on function public.import_sheet_shift_reports(uuid,jsonb), public.save_shift_sheet_progress(text,uuid,date,integer,boolean) to service_role;
notify pgrst, 'reload schema';
commit;
