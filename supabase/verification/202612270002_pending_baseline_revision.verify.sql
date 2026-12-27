begin;
do $$
begin
  if position('baseline_revision' in pg_get_functiondef('public.apply_overnight_scenario(uuid,uuid,date,boolean,text)'::regprocedure))=0 then
    raise exception 'Missing pending-baseline revision handling';
  end if;
  if has_function_privilege('authenticated','public.apply_numbered_scenario(uuid,uuid,uuid,date,boolean,text)','execute')
    or not has_function_privilege('service_role','public.apply_numbered_scenario(uuid,uuid,uuid,date,boolean,text)','execute')
    or has_function_privilege('authenticated','public.apply_overnight_scenario(uuid,uuid,date,boolean,text)','execute')
    or has_function_privilege('anon','public.apply_overnight_scenario(uuid,uuid,date,boolean,text)','execute') then
    raise exception 'Unexpected scenario-application permissions';
  end if;
end $$;
select '202612270002' migration,'OK' status,
  (select count(*) from public.dispatch_trips where state='completed') completed_trips;
rollback;
