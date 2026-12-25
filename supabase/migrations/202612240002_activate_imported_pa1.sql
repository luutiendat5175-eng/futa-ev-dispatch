begin;

-- Imported PA1 revisions predating numbered scenarios can still be draft.
-- Promote the complete current PA1 as the baseline for future shifts only.
-- Existing daily plans and trip records are deliberately untouched.
do $$
declare config public.overnight_plan_configs;
begin
  perform pg_advisory_xact_lock(hashtextextended('overnight-scenarios',90));
  select c.* into config from public.operating_scenarios s
    join public.overnight_plan_configs c on c.id=s.current_config_id where s.number=1 for update of s,c;
  if config.id is null then raise exception 'PA1_BASELINE_MISSING'; end if;
  if not exists(select 1 from public.overnight_plan_config_ends where config_id=config.id)
    or exists(select 1 from public.overnight_plan_config_ends where config_id=config.id and (outbound_km is null or return_km is null)) then
    raise exception 'PA1_DISTANCE_REQUIRED';
  end if;
  if config.status<>'active' then
    update public.overnight_plan_configs set status='archived' where status='active';
    update public.overnight_plan_configs set status='active',activated_at=clock_timestamp() where id=config.id;
    insert into public.audit_logs(entity_type,entity_id,action,after_data)
      values('overnight_plan_config',config.id,'activate_imported_pa1',jsonb_build_object('scenario_revision',config.scenario_revision,'scope','future_shifts_only'));
  end if;
end $$;

select '202612240002' migration,'OK' status,
  c.scenario_revision pa1_revision,
  public.default_overnight_config(c.effective_from)=c.id default_matches_current_pa1
from public.operating_scenarios s join public.overnight_plan_configs c on c.id=s.current_config_id where s.number=1;
commit;
