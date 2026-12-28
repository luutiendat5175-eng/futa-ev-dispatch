-- Read-only verification, safe to repeat.
do $$ begin
 if exists(select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.prosecdef and has_function_privilege('anon',p.oid,'execute')) then raise exception 'Unexpected anonymous security-definer access'; end if;
 if has_function_privilege('authenticated','public.transition_dispatch_task(uuid,public.dispatch_task_status,numeric,numeric,numeric,text)','execute') or has_function_privilege('authenticated','public.claim_dispatch_task(uuid)','execute') then raise exception 'Direct legacy state mutation still enabled'; end if;
 if not has_function_privilege('authenticated','public.replace_route_roster(uuid,text,jsonb)','execute') or not has_function_privilege('service_role','public.commit_operation_task_proof(uuid,uuid,uuid,uuid,public.dispatch_task_status,public.dispatch_task_status,uuid[])','execute') then raise exception 'Required workflow permission missing'; end if;
 if to_regclass('public.attendance_requests') is null or to_regprocedure('public.map_latest_physical_event_ids(uuid,uuid[])') is null or to_regprocedure('public.read_task_history_page(uuid,text,uuid,timestamptz,timestamptz,timestamptz,uuid,integer)') is null then raise exception 'Missing audit patch'; end if;
 if exists(select 1 from public.dispatch_trips where state='completed' and (completed_at is null or completion_event_id is null)) then raise exception 'Invalid completed trip'; end if;
end $$;
select '20261228_audit_fixes' as release,'OK' as status,(select count(*) from public.dispatch_trips) trips,(select count(*) from public.dispatch_tasks) tasks;
