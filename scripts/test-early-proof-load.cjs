/* Local HTTP + real Postgres (PGlite) tests. Google and auth transport are mocked.
 * Not a Vercel/Supabase/Google cloud capacity benchmark: PGlite has one connection.
 * Install the test-only dependency outside this repo:
 * npm install --prefix <temp>/futa-proof-runtime --no-save @electric-sql/pglite
 */
const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), http = require('node:http');
const assert = require('node:assert/strict'), { randomUUID } = require('node:crypto'), { AsyncLocalStorage } = require('node:async_hooks');
const { Readable } = require('node:stream'), Module = require('node:module'), ts = require('typescript');
const { PGlite } = require(process.env.PGLITE_MODULE || path.join(os.tmpdir(), 'futa-proof-runtime/node_modules/@electric-sql/pglite'));
const auth = new AsyncLocalStorage(), pg = new PGlite();
// Route-level timing logs are useful in production, but keep this report to scenarios.
console.info = () => {};
const drive = new Map(); let interruptOnce = false;
function fn(file, name) {
  const text = fs.readFileSync(file, 'utf8'), start = text.indexOf(`create or replace function public.${name}(`);
  assert.ok(start >= 0, name); const end = text.indexOf('$$;', start); return text.slice(start, end + 3);
}
async function bootstrap() {
  if (process.env.TEST_AUDIT_FIXES === '1') return require('./lib/audit-test-db.cjs').createAuditTestDb(pg);
  await pg.exec(`create role anon; create role authenticated; create role service_role; create schema auth;
    create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claim.sub',true),''),nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'sub')::uuid $$;`);
  let core = fs.readFileSync('supabase/migrations/202608120001_dispatch_core.sql', 'utf8').split('alter table public.profiles enable row level security;')[0];
  core = core.replace('create extension if not exists pgcrypto;', ''); await pg.exec(core);
  await pg.exec("alter type public.dispatch_task_status add value if not exists 'qua_han'");
  const attendance = fs.readFileSync('supabase/migrations/202608120009_attendance_sessions.sql','utf8').split('alter table public.work_sessions enable row level security;')[0];
  await pg.exec(attendance);
  await pg.exec(`create table public.employee_station_base_assignments(id uuid primary key default gen_random_uuid(),profile_id uuid,charging_station_id uuid,is_active boolean default true);
    create function public.record_priority_violation_for_claim(uuid,uuid) returns void language sql as $$ select $$;`);
  await pg.exec(fn('supabase/migrations/202608160019_operating_date_and_claim_repair.sql','can_access_station'));
  for (const name of ['claim_dispatch_task','transition_dispatch_task']) await pg.exec(fn('supabase/migrations/202608190023_fast_turnaround_and_attendance.sql',name));
  for (const file of ['202612080001_google_drive_photo_index.sql','202612160001_atomic_drive_task_proof.sql','202612160002_early_photo_upload.sql','202612160003_single_photo_operation.sql','202612170001_vehicle_readiness_and_charging.sql','202612170002_automatic_shift_reports.sql','202612180001_shift_reports_display_only.sql','202612180002_refresh_roster_on_charging_updates.sql','202612200001_vehicle_charging_service_date.sql','202612220001_vehicle_receiving_controls.sql']) await pg.exec(fs.readFileSync(`supabase/migrations/${file}`,'utf8'));
  if (process.env.TEST_OPERATING_PLANS === '1') {
    await pg.exec('alter table daily_vehicle_schedules add column if not exists roster_sequence integer');
    for (const file of ['202608140011_versioned_overnight_plan_config.sql','202608150012_loop_route_end_keys.sql','202612220003_multiple_operating_plans.sql']) {
      await pg.exec(fs.readFileSync(`supabase/migrations/${file}`, 'utf8'));
    }
  }
}
const rpcParams = {
  get_open_photo_operation: ['p_actor_id'], open_photo_operation: ['p_actor_id','p_task_id','p_expected_status'], cancel_photo_operation: ['p_actor_id','p_operation_id'],
  reserve_operation_photo: ['p_actor_id','p_task_id','p_operation_id','p_expected_status','p_photo_key','p_latitude','p_longitude','p_accuracy_m'],
  commit_operation_task_proof: ['p_actor_id','p_task_id','p_operation_id','p_request_id','p_expected_status','p_next_status','p_upload_ids'],
};
const service = {
  async rpc(name, params) {
    try { const keys=rpcParams[name]; const r=await pg.query(`select public.${name}(${keys.map((_,i)=>'$'+(i+1)).join(',')}) as data`,keys.map(k=>params[k])); return { data:r.rows[0].data,error:null }; }
    catch(error) { return {data:null,error:{message:error.message,code:error.code}}; }
  },
  from(table) {
    assert.equal(table,'task_photo_uploads'); let changes, filters=[];
    const query = { update(value){changes=value;return query;},eq(key,value){filters.push([key,value]);return query;},select(){return query;},
      async maybeSingle(){try{const entries=Object.entries(changes), values=[...entries.map(e=>e[1]),...filters.map(e=>e[1])];const r=await pg.query(`update task_photo_uploads set ${entries.map((e,i)=>`${e[0]}=$${i+1}`).join(',')} where ${filters.map((e,i)=>`${e[0]}=$${entries.length+i+1}`).join(' and ')} returning id`,values);return{data:r.rows[0]??null,error:null};}catch(error){return{data:null,error:{message:error.message,code:error.code}};}},
      then(resolve,reject){return query.maybeSingle().then(resolve,reject);}
    }; return query;
  }
};
const imports = {
  '@/infrastructure/supabase/server': { createServiceRoleClient:()=>service },
  '@/infrastructure/auth/getCurrentUserContext': { getCurrentUserContext:async()=>({userId:auth.getStore(),role:'lai_xe',fullName:'test'}), UnauthenticatedError:class extends Error{} },
  '@/features/evidence/earlyProofErrors': null,
  '@/infrastructure/google-drive/server': {
    generateDriveFileId: async()=>randomUUID(), driveErrorMessage:()=>({code:'DRIVE_TEST_FAILURE',message:'Simulated interrupted upload'}),
    async uploadReservedPhoto(input){await new Promise(resolve=>setTimeout(resolve,5));if(drive.has(input.fileId))return drive.get(input.fileId);const value={id:input.fileId,size:String(input.photo.size),mimeType:input.photo.type,folderPath:'test'};drive.set(input.fileId,value);if(interruptOnce){interruptOnce=false;throw new Error('simulated response loss');}return value;}
  }
};
function load(file){const filename=path.resolve(file), mod=new Module(filename,module);mod.filename=filename;mod.paths=Module._nodeModulePaths(path.dirname(filename));mod.require=name=>Object.hasOwn(imports,name)?imports[name]:require(name);mod._compile(ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText,filename);return mod.exports;}
let base, station, plan;
async function seed(n) {
  const users=Array.from({length:n},()=>randomUUID()), tasks=users.map(()=>randomUUID()), vehicles=users.map(()=>randomUUID());
  await pg.query('insert into auth.users select unnest($1::uuid[])',[users]);
  await pg.query("insert into profiles(id,employee_code,full_name,role) select id,upper(id::text),'test','lai_xe' from unnest($1::uuid[]) id",[users]);
  await pg.query('insert into work_sessions(profile_id) select unnest($1::uuid[])',[users]);
  await pg.query('insert into employee_station_base_assignments(profile_id,charging_station_id) select id,$2 from unnest($1::uuid[]) id',[users,station]);
  await pg.query('insert into vehicles(id,license_plate) select id,id::text from unnest($1::uuid[]) id',[vehicles]);
  for(let i=0;i<n;i++)await pg.query("insert into dispatch_tasks(id,daily_plan_id,vehicle_id,to_station_id) values($1,$2,$3,$4)",[tasks[i],plan,vehicles[i],station]);
  return users.map((actor,i)=>({actor,task:tasks[i]}));
}
const operations=new Map();
async function operation(actor,method,body){const r=await fetch(`${base}/api/v1/photo-operation`,{method,headers:{'x-test-actor':actor,'Content-Type':'application/json'},...(method==='GET'?{}:{body:JSON.stringify(body)})});return{status:r.status,body:await r.json()};}
async function begin(user){const key=`${user.actor}:${user.task}`;if(!operations.has(key))operations.set(key,operation(user.actor,'POST',{taskId:user.task,expectedStatus:'chua_sac'}));const result=await operations.get(key);if(result.status!==200)operations.delete(key);return result;}
async function post(actor,task,kind,body){if(kind==='confirm' && !body.operationId){const opened=await begin({actor,task});if(opened.status!==200)return opened;body={...body,operationId:opened.body.operation.id};}const start=performance.now();const r=await fetch(`${base}/api/v1/tasks/${task}/${kind}`,{method:'POST',headers:{'x-test-actor':actor,...(body instanceof FormData?{}:{'Content-Type':'application/json'})},body:body instanceof FormData?body:JSON.stringify(body)});return{status:r.status,body:await r.json(),ms:performance.now()-start};}
async function upload(user,index=0,operationId){const opened=operationId?{status:200,body:{operation:{id:operationId}}}:await begin(user);if(opened.status!==200)return opened;const f=new FormData();f.set('operationId',opened.body.operation.id);f.set('photo',new File([new Uint8Array(200000)],'proof.jpg',{type:'image/jpeg'}));f.set('expectedStatus','chua_sac');f.set('photoKey',index.toString(16).padStart(64,'0'));f.set('latitude','10.8');f.set('longitude','106.7');return post(user.actor,user.task,'photos',f);}
const confirmBody=ids=>({requestId:randomUUID(),expectedStatus:'chua_sac',nextStatus:'nhan_xe_dau_ben',uploadIds:ids});
const pct=(values,p)=>Math.round([...values].sort((a,b)=>a-b)[Math.ceil(values.length*p)-1]);
async function scenario(n,photos) {
  const users=await seed(n), driveBefore=drive.size;
  const uploaded=await Promise.all(users.map(async user=>{
    const results=[];
    for(let i=0;i<photos;i+=2)results.push(...await Promise.all(Array.from({length:Math.min(2,photos-i)},(_,j)=>upload(user,i+j))));
    results.forEach(r=>assert.equal(r.status,200,JSON.stringify(r)));
    return results.map(r=>r.body.uploadId);
  }));
  assert.equal(drive.size-driveBefore,n*photos);
  const results=await Promise.all(users.map(async(user,i)=>{
    const body=confirmBody(uploaded[i]);
    // Duplicate concurrent confirms exercise idempotency, including lost responses.
    const pair=await Promise.all([post(user.actor,user.task,'confirm',body),post(user.actor,user.task,'confirm',body)]);
    pair.forEach(r=>assert.equal(r.status,200,JSON.stringify(r)));
    assert.equal(pair[0].body.event.id,pair[1].body.event.id);return pair[0];
  }));
  const check=await pg.query('select count(*)::int n from task_events where task_id=any($1::uuid[])',[users.map(u=>u.task)]);assert.equal(check.rows[0].n,n);
  const evidence=await pg.query('select count(*)::int n from task_event_photos p join task_events e on e.id=p.task_event_id where e.task_id=any($1::uuid[])',[users.map(u=>u.task)]);assert.equal(evidence.rows[0].n,n*photos);
  console.log(JSON.stringify({environment:'LOCAL_HTTP_PGLITE_MOCK_DRIVE_NOT_CLOUD_BENCHMARK',users:n,photosEach:photos,confirmed:n,events:n,evidence:n*photos,localConfirmP50: pct(results.map(r=>r.ms),.5),localConfirmP95:pct(results.map(r=>r.ms),.95)}));
}
async function faults(){
  const oldEndpoint=load('src/app/api/v1/tasks/[taskId]/transition/route.ts');
  const countBeforeLegacy=drive.size;assert.equal((await oldEndpoint.POST()).status,410);assert.equal(drive.size,countBeforeLegacy,'Legacy tabs must not upload around the operation lock');
  const {patchKnownTask}=load('src/features/dispatch-tasks/taskRealtimeMerge.ts');
  const rows=[{id:'known',status:'chua_sac',updated_at:'2026-12-16T01:00:00Z',vehicles:{license_plate:'50E12345'}}];
  assert.equal(patchKnownTask(rows,{id:'known',status:'nhan_xe_dau_ben',updated_at:'2026-12-16T00:59:00Z'}),rows,'Stale realtime must not overwrite newer state');
  const patched=patchKnownTask(rows,{id:'known',status:'nhan_xe_dau_ben',updated_at:'2026-12-16T01:01:00Z'});
  assert.equal(patched[0].status,'nhan_xe_dau_ben');assert.deepEqual(patched[0].vehicles,rows[0].vehicles);
  assert.equal(patchKnownTask(rows,{id:'unknown',status:'chua_sac'}),rows,'Unknown rows need a scoped point fetch');
  let [user]=await seed(1);const before=drive.size;interruptOnce=true;assert.equal((await upload(user)).status,502);const recovered=await upload(user);assert.equal(recovered.status,200);assert.equal(drive.size-before,1,'Interrupted upload must recover one Drive file');
  const body=confirmBody([recovered.body.uploadId]);const first=await post(user.actor,user.task,'confirm',body);assert.equal(first.status,200,JSON.stringify(first.body));const replay=await post(user.actor,user.task,'confirm',{...body,requestId:randomUUID()});assert.equal(replay.status,200,JSON.stringify(replay.body));assert.equal(first.body.event.id,replay.body.event.id);
  await pg.query("update dispatch_tasks set status='chua_sac',assigned_profile_id=null,updated_at=updated_at+interval '1 second' where id=$1",[user.task]);
  assert.equal((await post(user.actor,user.task,'confirm',body)).status,409,'Old request must not report a new success after rollback to the source state');
  assert.equal((await post(user.actor,user.task,'confirm',{...body,requestId:randomUUID()})).status,409,'Old consumed photos cannot start a new operation after rollback');
  operations.delete(`${user.actor}:${user.task}`);
  const afterRollback=await upload(user);assert.equal(afterRollback.status,200);assert.notEqual(afterRollback.body.uploadId,recovered.body.uploadId);
  assert.equal((await post(user.actor,user.task,'confirm',confirmBody([afterRollback.body.uploadId]))).status,200);
  const [a,b]=await seed(2);b.task=a.task;
  const [pa,pb]=await Promise.all([upload(a),upload(b)]);assert.equal(pa.status,200);assert.equal(pb.status,200);
  const race=await Promise.all([post(a.actor,a.task,'confirm',confirmBody([pa.body.uploadId])),post(b.actor,b.task,'confirm',confirmBody([pb.body.uploadId]))]);assert.deepEqual(race.map(r=>r.status).sort(),[200,409]);
  const [owner,other]=await seed(2);const proof=await upload(owner);
  assert.equal((await post(other.actor,other.task,'confirm',confirmBody([proof.body.uploadId]))).status,409);
  await pg.query("update task_photo_uploads set mime_type='image/png' where id=$1",[proof.body.uploadId]);
  assert.equal((await post(owner.actor,owner.task,'confirm',confirmBody([proof.body.uploadId]))).status,503);
  let check=await pg.query('select status,assigned_profile_id from dispatch_tasks where id=$1',[owner.task]);assert.equal(check.rows[0].status,'chua_sac');assert.equal(check.rows[0].assigned_profile_id,null);
  check=await pg.query('select count(*)::int n from task_events where task_id=$1',[owner.task]);assert.equal(check.rows[0].n,0,'Evidence failure must roll back state and events');
  const [stale]=await seed(1);const oldPhoto=await upload(stale);
  await pg.query("update dispatch_tasks set updated_at=updated_at+interval '1 second' where id=$1",[stale.task]);
  assert.equal((await post(stale.actor,stale.task,'confirm',confirmBody([oldPhoto.body.uploadId]))).status,409,'Evidence for an old task revision must not be used after a rollback/reassignment');
  const [removed]=await seed(1);const orphan=await upload(removed);
  await pg.query('delete from dispatch_tasks where id=$1',[removed.task]);
  const retained=await pg.query('select task_id,original_task_id,drive_file_id from task_photo_uploads where id=$1',[orphan.body.uploadId]);
  assert.equal(retained.rows[0].task_id,null);assert.equal(retained.rows[0].original_task_id,removed.task);assert.ok(drive.has(retained.rows[0].drive_file_id),'Deleting an untouched roster must retain uploaded images');
  assert.equal((await post(removed.actor,removed.task,'confirm',confirmBody([orphan.body.uploadId]))).status,409);
  const [driver,spare]=await seed(2);spare.actor=driver.actor;
  const driveAt=drive.size;
  const [p1,p2]=await Promise.all([upload(driver),upload(spare)]);
  assert.deepEqual([p1.status,p2.status].sort(),[200,409]);assert.equal(drive.size-driveAt,1,'The second pending car must be blocked before uploading bytes');
  const winner=p1.status===200?driver:spare,loser=p1.status===200?spare:driver,photo=p1.status===200?p1:p2;
  const current=(await begin(winner)).body.operation;
  assert.equal((await operation(winner.actor,'GET')).body.operation.id,current.id,'Pending preparation must survive another device/reload');
  assert.equal((await operation(winner.actor,'DELETE',{operationId:current.id})).body.state,'cancelled');
  const filesAfterCancel=drive.size;
  assert.equal((await upload(winner,1,current.id)).status,409,'An old tab cannot upload more photos after cancellation');
  assert.equal(drive.size,filesAfterCancel);
  assert.equal((await post(winner.actor,winner.task,'confirm',{...confirmBody([photo.body.uploadId]),operationId:current.id})).status,409,'Cancelled operation cannot change state');
  const reopened=await upload(loser);assert.equal(reopened.status,200);
  const confirmed=await post(loser.actor,loser.task,'confirm',confirmBody([reopened.body.uploadId]));assert.equal(confirmed.status,200);
  assert.equal((await operation(loser.actor,'DELETE',{operationId:(await begin(loser)).body.operation.id})).body.state,'confirmed','Cancel after confirm must report confirmed');
  operations.delete(`${winner.actor}:${winner.task}`);
  assert.equal((await begin(winner)).status,409,'A moving trip must prevent even preparing another car');
  const privilege=await pg.query("select has_function_privilege('authenticated','public.commit_early_task_proof(uuid,uuid,uuid,dispatch_task_status,dispatch_task_status,uuid[])','execute') allowed");assert.equal(privilege.rows[0].allowed,false);
  const wrapperPrivilege=await pg.query("select has_function_privilege('authenticated','public.commit_operation_task_proof(uuid,uuid,uuid,uuid,dispatch_task_status,dispatch_task_status,uuid[])','execute') allowed");assert.equal(wrapperPrivilege.rows[0].allowed,false);
  console.log('PASS faults: interrupted upload, lost confirm response, same-car race, one pending car before upload, reload, cancel/confirm race, active-trip block, foreign proof, stale revision, atomic rollback');
}

