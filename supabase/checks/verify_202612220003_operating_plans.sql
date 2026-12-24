-- Read-only verification. Run after the complete migration, before deployment.
begin read only;
do $$
begin
  if to_regclass('public.dispatch_trips') is null
    or to_regclass('public.overnight_plan_transfers') is null
    or to_regclass('public.plan_station_assignments') is null then
    raise exception 'Missing operating-plan tables. Check that migration 202612220003 completed.';
  end if;
  if not exists(select 1 from information_schema.columns where table_schema='public' and table_name='dispatch_tasks' and column_name='routing')
    or not exists(select 1 from information_schema.columns where table_schema='public' and table_name='overnight_plan_config_ends' and column_name='outbound_km')
    or not exists(select 1 from information_schema.columns where table_schema='public' and table_name='overnight_plan_config_ends' and column_name='return_km')
    or not exists(select 1 from information_schema.columns where table_schema='public' and table_name='daily_plans' and column_name='operating_config_id') then
    raise exception 'Missing operating-plan columns.';
  end if;
  if to_regprocedure('public.apply_overnight_scenario(uuid,uuid,date,boolean,text)') is null
    or to_regprocedure('public.adjust_trip_distance(uuid,uuid,numeric,text)') is null
    or to_regprocedure('public.save_overnight_scenario(uuid,text,date,text,jsonb,jsonb)') is null then
    raise exception 'Missing operating-plan functions.';
  end if;
  if has_function_privilege('authenticated','public.apply_overnight_scenario(uuid,uuid,date,boolean,text)','execute')
    or not has_function_privilege('service_role','public.apply_overnight_scenario(uuid,uuid,date,boolean,text)','execute') then
    raise exception 'Unexpected permission on the plan-switch function.';
  end if;
  if (select count(*) from pg_trigger where not tgisinternal and tgenabled='O' and
    ((tgrelid='public.dispatch_tasks'::regclass and tgname='initialize_task_routing')
      or (tgrelid='public.task_events'::regclass and tgname in('track_dispatch_trip','snapshot_trip_event_route'))
      or (tgrelid='public.overnight_plan_configs'::regclass and tgname='complete_overnight_config_name'))) <> 4 then
    raise exception 'Missing operating-plan triggers.';
  end if;
  if exists(select 1 from public.dispatch_trips where state='completed' and (completed_at is null or completion_event_id is null)) then
    raise exception 'A completed trip is missing its handover event.';
  end if;
end $$;

select '202612220003' as migration, 'OK' as status,
  (select count(*) from public.overnight_plan_configs) as stored_plan_versions,
  (select count(*) from public.dispatch_trips where state='completed') as completed_trips,
  (select count(*) from public.dispatch_trips where state='completed' and legacy and distance_km is null) as legacy_trips_without_distance;
commit;
