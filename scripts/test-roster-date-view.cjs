const assert=require('node:assert/strict'),{loadTs}=require('./lib/load-ts.cjs');
const {operatingView,importVisibility}=loadTs('src/domain/operating-plans/viewContext.ts');
(async()=>{
 assert.deepEqual(operatingView(null,new Date('2026-12-28T23:00:00Z')),{operatingDate:'2026-12-28',viewDate:'2026-12-28',readOnly:false});
 const future=operatingView('2026-12-29',new Date('2026-12-28T23:00:00Z'));assert.equal(future.readOnly,true);
 assert.equal(operatingView('2026-12-29',new Date('2026-12-29T01:00:00Z')).readOnly,false);
 const {inOperatingNight}=loadTs('src/domain/vehicle-signals/observations.ts');
 assert.equal(inOperatingNight('2026-12-29T18:00:00+07:00','2026-12-29'),true);
 assert.equal(inOperatingNight('2026-12-30T07:59:00+07:00','2026-12-29'),true);
 assert.equal(inOperatingNight('2026-12-28T23:00:00+07:00','2026-12-29'),false);
 assert.throws(()=>operatingView('2026-02-30'),/Ngày Bảng tài/);
 assert.match(importVisibility('2026-12-29',new Date('2026-12-28T23:00:00Z')).message,/28\/12\/2026/);
 let role='admin',stationIds=['station'],calls=0;
 const now=operatingView().operatingDate,next=new Date(Date.parse(now)+86400000).toISOString().slice(0,10);
 const fixture={daily_plans:[{id:'future',service_date:next}],daily_vehicle_schedules:Array.from({length:202},(_,i)=>({id:'s'+i,daily_plan_id:'future',vehicle_id:'v'+i,earliest_departure_at:next+'T22:00:00Z',lct_at:next+'T20:00:00Z',roster_sequence:i+1,plan_route_end_id:'end',plan_route_ends:{route_code:'65',route_name:'Test',route_end_name:'Test end',charging_station_id:'station',overnight_depot_id:'depot',depots:{name:'Test depot'},charging_stations:{name:'Test station'}},vehicles:{license_plate:'TEST'+i}})),dispatch_tasks:Array.from({length:202},(_,i)=>({id:'t'+i,daily_plan_id:'future',daily_vehicle_schedule_id:'s'+i,task_type:'di_chuyen',status:'chua_sac',updated_at:new Date().toISOString(),to_station_id:'station',from_depot_id:'depot',depots:{name:'Test depot'},charging_stations:{name:'Test station'},routing:{}}))};
 const db={from(table){let rows=fixture[table]??[];const q={select:()=>q,order:()=>q,limit:()=>q,eq(k,v){rows=rows.filter(r=>r[k]===v);return q},neq(k,v){rows=rows.filter(r=>r[k]!==v);return q},range(a,b){rows=rows.slice(a,b+1);return q},maybeSingle:async()=>({data:rows[0]??null,error:null}),then(a,b){return Promise.resolve({data:rows,error:null}).then(a,b)}};return q}};
 const {GET}=loadTs('src/app/api/v1/dashboard/roster/route.ts',{'@/infrastructure/supabase/server':{createServiceRoleClient:()=>db},'@/infrastructure/auth/getCurrentUserContext':{getCurrentUserContext:async()=>({userId:'test',role}),UnauthenticatedError:class extends Error{}},'@/infrastructure/operating-plans/stationAccess':{assignedStationIds:async()=>stationIds},'@/infrastructure/vehicle-signals/receivingControls':{loadReceivingControls:async()=>new Map()},'@/infrastructure/vehicle-signals/data':{signalSchemaMissing:()=>false,readSignalPages:async factory=>{calls++;return (await factory(0,999)).data},loadVehicleSignals:async()=>({handoverFeedActive:false,signalFor:()=>null})}});
 let result=await(await GET(new Request('http://test/roster'))).json();assert.equal(result.context.reason,'NO_PLAN');assert.match(result.context.message,/Chưa có Bảng tài/);
 result=await(await GET(new Request('http://test/roster?serviceDate='+next))).json();assert.equal(result.context.readOnly,true);assert.equal(result.routes[0].ends[0].rows.length,202);
 for(role of ['dieu_phoi','lai_xe']){stationIds=[];result=await(await GET(new Request('http://test/roster?serviceDate='+next))).json();assert.equal(result.routes.length,0);assert.equal(result.context.reason,'NO_ASSIGNMENT');}
 role='admin';assert.equal((await GET(new Request('http://test/roster?serviceDate=wrong'))).status,400);
 const {readApiJson}=loadTs('src/shared/http/readApiJson.ts');await assert.rejects(()=>readApiJson(new Response('Request Entity Too Large',{status:413})),/quá lớn/);await assert.rejects(()=>readApiJson(new Response('<html>Error</html>',{status:504})),/Chưa nhận được/);
 const {operationError}=loadTs('src/shared/errors/operationError.ts');assert.equal(operationError({message:'TASK_ROLLBACK_STATION_FORBIDDEN'}).status,403);assert.ok(!operationError({message:'private SQL details'}).message.includes('SQL'));assert.equal(operationError({code:'42501'}).status,403);
 const originalNow=Date.now,dates=[];
 const sheetDb={from(table){const q={select:()=>q,eq(key,value){if(table==='daily_plans'&&key==='service_date')dates.push(value);return q},maybeSingle:async()=>({data:null,error:null})};return q}};
 const keys={SHIFT_SHEET_ID:'test-sheet',SHIFT_SHEET_TAB:'T65',SHIFT_SHEET_TIME_COLUMN:'A',SHIFT_SHEET_PLATE_COLUMN:'B'};
 const previous=Object.fromEntries(Object.keys(keys).map(key=>[key,process.env[key]]));Object.assign(process.env,keys);
 try {
  const {syncShiftSheet}=loadTs('src/infrastructure/vehicle-signals/googleSheets.ts',{'@/infrastructure/supabase/server':{createServiceRoleClient:()=>sheetDb}});
  for(const time of ['2026-12-29T06:00:00+07:00','2026-12-29T20:00:00+07:00']){Date.now=()=>Date.parse(time);await syncShiftSheet();}
  assert.deepEqual(dates,['2026-12-28','2026-12-29'],'Automatic Sheet sync must use the same evening date as the app');
 } finally {Date.now=originalNow;for(const key of Object.keys(keys)){if(previous[key]===undefined)delete process.env[key];else process.env[key]=previous[key];}}
 console.log('PASS dated roster: 202 future rows visible read-only; current-day absence explicit; scoped roles; 08:00 boundary; invalid dates; non-JSON and safe error messages');
})().catch(error=>{console.error(error);process.exitCode=1});
