begin read only;
do $$
begin
  if to_regclass('public.operating_scenarios') is null or to_regclass('public.operating_scenario_library') is null then
    raise exception 'Missing numbered scenario library';
  end if;
  if (select count(*) from public.operating_scenarios where number=1)<>1 then raise exception 'PA1 baseline missing'; end if;
  if exists(select 1 from public.operating_scenarios s join public.overnight_plan_configs c on c.id=s.current_config_id
    where c.scenario_id<>s.id or c.scenario_revision<>(select max(v.scenario_revision) from public.overnight_plan_configs v where v.scenario_id=s.id)) then
    raise exception 'Scenario points to the wrong revision';
  end if;
  if exists(select 1 from public.overnight_plan_configs where scenario_id is null or scenario_revision is null) then raise exception 'Ungrouped config revision'; end if;
  if exists(select 1 from public.operating_scenario_library l where l.number=1 and l.row_count>0
    and l.missing_distance_rows=0 and public.default_overnight_config(l.effective_from) is distinct from l.config_id) then
    raise exception 'PA1_BASELINE_NOT_CURRENT: activate the complete current PA1 before deployment';
  end if;
  if has_function_privilege('authenticated','public.save_numbered_scenario(uuid,uuid,text,date,text,jsonb,jsonb,uuid,integer)','execute')
    or not has_function_privilege('service_role','public.apply_numbered_scenario(uuid,uuid,uuid,date,boolean,text)','execute') then
    raise exception 'Unexpected scenario function permission';
  end if;
end $$;
select '202612240001' migration,'OK' status,(select count(*) from public.operating_scenarios) pa_count,
  (select count(*) from public.overnight_plan_configs) stored_revisions,
  (select count(*) from public.dispatch_trips where state='completed') completed_trips;
commit;
