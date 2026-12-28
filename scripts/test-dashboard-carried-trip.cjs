const fs=require('node:fs'),path=require('node:path'),Module=require('node:module'),assert=require('node:assert/strict'),ts=require('typescript');
const ids=Array.from({length:8},(_,i)=>`00000000-0000-4000-8000-${String(i+1).padStart(12,'0')}`);
let role='lai_xe',failActive=false,ended=false;
const current={id:ids[0],daily_plan_id:'new',task_type:'di_chuyen',status:'chua_sac',assigned_profile_id:null,vehicle_id:'v1',to_station_id:'station',daily_plans:{service_date:'2026-12-27'}};
const old={...current,id:ids[1],daily_plan_id:'old',status:'nhan_xe_dau_ben',assigned_profile_id:'driver',vehicles:{license_plate:'TEST-OLD'},daily_plans:{service_date:'2026-12-25'}};
const others=[{...old,id:ids[2],assigned_profile_id:'other'},{...old,id:ids[3],status:'hoan_thanh'},{...old,id:ids[4],task_type:'ve_sinh'},{...old,id:ids[5],status:'nhan_tram_sac'}];
const db={from(table){let rows=table==='daily_plans'?[{id:'new',service_date:'2026-12-27',source_name:'PA1'}]:[current,{...old,status:ended?'giao_tram_sac':old.status},...others];let isActive=false;
 const resolve=()=>isActive&&failActive?{data:null,error:{message:'offline'}}:{data:rows,error:null};
 const q={select:()=>q,order:()=>q,limit:n=>(rows=rows.slice(0,n),q),eq(k,v){if(k==='assigned_profile_id')isActive=true;rows=rows.filter(r=>r[k]===v);return q;},neq(k,v){rows=rows.filter(r=>r[k]!==v);return q;},in(k,v){rows=rows.filter(r=>v.includes(r[k]));return q;},or(){return q;},range(a,b){rows=rows.slice(a,b+1);return Promise.resolve(resolve());},maybeSingle(){return Promise.resolve({data:rows[0]??null,error:null});},then(a,b){return Promise.resolve(resolve()).then(a,b);}};return q;
}};
function load(file){const filename=path.resolve(file),m=new Module(filename,module);m.filename=filename;m.paths=Module._nodeModulePaths(path.dirname(filename));m.require=id=>id==='@/infrastructure/operating-plans/currentPlan'?{operatingPlanQuery:(db,columns)=>db.from('daily_plans').select(columns).limit(1)}:id==='@/infrastructure/supabase/server'?{createServiceRoleClient:()=>db}:id==='@/infrastructure/auth/getCurrentUserContext'?{getCurrentUserContext:async()=>({userId:'driver',role}),UnauthenticatedError:class extends Error{}}:id==='@/infrastructure/operating-plans/stationAccess'?{assignedStationIds:async()=>['station']}:id==='@/infrastructure/vehicle-signals/receivingControls'?{loadReceivingControls:async()=>new Map()}:require(id);m._compile(ts.transpileModule(fs.readFileSync(filename,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,filename);return m.exports;}
(async()=>{
 const {GET}=load('src/app/api/v1/dashboard/tasks/route.ts');const call=id=>GET(new Request('http://local/tasks'+(id?'?ids='+id:'')));
 let response=await call(),body=await response.json();assert.equal(response.status,200);assert.deepEqual(body.tasks.map(r=>r.id).sort(),[ids[0],ids[1],ids[5]].sort());assert.equal(body.tasks.find(r=>r.id===old.id).previous_shift_date,'2026-12-25');assert.equal(body.tasks[0].previous_shift_date,null);assert.equal(body.plan.id,'new');
 body=await(await call(old.id)).json();assert.equal(body.partial,true);assert.deepEqual(body.tasks.map(r=>r.id),[old.id]);
 ended=true;body=await(await call(old.id)).json();assert.deepEqual(body.tasks,[],'Handover removes the old-shift journey from partial refresh');ended=false;
 role='admin';body=await(await call()).json();assert.deepEqual(body.tasks.map(r=>r.id),[current.id]);
 role='dieu_phoi';body=await(await call()).json();assert.deepEqual(body.tasks.map(r=>r.id),[current.id]);
 role='lai_xe';failActive=true;response=await call();assert.equal(response.status,503);assert.equal((await response.json()).error.code,'ACTIVE_TRIP_QUERY_FAILED');
 const mergeFile=path.resolve('src/features/dispatch-tasks/taskRealtimeMerge.ts'),mod=new Module(mergeFile,module);mod._compile(ts.transpileModule(fs.readFileSync(mergeFile,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText,mergeFile);
 const {patchKnownTask}=mod.exports,rows=[{...old,previous_shift_date:'2026-12-25',updated_at:'2026-12-27T10:00:00Z'},current];
 assert.equal(patchKnownTask(rows,{id:old.id,status:'giao_tram_sac',updated_at:'2026-12-27T09:00:00Z'}),rows,'A stale handover must not remove the active journey');
 assert.deepEqual(patchKnownTask(rows,{id:old.id,status:'giao_tram_sac',updated_at:'2026-12-27T11:00:00Z'}),[current],'Confirmed handover immediately removes the carried journey');
 assert.equal(patchKnownTask(rows,{id:old.id,status:'nhan_tram_sac',updated_at:'2026-12-27T11:00:00Z'}).length,2);
 console.log('PASS carried journey: own outbound/return across shifts visible; no other driver, completed or auxiliary leak; partial and realtime handover clear; stale events ignored; admin/coordinator scope intact; failure is explicit');
})().catch(e=>{console.error(e);process.exitCode=1;});