async function vehicleSignals(){
  const { plateKey, sourceTime, sourceSoc, inOperatingNight, chargingLabel }=load('src/domain/vehicle-signals/observations.ts');
  assert.equal(plateKey('50E-850.77'),'50E85077');
  assert.equal(sourceTime('17/12/2026 - 23:55:00'),'2026-12-17T16:55:00.000Z');
  assert.equal(sourceTime('31/02/2026 23:55'),null);
  assert.equal(sourceSoc('0%'),0);assert.equal(sourceSoc(''),null);assert.equal(sourceSoc('101%'),undefined);
  assert.ok(inOperatingNight('2026-12-17T16:55:00Z','2026-12-18'));
  assert.equal(chargingLabel('charging','2026-12-17T16:55:00Z',Date.parse('2026-12-17T16:58:00Z')),'Đang sạc');
  assert.equal(chargingLabel('charging','2026-12-17T16:55:00Z',Date.parse('2026-12-17T17:05:00Z')),'Đang sạc');
  assert.equal(chargingLabel('charging','2026-12-17T16:55:00Z',Date.parse('2026-12-17T17:16:00Z')),'Dữ liệu sạc cũ');
  const [driver, manager, foreignManager, driverWithoutReport]=await seed(4);
  await pg.query("update profiles set role='admin' where id=$1",[manager.actor]);
  await pg.query("update profiles set role='dieu_phoi' where id=$1",[foreignManager.actor]);
  await pg.query('delete from employee_station_base_assignments where profile_id=$1',[foreignManager.actor]);
  const depot=randomUUID();
  await pg.query("insert into depots(id,code,name,x,y) values($1,'DEPOT-TEST','Bãi thử nghiệm',1,1)",[depot]);
  await pg.query('update dispatch_tasks set from_depot_id=$1 where id=$2',[depot,driver.task]);
  const {rows:[{vehicle_id:vehicle}]}=await pg.query('select vehicle_id from dispatch_tasks where id=$1',[driver.task]);
  await pg.query('update daily_plans set require_depot_handover=true where id=$1',[plan]);
  try {
    await pg.query("select set_config('request.jwt.claim.sub',$1,false)",[driverWithoutReport.actor]);
    const claimed=await pg.query('select (public.claim_dispatch_task($1)).assigned_profile_id as assigned',[driverWithoutReport.task]);
    assert.equal(claimed.rows[0].assigned,driverWithoutReport.actor,'The legacy setting cannot block a claim without a report');
    const unreportedProof=await upload(driverWithoutReport);
    assert.equal(unreportedProof.status,200,'An unreported vehicle can start a photo operation');
    assert.equal((await post(driverWithoutReport.actor,driverWithoutReport.task,'confirm',confirmBody([unreportedProof.body.uploadId]))).status,200,'An unreported vehicle can be confirmed');
    const reportAt='2098-12-31T15:00:00Z';
    const save=(kind,rows)=>pg.query('select public.import_vehicle_signals($1,$2,$3::jsonb,$4) as count',[plan,kind,JSON.stringify(rows),manager.actor]);
    const check=(actor,decision,reportedAt=reportAt)=>pg.query('select public.check_vehicle_handover($1,$2,$3,$4)',[actor,driver.task,decision,reportedAt]);
    assert.equal((await save('handover',[{vehicle_id:vehicle,reported_at:'2098-12-30T15:00:00Z'}])).rows[0].count,0);
    assert.equal((await save('handover',[{vehicle_id:vehicle,reported_at:reportAt}])).rows[0].count,1);
    const deniedImport=await pg.query('select public.import_vehicle_signals($1,$2,$3::jsonb,$4) as count',[plan,'handover',JSON.stringify([{vehicle_id:vehicle,reported_at:'2098-12-31T15:01:00Z'}]),foreignManager.actor]);
    assert.equal(deniedImport.rows[0].count,0,'A coordinator cannot import data for a different station');
    assert.equal((await save('handover',[{vehicle_id:vehicle,reported_at:reportAt}])).rows[0].count,0);
    assert.equal((await begin(driver)).status,200);
    await assert.rejects(check(foreignManager.actor,'confirmed'),/HANDOVER_FORBIDDEN/);
    await check(manager.actor,'wrong_depot'); assert.equal((await pg.query("select public.vehicle_handover_status($1,$2,$3)->>'ready' as ready",[plan,vehicle,depot])).rows[0].ready,'false');
    await check(manager.actor,'confirmed'); const opened=await begin(driver);assert.equal(opened.status,200);
    await check(manager.actor,'revoked');const proof=await upload(driver,0,opened.body.operation.id);assert.equal(proof.status,200);
    await check(manager.actor,'wrong_depot');
    const newer='2098-12-31T15:01:00Z';await save('handover',[{vehicle_id:vehicle,reported_at:newer}]);
    const confirm={...confirmBody([proof.body.uploadId]),operationId:opened.body.operation.id};
    assert.equal((await pg.query("select public.vehicle_handover_status($1,$2,$3)->>'decision' as decision",[plan,vehicle,depot])).rows[0].decision,'wrong_depot');
    await assert.rejects(check(manager.actor,'confirmed'),/HANDOVER_REPORT_CHANGED/);
    assert.equal((await post(driver.actor,driver.task,'confirm',confirm)).status,200,'An advisory depot marking does not block confirmation');
    await pg.query("update dispatch_tasks set status='giao_tram_sac',assigned_profile_id=null where id=$1",[driver.task]);
    const returnOperation=await operation(manager.actor,'GET');assert.equal(returnOperation.status,403);
    const returnOpened=await operation(driver.actor,'POST',{taskId:driver.task,expectedStatus:'giao_tram_sac'});assert.equal(returnOpened.status,200,'Receive at station continues after outbound');
    const reading={vehicle_id:vehicle,station_id:station,session_id:'SESSION-A',state:'charging',soc:60,started_at:'2098-12-31T15:10:00Z',observed_at:'2098-12-31T15:20:00Z'};
    assert.equal((await save('charging',[reading])).rows[0].count,1);
    assert.equal((await save('charging',[{...reading,soc:10,observed_at:'2098-12-31T15:19:00Z'}])).rows[0].count,0);
    assert.equal((await save('charging',[{...reading,state:'finished',soc:80,finished_at:'2098-12-31T15:22:00Z',observed_at:'2098-12-31T15:23:00Z'}])).rows[0].count,1);
    assert.equal((await save('charging',[{...reading,soc:75,observed_at:'2098-12-31T15:24:00Z'}])).rows[0].count,0,'A completed session cannot revert to charging');
    const now=Date.now(), serviceDate=new Date(now+19*3600000).toISOString().slice(0,10), todayPlan=randomUUID();
    await pg.query('insert into daily_plans(id,service_date,shift_started_at,shift_ends_at) values($1,$2,now(),now()+interval \'12 hours\')',[todayPlan,serviceDate]);
    await pg.query('update dispatch_tasks set daily_plan_id=$1 where id=$2',[todayPlan,driver.task]);
    const payload=JSON.stringify([{vehicle_id:vehicle,reported_at:new Date(now-1000).toISOString()}]);
    const sheetSave=()=>pg.query('select public.import_sheet_shift_reports($1,$2) as saved',[todayPlan,payload]);
    assert.equal((await sheetSave()).rows[0].saved,1);
    assert.equal((await sheetSave()).rows[0].saved,0);
    assert.equal((await pg.query('select imported_by from vehicle_shift_reports where daily_plan_id=$1',[todayPlan])).rows[0].imported_by,null);
    assert.equal((await pg.query('select count(*)::int as count from vehicle_shift_feed_updates where daily_plan_id=$1',[todayPlan])).rows[0].count,1);
    await pg.query('select public.save_shift_sheet_progress($1,$2,$3,$4,$5)',['test-sheet',todayPlan,serviceDate,100,true]);
    assert.equal((await pg.query('select require_depot_handover from daily_plans where id=$1',[todayPlan])).rows[0].require_depot_handover,false);
    await pg.query('select public.save_shift_sheet_progress($1,$2,$3,$4,$5)',['test-sheet',todayPlan,serviceDate,98,true]);
    assert.equal((await pg.query('select require_depot_handover from daily_plans where id=$1',[todayPlan])).rows[0].require_depot_handover,false);
    assert.equal((await pg.query('select next_row from vehicle_shift_sheet_progress where source_key=$1',['test-sheet'])).rows[0].next_row,100);
  } finally {await pg.query('update daily_plans set require_depot_handover=false where id=$1',[plan]);}
  console.log('PASS vehicle signals: claim, photo and confirmation without report, depot markings, return flow, deduplicated reports and sheet progress');
}

