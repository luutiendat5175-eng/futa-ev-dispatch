begin;

-- Replace a complete catalogue atomically while preserving every location ID
-- already referenced by a plan, photograph or trip. Only new selections retire.
create or replace function public.replace_location_catalog(
  p_actor uuid,p_kind text,p_source text,p_rows jsonb,p_preview boolean default true,p_token text default null
) returns jsonb language plpgsql security definer set search_path=public as $$
declare previous jsonb; fingerprint text; item jsonb; saved_id uuid; seen uuid[]:='{}';
  created integer:=0; changed integer:=0; retired integer:=0; reactivated integer:=0;
  retired_names jsonb; result jsonb; after_rows jsonb;
begin
  if not exists(select 1 from profiles where id=p_actor and is_active and role in('admin','dieu_do')) then raise exception 'LOCATION_CATALOG_FORBIDDEN'; end if;
  if p_kind not in('depot','station') or p_kind is null or p_source is null or char_length(p_source)>255
    or jsonb_typeof(p_rows) is distinct from 'array' or jsonb_array_length(p_rows) not between 1 and 5000
    or p_preview is null then raise exception 'LOCATION_CATALOG_INVALID'; end if;
  -- Also coordinates with manual edits and the other location import.
  lock table depots,charging_stations in share row exclusive mode;
  if exists(select 1 from jsonb_array_elements(p_rows) r where
    coalesce(r->>'name','')='' or coalesce(r->>'code','')='' or
    r->>'x' is null or r->>'y' is null or
    (r->>'x')::numeric not between -90 and 90 or (r->>'y')::numeric not between -180 and 180 or
    ((r->>'x')::numeric=0 and (r->>'y')::numeric=0))
    or exists(select 1 from jsonb_array_elements(p_rows) r group by r->>'code' having count(*)>1)
    or exists(select 1 from jsonb_array_elements(p_rows) r where r->>'id' is not null group by r->>'id' having count(*)>1)
    then raise exception 'LOCATION_CATALOG_INVALID'; end if;
  if p_kind='depot' then
    select coalesce(jsonb_agg(to_jsonb(d) order by d.id),'[]') into previous from depots d;
  else
    select coalesce(jsonb_agg(to_jsonb(s) order by s.id),'[]') into previous from charging_stations s;
  end if;
  if exists(select 1 from jsonb_array_elements(p_rows) r where r->>'id' is not null
    and not exists(select 1 from jsonb_array_elements(previous) old where old->>'id'=r->>'id'))
    or exists(select 1 from jsonb_array_elements(p_rows) r join jsonb_array_elements(previous) old
      on old->>'code'=r->>'code' where old->>'id' is distinct from r->>'id')
    then raise exception 'LOCATION_CATALOG_CHANGED'; end if;
  fingerprint:=md5(p_kind||p_source||p_rows::text||previous::text);
  select count(*) into created from jsonb_array_elements(p_rows) r where r->>'id' is null;
  select count(*) into reactivated from jsonb_array_elements(p_rows) r join jsonb_array_elements(previous) old
    on old->>'id'=r->>'id' where old->>'is_active'='false';
  select count(*) into changed from jsonb_array_elements(p_rows) r join jsonb_array_elements(previous) old
    on old->>'id'=r->>'id' where old->>'name' is distinct from r->>'name' or old->>'code' is distinct from r->>'code'
      or (old->>'x')::numeric is distinct from (r->>'x')::numeric or (old->>'y')::numeric is distinct from (r->>'y')::numeric
      or old->>'is_active'='false' or (p_kind='depot' and old->>'address' is distinct from r->>'address');
  select count(*),coalesce(jsonb_agg(old->>'name' order by old->>'name'),'[]') into retired,retired_names
    from jsonb_array_elements(previous) old where old->>'is_active'='true'
      and not exists(select 1 from jsonb_array_elements(p_rows) r where r->>'id'=old->>'id');
  result:=jsonb_build_object('preview',p_preview,'token',fingerprint,'rows',jsonb_array_length(p_rows),
    'created',created,'updated',changed,'reactivated',reactivated,'deactivated',retired,'deactivatedNames',retired_names);
  if p_preview then return result; end if;
  if p_token is distinct from fingerprint then raise exception 'LOCATION_CATALOG_CHANGED'; end if;
  for item in select value from jsonb_array_elements(p_rows) loop
    saved_id:=(item->>'id')::uuid;
    if p_kind='depot' then
      if saved_id is null then
        insert into depots(code,name,x,y,address,is_active) values(item->>'code',item->>'name',(item->>'x')::numeric,(item->>'y')::numeric,item->>'address',true) returning id into saved_id;
      else
        update depots set code=item->>'code',name=item->>'name',x=(item->>'x')::numeric,y=(item->>'y')::numeric,address=item->>'address',is_active=true where id=saved_id;
      end if;
    else
      if saved_id is null then
        insert into charging_stations(code,name,x,y,is_active) values(item->>'code',item->>'name',(item->>'x')::numeric,(item->>'y')::numeric,true) returning id into saved_id;
      else
        update charging_stations set code=item->>'code',name=item->>'name',x=(item->>'x')::numeric,y=(item->>'y')::numeric,is_active=true where id=saved_id;
      end if;
    end if;
    seen:=array_append(seen,saved_id);
  end loop;
  if p_kind='depot' then
    update depots set is_active=false where is_active and not(id=any(seen));
    select jsonb_agg(to_jsonb(d) order by d.id) into after_rows from depots d;
  else
    update charging_stations set is_active=false where is_active and not(id=any(seen));
    select jsonb_agg(to_jsonb(s) order by s.id) into after_rows from charging_stations s;
  end if;
  insert into audit_logs(actor_profile_id,entity_type,action,before_data,after_data)
    values(p_actor,'location_catalog','replace_location_catalog',previous,
      jsonb_build_object('kind',p_kind,'source_name',p_source,'summary',result-'token','rows',after_rows));
  return result||jsonb_build_object('applied',true);
