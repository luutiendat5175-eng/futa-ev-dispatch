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
  await pg.exec(`create role anon; create role authenticated; create role service_role; create schema auth;
    create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claim.sub',true),''),nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'sub')::uuid $$;`);
  let core = fs.readFileSync('supabase/migrations/202608120001_dispatch_core.sql', 'utf8').split('alter table public.profiles enable row level security;')[0];
  core = core.replace('create extension if not exists pgcrypto;', ''); await pg.exec(core);
  const attendance = fs.readFileSync('supabase/migrations/202608120009_attendance_sessions.sql','utf8').split('alter table public.work_sessions enable row level security;')[0];
  await pg.exec(attendance);
  await pg.exec(`create table public.employee_station_base_assignments(id uuid primary key default gen_random_uuid(),profile_id uuid,charging_station_id uuid,is_active boolean default true);
    create function public.record_priority_violation_for_claim(uuid,uuid) returns void language sql as $$ select $$;`);
  await pg.exec(fn('supabase/migrations/202608160019_operating_date_and_claim_repair.sql','can_access_station'));
  for (const name of ['claim_dispatch_task','transition_dispatch_task']) await pg.exec(fn('supabase/migrations/202608190023_fast_turnaround_and_attendance.sql',name));
  for (const file of ['202612080001_google_drive_photo_index.sql','202612160001_atomic_drive_task_proof.sql','202612160002_early_photo_upload.sql','202612160003_single_photo_operation.sql']) await pg.exec(fs.readFileSync(`supabase/migrations/${file}`,'utf8'));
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
  const body=confirmBody([recovered.body.uploadId]);const first=await post(user.actor,user.task,'confirm',body);assert.equal(first.status,200);const replay=await post(user.actor,user.task,'confirm',{...body,requestId:randomUUID()});assert.equal(replay.status,200);assert.equal(first.body.event.id,replay.body.event.id);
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
async function main(){
  await bootstrap();station=randomUUID();plan=randomUUID();
  await pg.query("insert into charging_stations(id,code,name,x,y) values($1,'TEST','TEST',1,1)",[station]);
  await pg.query("insert into daily_plans(id,service_date,shift_started_at,shift_ends_at) values($1,'2099-01-01',now(),now()+interval '12 hours')",[plan]);
  imports['@/features/evidence/earlyProofErrors']=load('src/features/evidence/earlyProofErrors.ts');
  const photos=load('src/app/api/v1/tasks/[taskId]/photos/route.ts'), confirm=load('src/app/api/v1/tasks/[taskId]/confirm/route.ts'), opRoute=load('src/app/api/v1/photo-operation/route.ts');
  const server=http.createServer((req,res)=>auth.run(req.headers['x-test-actor'],async()=>{
    try{const parts=req.url.split('/'),request=new Request(`http://localhost${req.url}`,{method:req.method,headers:req.headers,...(req.method==='GET'?{}:{body:Readable.toWeb(req),duplex:'half'})}),result=parts.at(-1)==='photo-operation'?await opRoute[req.method](request):await(parts.at(-1)==='photos'?photos:confirm).POST(request,{params:Promise.resolve({taskId:parts.at(-2)})});res.writeHead(result.status,Object.fromEntries(result.headers));res.end(Buffer.from(await result.arrayBuffer()));}
    catch(error){res.writeHead(500);res.end(JSON.stringify({error:error.message}));}
  }));
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));base=`http://127.0.0.1:${server.address().port}`;
  try{await faults();if(!process.argv.includes('--faults-only'))for(const n of [20,30,100])for(const count of [1,5])await scenario(n,count);}
  finally{await new Promise(resolve=>server.close(resolve));await pg.close();}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
