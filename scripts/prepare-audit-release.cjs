// Prepare one atomic SQL Editor update and its read-only verification.
const fs=require('node:fs');
const files=fs.readdirSync('supabase/migrations').filter(name=>/^20261228000[1-5]_.*\.sql$/.test(name)).sort();
if(files.length!==5)throw Error('Expected five reviewed migrations');
const digest=table=>`(select md5(coalesce(string_agg(to_jsonb(t)::text,'' order by id),'')) from public.${table} t)`;
const sql=`-- Apply once before deploying the web release. No operational rows are changed.
begin;
create temporary table audit_release_before on commit drop as select ${digest('dispatch_trips')} trips,${digest('dispatch_tasks')} tasks;
`+files.map(name=>'\n-- '+name+'\n'+fs.readFileSync('supabase/migrations/'+name,'utf8').replace(/^begin;\s*$/m,'').replace(/^commit;\s*$/m,'')).join('\n')+`
do $$ begin
 if ${digest('dispatch_trips')}<>(select trips from audit_release_before) or ${digest('dispatch_tasks')}<>(select tasks from audit_release_before) then
  raise exception 'Operational data changed during deployment; transaction rolled back. Recheck before retrying.';
 end if;
end $$;
select '20261228_audit_fixes' as release,'OK' as status,(select count(*) from public.dispatch_trips) trips_unchanged,(select count(*) from public.dispatch_tasks) tasks_unchanged;
notify pgrst,'reload schema';
commit;
`;
fs.mkdirSync('supabase/releases',{recursive:true});fs.writeFileSync('supabase/releases/20261228_audit_fixes.sql',sql);
fs.mkdirSync('supabase/verification',{recursive:true});
fs.writeFileSync('supabase/verification/20261228_audit_fixes.verify.sql',`-- Read-only verification, safe to repeat.
do $$ begin
 if exists(select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.prosecdef and has_function_privilege('anon',p.oid,'execute')) then raise exception 'Unexpected anonymous security-definer access'; end if;
 if has_function_privilege('authenticated','public.transition_dispatch_task(uuid,public.dispatch_task_status,numeric,numeric,numeric,text)','execute') or has_function_privilege('authenticated','public.claim_dispatch_task(uuid)','execute') then raise exception 'Direct legacy state mutation still enabled'; end if;
 if not has_function_privilege('authenticated','public.replace_route_roster(uuid,text,jsonb)','execute') or not has_function_privilege('service_role','public.commit_operation_task_proof(uuid,uuid,uuid,uuid,public.dispatch_task_status,public.dispatch_task_status,uuid[])','execute') then raise exception 'Required workflow permission missing'; end if;
 if to_regclass('public.attendance_requests') is null or to_regprocedure('public.map_latest_physical_event_ids(uuid,uuid[])') is null or to_regprocedure('public.read_task_history_page(uuid,text,uuid,timestamptz,timestamptz,timestamptz,uuid,integer)') is null then raise exception 'Missing audit patch'; end if;
 if exists(select 1 from public.dispatch_trips where state='completed' and (completed_at is null or completion_event_id is null)) then raise exception 'Invalid completed trip'; end if;
end $$;
select '20261228_audit_fixes' as release,'OK' as status,(select count(*) from public.dispatch_trips) trips,(select count(*) from public.dispatch_tasks) tasks;
`);
console.log('Prepared atomic release and read-only verification');
