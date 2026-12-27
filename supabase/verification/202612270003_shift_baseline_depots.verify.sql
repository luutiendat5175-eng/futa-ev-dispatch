begin;
do $$
begin
  if to_regprocedure('public.refresh_shift_baseline(uuid,uuid,date,boolean,text)') is null
    or position('resolved_shift_overnight_ends' in pg_get_functiondef('public.apply_overnight_scenario(uuid,uuid,date,boolean,text)'::regprocedure))=0
    or position('retainedTasks' in pg_get_functiondef('public.refresh_shift_baseline(uuid,uuid,date,boolean,text)'::regprocedure))=0 then
    raise exception 'Missing shift-baseline handling';
  end if;
  if has_function_privilege('authenticated','public.refresh_shift_baseline(uuid,uuid,date,boolean,text)','execute')
    or has_function_privilege('anon','public.refresh_shift_baseline(uuid,uuid,date,boolean,text)','execute')
    or not has_function_privilege('service_role','public.refresh_shift_baseline(uuid,uuid,date,boolean,text)','execute')
    or has_function_privilege('authenticated','public.resolved_depot_scenario_end(uuid,text,text,uuid,uuid)','execute')
    or has_function_privilege('anon','public.depot_scenario_distance_provenance(uuid,text,text,uuid,uuid)','execute') then
    raise exception 'Unexpected baseline permissions';
  end if;
end $$;
select '202612270003' migration,'OK' status,
  (select count(*) from public.dispatch_trips where state='completed') completed_trips;
rollback;