end $$;
revoke all on function public.replace_location_catalog(uuid,text,text,jsonb,boolean,text) from public,anon,authenticated;
grant execute on function public.replace_location_catalog(uuid,text,text,jsonb,boolean,text) to service_role;

-- A mistaken old-shift receipt can be reset without inventing a completed
-- journey. A version check and completed-work guard protect payroll history.
create or replace function public.cancel_mistaken_receiving(p_task uuid,p_expected timestamptz,p_note text)
returns public.task_events language plpgsql security definer set search_path=public as $$
declare t dispatch_tasks; e task_events;
begin
  if not exists(select 1 from profiles where id=auth.uid() and is_active and role in('admin','dieu_phoi')) then raise exception 'TASK_ROLLBACK_FORBIDDEN'; end if;
  if p_expected is null or char_length(btrim(coalesce(p_note,''))) not between 1 and 450 then raise exception 'TASK_CORRECTION_NOTE_REQUIRED'; end if;
  select * into t from dispatch_tasks where id=p_task for update;
  if not found or t.updated_at is distinct from p_expected or t.task_type<>'di_chuyen' or t.status<>'nhan_xe_dau_ben' then raise exception 'TASK_CORRECTION_CHANGED'; end if;
  if exists(select 1 from dispatch_trips where task_id=t.id and state='completed') then raise exception 'TASK_CORRECTION_HAS_COMPLETED_WORK'; end if;
  e:=rollback_dispatch_task(t.id,'chua_sac','Hủy nhận nhầm: '||btrim(p_note));
  return e;
end $$;
revoke all on function public.cancel_mistaken_receiving(uuid,timestamptz,text) from public,anon;
grant execute on function public.cancel_mistaken_receiving(uuid,timestamptz,text) to authenticated;
notify pgrst,'reload schema';
commit;
