begin read only;
do $$
begin
  if to_regclass('public.plan_charge_policies') is null or to_regclass('public.plan_vehicle_dispositions') is null
    or to_regclass('public.road_distance_estimates') is null then raise exception 'Missing charge-aware scenario tables'; end if;
  if not exists(select 1 from information_schema.columns where table_schema='public' and table_name='dispatch_trips' and column_name='distance_metadata') then
    raise exception 'Missing trip distance provenance'; end if;
  if has_function_privilege('authenticated','public.save_plan_charge_policy(uuid,date,numeric,integer)','execute')
    or has_function_privilege('authenticated','public.save_plan_vehicle_dispositions(uuid,date,jsonb)','execute')
    or has_function_privilege('authenticated','public.save_road_distance(uuid,jsonb,numeric,integer)','execute')
    or not has_function_privilege('service_role','public.read_plan_charge_dispatch(uuid,date)','execute') then
    raise exception 'Unexpected charge dispatch permissions'; end if;
  if exists(select 1 from public.dispatch_trips where state='completed' and (completed_at is null or completion_event_id is null)) then
    raise exception 'Incomplete completed trip'; end if;
end $$;
select '202612250001' migration,'OK' status,
  (select count(*) from public.plan_charge_policies) configured_days,
  (select count(*) from public.road_distance_estimates) cached_directional_pairs,
  (select count(*) from public.dispatch_trips where state='completed') completed_trips;
commit;