async function vehicleReceivingControl() {
  const [driver, replacement, coordinator, outOfScope, admin] = await seed(5);
  await pg.query("update profiles set role='dieu_phoi' where id in ($1,$2)", [coordinator.actor, outOfScope.actor]);
  await pg.query("update profiles set role='admin' where id=$1", [admin.actor]);
  await pg.query('delete from employee_station_base_assignments where profile_id in ($1,$2)', [outOfScope.actor, admin.actor]);
  const setControl = async (actor, locked, note, version = null) =>
    (await pg.query('select (public.set_vehicle_receiving_control($1,$2,$3,$4,$5)).updated_at::text as version',
      [actor, driver.task, locked, note, version])).rows[0].version;
  await assert.rejects(setControl(driver.actor, true, 'Kiểm tra'), /TASK_ACTION_FORBIDDEN/);
  await assert.rejects(setControl(outOfScope.actor, true, 'Kiểm tra'), /TASK_ACTION_FORBIDDEN/);
  const lockedAt = await setControl(coordinator.actor, true, 'Kiểm tra lốp');
  assert.ok((await pg.query('select receiving_controls_changed_at from vehicle_shift_feed_updates where daily_plan_id=$1', [plan])).rows[0].receiving_controls_changed_at);
  const storedControl = await pg.query('select locked,note from vehicle_receiving_controls where updated_by=$1', [coordinator.actor]);
  assert.deepEqual(storedControl.rows[0], { locked: true, note: 'Kiểm tra lốp' });
  await assert.rejects(setControl(admin.actor, false, ''), /RECEIVING_CONTROL_CHANGED/);
  const blocked = await begin(driver);
  assert.equal(blocked.body.error.code, 'TASK_RECEIVING_LOCKED');
  await pg.query("select set_config('request.jwt.claim.sub',$1,false)", [driver.actor]);
  await assert.rejects(pg.query('select public.claim_dispatch_task($1)', [driver.task]), /TASK_RECEIVING_LOCKED/);

  const unlockedAt = await setControl(admin.actor, false, 'Kiểm tra lốp', lockedAt);
  const proof = await upload(driver);
  assert.equal(proof.status, 200);
  const operationId = (await begin(driver)).body.operation.id;
  const lockedAfterUpload = await setControl(coordinator.actor, true, 'Xe đang kiểm tra', unlockedAt);
  const rejectedUpload = await upload(driver, 1, operationId);
  assert.equal(rejectedUpload.body.error.code, 'TASK_RECEIVING_LOCKED');
  const confirm = { ...confirmBody([proof.body.uploadId]), operationId };
  const rejectedConfirm = await post(driver.actor, driver.task, 'confirm', confirm);
  assert.equal(rejectedConfirm.body.error.code, 'TASK_RECEIVING_LOCKED');
  assert.equal((await pg.query('select status from dispatch_tasks where id=$1', [driver.task])).rows[0].status, 'chua_sac');
  const unlockedAgain = await setControl(admin.actor, false, 'Đã kiểm tra', lockedAfterUpload);
  assert.equal((await post(driver.actor, driver.task, 'confirm', confirm)).status, 200);

  await setControl(coordinator.actor, true, 'Khóa lượt về', unlockedAgain);
  const outboundDelivery = await operation(driver.actor, 'POST', { taskId: driver.task, expectedStatus: 'nhan_xe_dau_ben' });
  assert.equal(outboundDelivery.status, 200, 'A lock must not block a delivery in progress');
  await pg.query("update dispatch_tasks set status='giao_tram_sac' where id=$1", [driver.task]);
  const blockedReturn = await operation(replacement.actor, 'POST', { taskId: driver.task, expectedStatus: 'giao_tram_sac' });
  assert.equal(blockedReturn.body.error.code, 'TASK_RECEIVING_LOCKED');
  await assert.rejects(pg.query("update dispatch_tasks set status='nhan_tram_sac' where id=$1", [driver.task]), /TASK_RECEIVING_LOCKED/);
  const privilege = await pg.query("select has_function_privilege('authenticated','public.set_vehicle_receiving_control(uuid,uuid,boolean,text,timestamptz)','execute') allowed");
  assert.equal(privilege.rows[0].allowed, false);
  console.log('PASS receiving controls: permissions, station scope, stale settings, locked photos/confirmation, legacy claim, outbound delivery, station pickup');
}

