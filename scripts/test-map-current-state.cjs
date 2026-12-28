const fs=require('node:fs'),path=require('node:path'),Module=require('node:module'),assert=require('node:assert/strict'),ts=require('typescript');
function load(file,overrides={}){const name=path.resolve(file),m=new Module(name,module);m.filename=name;m.paths=Module._nodeModulePaths(path.dirname(name));m.require=id=>id==='server-only'?{}:overrides[id]??(id.startsWith('@/')?load('src/'+id.slice(2)+'.ts',overrides):require(id));m._compile(ts.transpileModule(fs.readFileSync(name,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,name);return m.exports;}
(async()=>{
 const {projectStaffLocations,syncMapStaffWithTasks}=load('src/domain/map/staffLocations.ts');
 const task={status:'nhan_xe_dau_ben',assigned_profile_id:'driver',from_depot_id:'depot',to_station_id:'new-station',routing:{},vehicles:{license_plate:'TEST'}};
 const receive={id:'receive',task_id:'task',event_type:'transition',occurred_at:'2026-12-27T13:23:00Z',to_status:'nhan_xe_dau_ben',actor_profile_id:'driver',profiles:{full_name:'Test driver'},dispatch_tasks:task,metadata:{route_snapshot:{station_id:'old-station',depot_id:'old-depot'}}};
 let rows=projectStaffLocations([receive]);assert.equal(rows.length,1);assert.equal(rows[0].kind,'outbound');assert.equal(rows[0].stationId,'new-station');assert.equal(rows[0].depotId,'depot');
 const staleRows=rows;
 const reset={...task,status:'chua_sac'};const rollback={...receive,id:'rollback',event_type:'rollback',occurred_at:'2026-12-27T13:32:00Z',actor_profile_id:'admin',to_status:'chua_sac',dispatch_tasks:reset};
 assert.deepEqual(projectStaffLocations([{...receive,dispatch_tasks:reset},rollback]),[],'Rollback must remove the historical route and must not locate the admin');
 assert.deepEqual(syncMapStaffWithTasks(staleRows,[{id:'task',...reset}]),[],'Task realtime must hide a stale map response immediately');
 assert.deepEqual(syncMapStaffWithTasks(staleRows,[]),[]);
 assert.deepEqual(projectStaffLocations([{...receive,dispatch_tasks:{...task,status:'qua_han'}}]),[]);
 assert.deepEqual(projectStaffLocations([{...receive,dispatch_tasks:{...task,status:'nhan_tram_sac',assigned_profile_id:'different-driver'}}]),[]);
 rows=projectStaffLocations([{...receive,dispatch_tasks:{...task,status:'nhan_tram_sac'}}]);assert.equal(rows[0].kind,'inbound','Direction follows current task state');
 rows=projectStaffLocations([{...receive,to_status:'giao_tram_sac',dispatch_tasks:{...task,status:'giao_tram_sac',assigned_profile_id:null}}]);assert.equal(rows[0].kind,'station');
 const retake={...receive,id:'return',occurred_at:'2026-12-27T14:00:00Z',to_status:'nhan_tram_sac',dispatch_tasks:{...task,status:'nhan_tram_sac'}};
 rows=projectStaffLocations([receive,retake]);assert.equal(rows.length,1);assert.equal(rows[0].kind,'inbound');
 const reroute={id:'task',...task,to_station_id:'third-station',routing:{origin_station_id:'transfer-origin'}};
 rows=syncMapStaffWithTasks(staleRows,[reroute]);assert.equal(rows[0].stationId,'third-station');assert.equal(rows[0].originStationId,'transfer-origin');
 const record={daily_plans:[{id:'plan'}],charging_stations:[{id:'new-station',is_active:true},{id:'hidden',is_active:false}],plan_route_ends:[{daily_plan_id:'plan',charging_station_id:'new-station',overnight_depot_id:'depot'}],depots:[{id:'depot'}],task_events:[{...receive,dispatch_tasks:{...reset,daily_plan_id:'plan'}}, {...rollback,dispatch_tasks:{...reset,daily_plan_id:'plan'}}],operational_alerts:[]};
 const pick=(r,k)=>k.split('.').reduce((v,key)=>v?.[key],r);
 const db={rpc:async()=>({data:record.task_events.map(row=>({id:row.id})),error:null}),from(table){let rows=record[table];assert.ok(rows,table);const q={select:()=>q,order:()=>q,limit(n){rows=rows.slice(0,n);return q;},eq(k,v){rows=rows.filter(r=>pick(r,k)===v);return q;},in(k,v){rows=rows.filter(r=>v.includes(pick(r,k)));return q;},is(k,v){rows=rows.filter(r=>pick(r,k)===v);return q;},maybeSingle:async()=>({data:rows[0]??null,error:null}),then(a,b){return Promise.resolve({data:rows,error:null}).then(a,b);}};return q;}};
 const {GET}=load('src/app/api/v1/map/yard/route.ts',{'@/infrastructure/operating-plans/currentPlan':{operatingPlanQuery:(db,columns)=>db.from('daily_plans').select(columns).limit(1)},'@/infrastructure/supabase/server':{createServiceRoleClient:()=>db},'@/infrastructure/auth/getCurrentUserContext':{getCurrentUserContext:async()=>({userId:'admin',role:'admin'}),UnauthenticatedError:class extends Error{}},'@/infrastructure/operating-plans/stationAccess':{assignedStationIds:async()=>[]}});
 const response=await GET(),body=await response.json();assert.equal(response.status,200);assert.deepEqual(body.staffLocations,[]);assert.deepEqual(body.stations.map(r=>r.id),['new-station']);
 console.log('PASS map: rollback removes routes in API and realtime; no admin movement; current owner/direction/destination; handover removes line; retake deduplicated; retired unused points hidden');
})().catch(e=>{console.error(e);process.exitCode=1});
