begin;
do $$
begin
  if to_regprocedure('public.replace_location_catalog(uuid,text,text,jsonb,boolean,text)') is null then
    raise exception 'Missing catalogue replacement function';
  end if;
  if to_regprocedure('public.cancel_mistaken_receiving(uuid,timestamptz,text)') is null
    or has_function_privilege('anon','public.cancel_mistaken_receiving(uuid,timestamptz,text)','execute')
    or not has_function_privilege('authenticated','public.cancel_mistaken_receiving(uuid,timestamptz,text)','execute') then
    raise exception 'Missing mistaken-receipt recovery or unexpected permissions';
  end if;
  if has_function_privilege('authenticated','public.replace_location_catalog(uuid,text,text,jsonb,boolean,text)','execute')
    or has_function_privilege('anon','public.replace_location_catalog(uuid,text,text,jsonb,boolean,text)','execute')
    or not has_function_privilege('service_role','public.replace_location_catalog(uuid,text,text,jsonb,boolean,text)','execute') then
    raise exception 'Unexpected catalogue replacement permissions';
  end if;
end $$;
select '202612270001' migration,'OK' status,
  (select count(*) from public.depots where is_active) active_depots,
  (select count(*) from public.charging_stations where is_active) active_stations;
rollback;