async function vehicleSignalImports(){
  const XLSX=require('xlsx');
  const driver=randomUUID(), stationId=randomUUID(), manager=randomUUID(), planId=randomUUID();
  const serviceDate=new Date(Date.now()+7*3600000).toISOString().slice(0,10);
  const priorNoon=Date.parse(`${serviceDate}T12:00:00+07:00`)-86400000;
  const captured=new Date(Math.min(Date.now()-1000,priorNoon+22*3600000)).toISOString();
  const started=new Date(Date.parse(captured)-5*60000).toISOString();
  const saved=[];
  const data={daily_plans:[{id:planId}],dispatch_tasks:[{vehicle_id:driver,to_station_id:stationId,vehicles:{license_plate:'50E85077'},charging_stations:{name:'Trạm sạc An Phú Đông',code:'APD'}}]};
  const mockDb={from(table){const query={select:()=>query,eq:()=>query,neq:()=>query,order:()=>query,range:()=>Promise.resolve({data:data[table]}),maybeSingle:()=>Promise.resolve({data:data[table][0]})};return query;},rpc:async(name,args)=>{saved.push({name,args});return{data:args.p_rows.length};}};
  function loadImport(file,dependencies){
    const filename=path.resolve(file), mod=new Module(filename,module);
    mod.filename=filename;mod.paths=Module._nodeModulePaths(path.dirname(filename));
    mod.require=name=>Object.hasOwn(dependencies,name)?dependencies[name]:require(name);
    mod._compile(ts.transpileModule(fs.readFileSync(filename,'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText,filename);
    return mod.exports;
  }
  const authModule=imports['@/infrastructure/auth/getCurrentUserContext'];
  const {POST}=loadImport('src/app/api/v1/vehicle-signals/route.ts',{
    '@/infrastructure/supabase/server':{createServiceRoleClient:()=>mockDb},
    '@/infrastructure/auth/getCurrentUserContext':{...authModule,getCurrentUserContext:async()=>({userId:manager,role:'admin'})},
    '@/domain/vehicle-signals/observations':load('src/domain/vehicle-signals/observations.ts'),
    '@/shared/spreadsheets/readWorkbook':load('src/shared/spreadsheets/readWorkbook.ts'),
    '@/infrastructure/vehicle-signals/data':{signalSchemaMissing:()=>false,readSignalPages:async get=>(await get(0,999)).data},
  });
  async function sendFile(kind, rows, confirm){
    const workbook=XLSX.utils.book_new();XLSX.utils.book_append_sheet(workbook,XLSX.utils.aoa_to_sheet(rows),'Mẫu');
    const contents=XLSX.write(workbook,{type:'buffer',bookType:'xlsx'});
    const body=new FormData();body.set('file',new File([contents],'mau.xlsx'));body.set('kind',kind);
    body.set('serviceDate',serviceDate);body.set('observedAt',captured);body.set('confirm',String(confirm));
    const response=await POST(new Request('http://localhost/api/v1/vehicle-signals',{method:'POST',body}));
    assert.equal(response.status,200);return response.json();
  }
  const shiftRows=[['Dấu thời gian','BIỂN','LX','Hình ảnh của xe'],[started,'50E-850.77','Tên mẫu','https://example.test/photo'],[started,'50E00000','Tên mẫu','https://example.test/photo']];
  const preview=await sendFile('handover',shiftRows,false);
  assert.equal(preview.matched,1);assert.equal(preview.counts.unmatched,1);assert.equal(saved.length,0);
  await sendFile('handover',shiftRows,true);
  assert.deepEqual(saved[0].args.p_rows,[{vehicle_id:driver,reported_at:started}]);
  const chargingRows=[['Mã phiên sạc','Thời gian bắt đầu','Thời gian kết thúc','Trạng thái','Biển số xe','SOC kết thúc %','Trạm sạc'],['DEMO-1',started,'','Đang sạc','50E85077',68,'An Phú Đông Station']];
  const charging=await sendFile('charging',chargingRows,true);
  assert.equal(charging.saved,1);assert.equal(saved[1].args.p_rows[0].soc,68);assert.equal(saved[1].args.p_rows[0].state,'charging');
  console.log('PASS XLSX imports: preview before save, matched plate, ignored personal fields, station mapping, active SOC');

  const sheetsCalls=[], config={SHIFT_SHEET_ID:'test-sheet',SHIFT_SHEET_TAB:'T65',SHIFT_SHEET_TIME_COLUMN:'A',SHIFT_SHEET_PLATE_COLUMN:'B',SHIFT_SHEET_CLIENT_ID:'mock-id',SHIFT_SHEET_CLIENT_SECRET:'mock-secret',SHIFT_SHEET_REFRESH_TOKEN:'mock-refresh'};
  const previous=Object.fromEntries(Object.keys(config).map(key=>[key,process.env[key]]));
  const expected=new Date(Date.now()-1000);expected.setMilliseconds(0);
  const serial=(expected.valueOf()+7*3600000-Date.UTC(1899,11,30))/86400000;
  const originalFetch=global.fetch;
  const googleDb={...mockDb,from(table){const query={select:()=>query,eq:()=>query,neq:()=>query,order:()=>query,range:()=>Promise.resolve({data:data[table]??[]}),maybeSingle:()=>Promise.resolve({data:table==='vehicle_shift_sheet_progress'?{next_row:3800}:data[table][0]})};return query;},
    rpc:async(name,args)=>{sheetsCalls.push({name,args});return{data:name==='import_sheet_shift_reports'?args.p_rows.length:null};}};
  try {
    Object.assign(process.env,config);
    let validHeaders=true;
    global.fetch=async (input,opts)=>{
      if(String(input)==='https://oauth2.googleapis.com/token'){
        assert.equal(opts.body.get('grant_type'),'refresh_token');
        return Response.json({access_token:'mock-access'});
      }
      assert.equal(opts.headers.Authorization,'Bearer mock-access');
      assert.deepEqual(input.searchParams.getAll('ranges'),["'T65'!A300:A","'T65'!B300:B","'T65'!A1","'T65'!B1"]);
      return Response.json({valueRanges:[{values:[[serial]]},{values:[['50E-850.77']]},{values:[[validHeaders?'Dấu thời gian':'LX']]},{values:[['BIỂN']]}]});
    };
    const {syncShiftSheet}=loadImport('src/infrastructure/vehicle-signals/googleSheets.ts',{
      'server-only':{},'@/infrastructure/supabase/server':{createServiceRoleClient:()=>googleDb},
      '@/domain/vehicle-signals/observations':load('src/domain/vehicle-signals/observations.ts'),
      './data':{readSignalPages:async get=>(await get(0,999)).data},
    });
    const synced=await syncShiftSheet();assert.equal(synced.saved,1);
    assert.deepEqual(sheetsCalls[0].args.p_rows,[{vehicle_id:driver,reported_at:expected.toISOString()}]);
    assert.equal(sheetsCalls[1].name,'save_shift_sheet_progress');
    validHeaders=false;
    await assert.rejects(syncShiftSheet(),/Tiêu đề cột/);assert.equal(sheetsCalls.length,2);
  } finally {
    global.fetch=originalFetch;
    for(const [key,value] of Object.entries(previous)){if(value===undefined)delete process.env[key];else process.env[key]=value;}
  }
  console.log('PASS Google Sheets sync: read-only two-column request, OAuth refresh, Sheets time conversion, matching and validation before writes');
}
async function main(){
  await bootstrap();station=randomUUID();plan=randomUUID();
  await pg.query("insert into charging_stations(id,code,name,x,y) values($1,'TEST','TEST',1,1)",[station]);
  await pg.query("insert into daily_plans(id,service_date,shift_started_at,shift_ends_at) values($1,$2,now(),now()+interval '12 hours')",[plan,process.env.TEST_AUDIT_FIXES === '1' ? new Date(Date.now()-3600000).toISOString().slice(0,10) : '2099-01-01']);
  imports['@/features/evidence/earlyProofErrors']=load('src/features/evidence/earlyProofErrors.ts');
  const photos=load('src/app/api/v1/tasks/[taskId]/photos/route.ts'), confirm=load('src/app/api/v1/tasks/[taskId]/confirm/route.ts'), opRoute=load('src/app/api/v1/photo-operation/route.ts');
  const server=http.createServer((req,res)=>auth.run(req.headers['x-test-actor'],async()=>{
    try{const parts=req.url.split('/'),request=new Request(`http://localhost${req.url}`,{method:req.method,headers:req.headers,...(req.method==='GET'?{}:{body:Readable.toWeb(req),duplex:'half'})}),result=parts.at(-1)==='photo-operation'?await opRoute[req.method](request):await(parts.at(-1)==='photos'?photos:confirm).POST(request,{params:Promise.resolve({taskId:parts.at(-2)})});res.writeHead(result.status,Object.fromEntries(result.headers));res.end(Buffer.from(await result.arrayBuffer()));}
    catch(error){res.writeHead(500);res.end(JSON.stringify({error:error.message}));}
  }));
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));base=`http://127.0.0.1:${server.address().port}`;
  try {
    if (process.argv.includes('--receiving-only')) {
      await vehicleReceivingControl();
    } else {
      await faults(); await vehicleReceivingControl();
      // Historical signal fixtures deliberately use 2099. They run separately;
      // current-shift HTTP/load fixtures now enforce the real 08:00 boundary.
      if (process.env.TEST_AUDIT_FIXES !== '1') await vehicleSignals();
      // This mode exercises receipts, evidence and capacity against the new PA
      // ledger. Spreadsheet/Sheets transport is a separate fixture suite.
      if (process.env.TEST_OPERATING_PLANS !== '1') await vehicleSignalImports();
      if (!process.argv.includes('--faults-only')) for (const n of [20,30,100]) for (const count of [1,5]) await scenario(n,count);
    }
  }
  finally{await new Promise(resolve=>server.close(resolve));await pg.close();}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
