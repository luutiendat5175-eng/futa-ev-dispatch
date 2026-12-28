const assert=require('node:assert/strict'),{randomUUID}=require('node:crypto');
const {createAuditTestDb}=require('./lib/audit-test-db.cjs');
(async()=>{
 const pg=await createAuditTestDb();
 try {
 const value=async(sql,args=[]) => (await pg.query(sql,args)).rows[0]?.value;
 const [admin,driver,other,coordinator]=Array.from({length:4},()=>randomUUID());
 for(const [id,role] of [[admin,'admin'],[driver,'lai_xe'],[other,'lai_xe'],[coordinator,'dieu_phoi']]) {await pg.query('insert into auth.users values($1)',[id]); await pg.query('insert into profiles(id,employee_code,full_name,role) values($1,$2,$2,$3)',[id,('TEST'+role+id.slice(0,5)).toUpperCase(),role]);}
 const denied=(await pg.query(`select p.proname,has_function_privilege('anon',p.oid,'execute') anon,has_function_privilege('authenticated',p.oid,'execute') member from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname in('claim_dispatch_task','transition_dispatch_task','commit_operation_task_proof','reserve_operation_photo','commit_attendance_request','refresh_operational_alerts')`)).rows;
 assert.ok(denied.length>=6); assert.ok(denied.every(row=>!row.anon&&!row.member),JSON.stringify(denied));
 const importGrants=await value("select has_function_privilege('authenticated','public.replace_route_roster(uuid,text,jsonb)','execute') value"); assert.equal(importGrants,true);
 await pg.exec("set role authenticated; select set_config('request.jwt.claim.sub','',false)");
 await assert.rejects(()=>pg.query("select replace_route_roster($1,'T','[]')",[randomUUID()]),/IMPORT_FORBIDDEN/);
 await assert.rejects(()=>pg.query("select transition_dispatch_task($1,'nhan_xe_dau_ben')",[randomUUID()]),/permission denied/);
 await pg.exec('reset role');
 await pg.query("select set_config('request.jwt.claim.sub',$1,false)",[admin]);
 await pg.query('update profiles set is_active=false where id=$1',[admin]);
 await assert.rejects(()=>pg.query("select replace_route_roster($1,'T','[]')",[randomUUID()]),/IMPORT_FORBIDDEN/);
 await pg.query('update profiles set is_active=true where id=$1',[admin]);

 const [depot,station,stationB,car,task,plan]=Array.from({length:6},()=>randomUUID());
 await pg.query("insert into depots(id,code,name,x,y) values($1,'D','Original depot',10.8,106.7)",[depot]);
 for(const [id,code] of [[station,'A'],[stationB,'B']])await pg.query('insert into charging_stations(id,code,name,x,y) values($1,$2,$2,10.8,106.7)',[id,code]);
 await pg.query("insert into vehicles(id,license_plate) values($1,'TEST123')",[car]);
 await pg.query("insert into daily_plans(id,service_date,shift_started_at,shift_ends_at) values($1,((now() at time zone 'Asia/Ho_Chi_Minh')-interval '8 hours')::date,now()-interval '1 hour',now()+interval '12 hours')",[plan]);
 await pg.query("insert into dispatch_tasks(id,daily_plan_id,vehicle_id,from_depot_id,to_station_id,task_type,status,routing) values($1,$2,$3,$4,$5,'di_chuyen','chua_sac','{}')",[task,plan,car,depot,station]);
 await pg.query('insert into employee_station_base_assignments values($1,$2,true),($3,$4,true)',[driver,station,coordinator,stationB]);
 assert.equal(await value("select import_sheet_shift_reports($1,jsonb_build_array(jsonb_build_object('vehicle_id',$2::text,'reported_at',clock_timestamp()))) value",[plan,car]),1,'Evening-named roster receives current-night Form reports');
 assert.equal(await value("select import_sheet_shift_reports($1,jsonb_build_array(jsonb_build_object('vehicle_id',$2::text,'reported_at',clock_timestamp()-interval '24 hours'))) value",[plan,car]),0,'Previous night must not recolor this roster');
 assert.equal(await value("select import_vehicle_signals($1,'handover',jsonb_build_array(jsonb_build_object('vehicle_id',$2::text,'reported_at',clock_timestamp())),$3) value",[plan,car,admin]),1,'Manual fallback uses the same evening date');

 const request=randomUUID(),path=driver+'/'+request+'/proof.webp',photos=JSON.stringify([{path,mime_type:'image/webp',bytes:100}]);
 await pg.query("select prepare_attendance_request($1,$2,'in','fingerprint',$3,$4,10.8,106.7,null)",[request,driver,plan,photos]);
 await assert.rejects(()=>pg.query('select commit_attendance_request($1,$2)',[request,driver]),/PHOTO_NOT_READY/);
 assert.equal(await value('select count(*)::int value from work_sessions where profile_id=$1',[driver]),0,'Missing image must not open session');
 await pg.query("insert into storage.objects(bucket_id,name,metadata) values('attendance-proof',$1,'{\"size\":100,\"mimetype\":\"image/webp\"}')",[path]);
 const first=await value('select commit_attendance_request($1,$2) value',[request,driver]);
 assert.equal(first.photoCount,1);
 assert.deepEqual(await value('select commit_attendance_request($1,$2) value',[request,driver]),first);
 assert.equal(await value('select count(*)::int value from work_sessions where profile_id=$1',[driver]),1);
 const duplicate=randomUUID();
 await assert.rejects(()=>pg.query("select prepare_attendance_request($1,$2,'in','second',$3,$4,10.8,106.7,null)",[duplicate,driver,plan,photos]),/ATTENDANCE_CHANGED/);

 // Trusted photo operation remains usable after revoking direct receive/transition.
 await pg.exec('set role service_role');
 const op=await value("select open_photo_operation($1,$2,'chua_sac') value",[driver,task]);
 const opId=op.id??op.operation?.id; assert.ok(opId,JSON.stringify(op));
 const reserved=await value("select reserve_operation_photo($1,$2,$3,'chua_sac',$4,null,null,null) value",[driver,task,opId,'a'.repeat(64)]);
 await pg.exec('reset role');
 await pg.query("update task_photo_uploads set state='uploaded',drive_file_id='fake-test-drive-id',mime_type='image/webp',bytes=100 where id=$1",[reserved.upload.id]);
 await pg.exec('set role service_role');
 const confirmId=randomUUID(),args=[driver,task,opId,confirmId,[reserved.upload.id]];
 const proof=await value("select commit_operation_task_proof($1,$2,$3,$4,'chua_sac','nhan_xe_dau_ben',$5) value",args);
 assert.equal(proof.task.status,'nhan_xe_dau_ben');
 const repeated=await value("select commit_operation_task_proof($1,$2,$3,$4,'chua_sac','nhan_xe_dau_ben',$5) value",args);
 assert.equal(repeated.event.id,proof.event.id);
 await pg.exec('reset role');
 assert.equal(await value('select count(*)::int value from dispatch_trips where task_id=$1',[task]),1);
 assert.equal(await value('select latitude is null value from task_events where id=$1',[proof.event.id]),true);
 await pg.exec('alter table dispatch_tasks enable row level security; alter table task_events enable row level security;');
 await pg.query("select set_config('request.jwt.claim.sub',$1,false)",[coordinator]);
 await pg.exec('set role authenticated');
 assert.equal(await value('select count(*)::int value from dispatch_tasks where id=$1',[task]),0,'Coordinator must not see foreign station via RLS');
 assert.equal(await value('select count(*)::int value from storage.objects where name=$1',[path]),0);
 await pg.exec('reset role');
 await pg.query("select set_config('request.jwt.claim.sub',$1,false)",[driver]);
 await pg.exec('set role authenticated');
 assert.equal(await value('select count(*)::int value from storage.objects where name=$1',[path]),1,'Owner may read attendance evidence');
 await pg.exec('reset role');

 const outRequest=randomUUID(),outPath=driver+'/'+outRequest+'/proof.webp',outPhotos=JSON.stringify([{path:outPath,mime_type:'image/webp',bytes:100}]);
 await pg.query("select prepare_attendance_request($1,$2,'out','out',$3,$4,null,null,$5)",[outRequest,driver,plan,outPhotos,first.session.id]);
 await assert.rejects(()=>pg.query('select commit_attendance_request($1,$2)',[outRequest,driver]),/PHOTO_NOT_READY/);
 assert.equal(await value('select checked_out_at is null value from work_sessions where id=$1',[first.session.id]),true);
 await pg.query("insert into storage.objects(bucket_id,name,metadata) values('attendance-proof',$1,'{\"size\":100,\"mimetype\":\"image/webp\"}')",[outPath]);
 await pg.query('select commit_attendance_request($1,$2)',[outRequest,driver]);
 assert.equal(await value('select count(*)::int value from work_session_photos where work_session_id=$1',[first.session.id]),2);
 assert.equal(await value('select refresh_operational_alerts_throttled($1) value',[plan]),1);
 assert.equal(await value('select refresh_operational_alerts_throttled($1) value',[plan]),0);
 // An older employee event must survive >1000 newer events by another driver.
 await pg.query("insert into task_events(task_id,event_type,actor_profile_id,occurred_at) values($1,'transition',$2,now()-interval '2 hours')",[task,other]);
 await pg.query("insert into task_events(task_id,event_type,actor_profile_id,occurred_at) select $1,'transition',$2,now()+make_interval(secs=>n) from generate_series(1,1005) n",[task,driver]);
 const mapIds=await pg.query('select * from map_latest_physical_event_ids($1,$2)',[plan,[station]]);
 assert.equal(mapIds.rows.length,2,'Latest event per employee is not truncated by a busy colleague');
 const historyArgs=[admin,'TEST123',station,null,null,null,null,1000];
 const history=await pg.query('select * from read_task_history_page($1,$2,$3,$4,$5,$6,$7,$8)',historyArgs);
 assert.equal(history.rows.length,1000);
 const cursor=history.rows.at(-1).record;
 const more=await pg.query('select * from read_task_history_page($1,$2,$3,$4,$5,$6,$7,$8)',[admin,'TEST123',station,null,null,cursor.occurred_at,cursor.id,1000]);
 assert.ok(more.rows.length>0); assert.ok(!more.rows.some(row=>history.rows.some(prior=>prior.record.id===row.record.id)));
 const forbidden=await pg.query('select * from read_task_history_page($1,$2,$3,$4,$5,$6,$7,$8)',[coordinator,'TEST123',null,null,null,null,null,1000]);
 assert.equal(forbidden.rows.length,0);
 const futurePlan=randomUUID(),futureTask=randomUUID(),pastPlan=randomUUID();
 await pg.query("insert into daily_plans(id,service_date,shift_started_at,shift_ends_at) select $1,service_date+1,now(),now()+interval '12 hours' from daily_plans where id=$2",[futurePlan,plan]);
 await pg.query("insert into dispatch_tasks(id,daily_plan_id,vehicle_id,to_station_id,from_depot_id) values($1,$2,$3,$4,$5)",[futureTask,futurePlan,car,station,depot]);
 await assert.rejects(()=>pg.query("select assert_early_photo_access($1,$2,'chua_sac')",[driver,futureTask]),/TASK_SHIFT_NOT_ACTIVE/);
 await pg.query("insert into daily_plans(id,service_date,shift_started_at,shift_ends_at) select $1,service_date-1,now(),now()+interval '12 hours' from daily_plans where id=$2",[pastPlan,plan]);
 await pg.query('update dispatch_tasks set daily_plan_id=$1 where id=$2',[pastPlan,task]);
 await pg.query('insert into work_sessions(profile_id) values($1)',[driver]);
 const carried=await value("select to_jsonb(assert_early_photo_access($1,$2,'nhan_xe_dau_ben')) value",[driver,task]);
 assert.equal(carried.id,task,'A past-day active journey can still be handed over');
 await pg.exec(require('node:fs').readFileSync('supabase/releases/20261229_roster_dates_and_errors.sql','utf8'));
 await pg.exec(require('node:fs').readFileSync('supabase/verification/20261229_roster_dates_and_errors.verify.sql','utf8'));
 console.log('PASS SQL: direct grants closed; inactive/anonymous import denied; trusted proof + NULL GPS + replay; one trip; scoped RLS/storage; attendance failure/retry atomic; alert deduplication');
 console.log('PASS SQL history/map: >1000 events, last event per person, keyset pagination without duplicates, search + historical station scope');
 console.log('PASS dated receipt guard: future preview cannot receive; own active journey from an earlier shift can finish');
 } finally {await pg.close();}
})().catch(error=>{console.error(error);process.exitCode=1});
