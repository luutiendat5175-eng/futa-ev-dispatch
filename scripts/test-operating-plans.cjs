const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { PGlite } = require(path.resolve('artifacts/vehicle-receiving-test-runtime/node_modules/@electric-sql/pglite'));
const pg = new PGlite();
const scalar = async (sql, values = []) => (await pg.query(sql, values)).rows[0]?.value;

async function main() {
  await pg.exec(`create role anon; create role authenticated; create role service_role; create schema auth;
    create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;`);
  const core = fs.readFileSync('supabase/migrations/202608120001_dispatch_core.sql','utf8')
    .split('alter table public.profiles enable row level security;')[0].replace('create extension if not exists pgcrypto;', '');
  await pg.exec(core);
  await pg.exec("alter type dispatch_task_status add value if not exists 'qua_han'");
  await pg.exec(fs.readFileSync('supabase/migrations/202608120009_attendance_sessions.sql','utf8').split('alter table public.work_sessions enable row level security;')[0]);
  await pg.exec(`create table employee_station_base_assignments(profile_id uuid,charging_station_id uuid,is_active boolean default true);
    create table vehicle_shift_feed_updates(daily_plan_id uuid primary key,changed_at timestamptz default clock_timestamp());
    create function record_priority_violation_for_claim(uuid,uuid) returns void language sql as $$ select $$;
    alter table daily_vehicle_schedules add column roster_sequence integer;`);
  await pg.exec(fs.readFileSync('supabase/migrations/202608140011_versioned_overnight_plan_config.sql','utf8'));
  await pg.exec(fs.readFileSync('supabase/migrations/202608150012_loop_route_end_keys.sql','utf8'));
  for(const file of ['202612080001_google_drive_photo_index.sql','202612160001_atomic_drive_task_proof.sql','202612160002_early_photo_upload.sql','202612160003_single_photo_operation.sql']) await pg.exec(fs.readFileSync('supabase/migrations/'+file,'utf8'));
  await pg.exec(fs.readFileSync('supabase/migrations/202612220001_vehicle_receiving_controls.sql','utf8'));
  // A populated database, including legacy photos, is part of the rollout test.
  const oldDriver=randomUUID(), oldStation=randomUUID(), oldPlan=randomUUID(), oldVehicle=randomUUID(), oldTask=randomUUID();
  await pg.query('insert into auth.users values($1)',[oldDriver]);
  await pg.query("insert into profiles(id,employee_code,full_name,role) values($1,'LEGACY','Dữ liệu cũ','lai_xe')",[oldDriver]);
  await pg.query("insert into charging_stations(id,code,name,x,y) values($1,'OLD','Trạm cũ',1,1)",[oldStation]);
  await pg.query("insert into daily_plans(id,service_date,shift_started_at,shift_ends_at) values($1,'2098-01-01',now(),now()+interval '12 hours')",[oldPlan]);
  await pg.query("insert into vehicles(id,license_plate) values($1,'50E00000')",[oldVehicle]);
  await pg.query("insert into dispatch_tasks(id,daily_plan_id,vehicle_id,to_station_id,status) values($1,$2,$3,$4,'hoan_thanh')",[oldTask,oldPlan,oldVehicle,oldStation]);
  const events=[];
  for(const [index,from,to] of [[0,'chua_sac','nhan_xe_dau_ben'],[1,'nhan_xe_dau_ben','giao_tram_sac'],[2,'giao_tram_sac','nhan_tram_sac'],[3,'nhan_tram_sac','hoan_thanh']]) {
    events.push(await scalar("insert into task_events(task_id,event_type,from_status,to_status,actor_profile_id,latitude,longitude,occurred_at) values($1,'transition',$2,$3,$4,0,0,$5) returning id value",[oldTask,from,to,oldDriver,`2098-01-01T14:${index}0:00Z`]));
  }
  await pg.query("insert into task_event_photos(task_event_id,storage_path,mime_type,bytes,captured_at,latitude,longitude) values($1,'legacy-proof.webp','image/webp',1000,now(),0,0)",[events[1]]);
  await pg.exec("insert into overnight_plan_configs(version,effective_from,source_name) values(1,'2020-01-01',repeat('x',180))");
  await pg.exec(fs.readFileSync('supabase/migrations/202612220003_multiple_operating_plans.sql','utf8'));
  console.log('PASS operating-plan migration compiles');
  assert.equal(await scalar("select count(*)::int value from dispatch_trips where task_id=$1 and state='completed' and legacy and distance_km is null",[oldTask]),2);
  assert.equal(await scalar("select count(*)::int value from task_event_photos where storage_path='legacy-proof.webp'"),1);
  assert.equal(await scalar('select count(*)::int value from task_events where task_id=$1',[oldTask]),4);
  assert.equal(await scalar('select char_length(name) value from overnight_plan_configs where version=1'),120);
  // Older deployed code omits the new name column until the app is deployed.
  await pg.exec("insert into overnight_plan_configs(version,effective_from,source_name) values(2,'2020-01-01','Old importer')");
  assert.equal(await scalar('select name value from overnight_plan_configs where version=2'),'Old importer');
  console.log('PASS populated migration: two historical trips, blank unknown km, preserved events/photos and old importer compatibility');
  const admin=randomUUID(), driver=randomUUID(), second=randomUUID(), depot=randomUUID();
  const a=randomUUID(), b=randomUUID(), c=randomUUID();
  for(const [id,code,role] of [[admin,'ADMIN','admin'],[driver,'LX1','lai_xe'],[second,'LX2','lai_xe']]){
    await pg.query('insert into auth.users values($1)',[id]);
    await pg.query('insert into profiles(id,employee_code,full_name,role) values($1,$2,$2,$3)',[id,code,role]);
    await pg.query('insert into work_sessions(profile_id) values($1)',[id]);
  }
  await pg.query("insert into depots(id,code,name,x,y) values($1,'DEPOT','Bãi gốc',1,1)",[depot]);
  for(const [id,code] of [[a,'A'],[b,'B'],[c,'C']])await pg.query('insert into charging_stations(id,code,name,x,y) values($1,$2,$2,1,1)',[id,code]);
  for(const id of [driver,second])await pg.query('insert into employee_station_base_assignments values($1,$2,true)',[id,a]);
  await pg.exec("insert into vehicle_types(code,charge_minutes) values('B30',60)");
  async function config(name, station, km, patch = {}) {
    return scalar('select save_overnight_scenario($1,$2,$3,$4,$5,$6) value',[
      admin,name,'2026-01-01','test.xlsx',JSON.stringify([{
        route_code:'65',route_name:'65',route_end_name:'Bến',route_end_key:'Bến',overnight_depot_id:depot,charging_station_id:station,
        planned_vehicle_count:10,mobilization_minutes:20,buffer_minutes:10,outbound_km:km,return_km:km+1,...patch,
      }]),JSON.stringify([[a,b],[b,a],[a,c],[b,c],[c,a],[c,b]].map(([from,to])=>({from_station_id:from,to_station_id:to,distance_km:7,travel_minutes:15}))),
    ]);
  }
  const pa1=await config('PA1',a,10),pa2=await config('PA2',b,20),pa3=await config('PA3',c,30);
  await pg.query('select set_default_overnight_scenario($1,$2)',[admin,pa1]);
  const plan=(await scalar('select to_jsonb(snapshot_active_overnight_config($1,$2)) value',['2099-01-01',admin])).id;
  const end=await scalar('select id value from plan_route_ends where daily_plan_id=$1',[plan]);
  const vehicle=randomUUID(), schedule=randomUUID(), task=randomUUID();
  await pg.query("insert into vehicles(id,license_plate,vehicle_type_code) values($1,'50E12345','B30')",[vehicle]);
  await pg.query("insert into daily_vehicle_schedules(id,daily_plan_id,vehicle_id,plan_route_end_id,earliest_departure_at,lct_at) values($1,$2,$3,$4,'2099-01-02T00:00Z','2099-01-01T22:00Z')",[schedule,plan,vehicle,end]);
  await pg.query('insert into dispatch_tasks(id,daily_plan_id,daily_vehicle_schedule_id,vehicle_id,from_depot_id,to_station_id,assigned_profile_id) values($1,$2,$3,$4,$5,$6,$7)',[task,plan,schedule,vehicle,depot,a,driver]);
  const act=async(actor,status)=>{
    await pg.query("select set_config('request.jwt.claim.sub',$1,false)",[actor]);
    return scalar('select to_jsonb(transition_dispatch_task($1,$2,0,0)) value',[task,status]);
  };
  const proof=async(actor,status,next,targetTask=task)=>{
    const op=await scalar('select open_photo_operation($1,$2,$3) value',[actor,targetTask,status]);
    const reserved=await scalar('select reserve_operation_photo($1,$2,$3,$4,$5,0,0,1) value',[actor,targetTask,op.id,status,'1'.repeat(64)]);
    await pg.query("update task_photo_uploads set state='uploaded',drive_file_id=$2,mime_type='image/webp',bytes=1000 where id=$1",[reserved.upload.id,randomUUID()]);
    const request=randomUUID();
    const commit=()=>scalar('select commit_operation_task_proof($1,$2,$3,$4,$5,$6,$7::uuid[]) value',[actor,targetTask,op.id,request,status,next,[reserved.upload.id]]);
    const result=await commit();
    assert.equal(result.task.status,next); assert.equal(result.photoCount,1);
    assert.equal((await commit()).event.id,result.event.id,'Replaying a proof cannot count another trip');
    return result;
  };
  const preview=id=>scalar('select apply_overnight_scenario($1,$2,$3,true) value',[admin,id,'2099-01-01']);
  const apply=async(id,token)=>(await scalar('select apply_overnight_scenario($1,$2,$3,false,$4) value',[admin,id,'2099-01-01',token??(await preview(id)).token]));
  await assert.rejects(scalar('select apply_overnight_scenario($1,$2,$3,true) value',[driver,pa2,'2099-01-01']),/PLAN_FORBIDDEN/);
  await act(driver,'nhan_xe_dau_ben');
  const trip=await scalar('select id value from dispatch_trips where task_id=$1',[task]);
  await apply(pa2);
  assert.equal(await scalar('select id value from dispatch_trips where task_id=$1 and state=\'active\'',[task]),trip);
  assert.equal(await scalar('select distance_km value from dispatch_trips where id=$1',[trip]),'20.00');
  assert.equal(await scalar('select to_station_id value from dispatch_tasks where id=$1',[task]),b);
  assert.equal(await scalar('select from_depot_id value from dispatch_tasks where id=$1',[task]),depot);
  await act(driver,'giao_tram_sac');
  await apply(pa1);
  assert.equal(await scalar("select count(*)::int value from dispatch_trips where task_id=$1 and state='completed'",[task]),1);
  assert.equal(await scalar('select to_station_id value from dispatch_tasks where id=$1',[task]),b,'A parked vehicle stays at its actual station');
  assert.equal(await scalar("select routing->>'transfer_station_id' value from dispatch_tasks where id=$1",[task]),a);
  await assert.rejects(act(second,'nhan_tram_sac'),/TASK_TRANSFER_REQUIRED/);
  await proof(second,'giao_tram_sac','nhan_xe_dau_ben');
  const transfer=await scalar("select id value from dispatch_trips where task_id=$1 and state='active'",[task]);
  assert.equal(await scalar('select kind value from dispatch_trips where id=$1',[transfer]),'transfer');
  await apply(pa3);
  assert.equal(await scalar("select id value from dispatch_trips where task_id=$1 and state='active'",[task]),transfer);
  await proof(second,'nhan_xe_dau_ben','giao_tram_sac');
  assert.equal(await scalar('select to_name value from dispatch_trips where id=$1',[trip]),'B','Completed endpoints remain immutable');
  assert.equal(await scalar('select distance_km value from dispatch_trips where id=$1',[trip]),'20.00');
  await act(driver,'nhan_tram_sac');
  const returning=await scalar("select id value from dispatch_trips where task_id=$1 and state='active'",[task]);
  await apply(pa1);
  assert.equal(await scalar('select from_name value from dispatch_trips where id=$1',[returning]),'C','A return in progress keeps its actual origin');
  await act(driver,'hoan_thanh');
  assert.equal(await scalar("select count(*)::int value from dispatch_trips where task_id=$1 and state='completed'",[task]),3);
  assert.equal(await scalar('select distance_km value from dispatch_trips where id=$1',[returning]),'31.00');
  await pg.query('select adjust_trip_distance($1,$2,2,$3)',[admin,trip,'Đi vòng do sự cố']);
  assert.equal(await scalar('select distance_km+adjustment_km value from dispatch_trips where id=$1',[trip]),'22.00');
  console.log('PASS PA1 → PA2 → PA1 → PA3: one rerouted trip, physical station transfers, independent drivers, immutable completed work, original return depot and distance adjustments');
  const firstEvent = await scalar("select metadata->'route_snapshot' value from task_events where task_id=$1 and to_status='giao_tram_sac' order by occurred_at limit 1",[task]);
  assert.equal(firstEvent.station_id,b,'History preserves the actual station before another PA is applied');
  const paRevision=await config('PA1',a,12);
  assert.equal(await scalar("select id value from overnight_plan_configs where status='active'"),pa1,'Saving another revision cannot change the default');
  assert.equal(await scalar('select operating_config_id value from daily_plans where id=$1',[plan]),pa1);
  await assert.rejects(scalar('select set_default_overnight_scenario($1,$2) value',[driver,pa2]),/PLAN_FORBIDDEN/);
  const incomplete=await config('Missing distance',a,10,{outbound_km:null});
  await assert.rejects(preview(incomplete),/PLAN_DISTANCE_REQUIRED/);
  await assert.rejects(scalar('select set_default_overnight_scenario($1,$2) value',[admin,incomplete]),/PLAN_DISTANCE_REQUIRED/);
  const otherEnd=await config('Wrong end',a,10,{route_end_key:'Other'});
  await assert.rejects(preview(otherEnd),/PLAN_MISSING_ENDS/);
  const otherDepot=randomUUID();
  await pg.query("insert into depots(id,code,name,x,y) values($1,'OTHER','Bãi khác',1,1)",[otherDepot]);
  const wrongDepot=await config('Wrong depot',a,10,{overnight_depot_id:otherDepot});
  await assert.rejects(preview(wrongDepot),/PLAN_DEPOT_CHANGED/);
  const stale=await preview(paRevision);
  await pg.query('update dispatch_tasks set updated_at=clock_timestamp() where id=$1',[task]);
  await assert.rejects(apply(paRevision,stale.token),/PLAN_PREVIEW_CHANGED/);
  const newDate='2099-01-03';
  const newPreview=await scalar('select apply_overnight_scenario($1,$2,$3,true) value',[admin,pa2,newDate]);
  assert.equal(newPreview.newShift,true);
  await scalar('select apply_overnight_scenario($1,$2,$3,false,$4) value',[admin,pa2,newDate,newPreview.token]);
  assert.equal(await scalar('select version value from daily_plans where service_date=$1',[newDate]),1);
  assert.equal(await scalar("select (shift_started_at at time zone 'Asia/Ho_Chi_Minh')::text value from daily_plans where service_date=$1",[newDate]),newDate+' 20:00:00');
  const newBus=randomUUID();
  await pg.query("insert into vehicles(id,license_plate,vehicle_type_code) values($1,'50E99999','B30')",[newBus]);
  await pg.query("select set_config('request.jwt.claim.sub',$1,false)",[admin]);
  await scalar('select replace_route_roster($1,$2,$3) value',[plan,'65',JSON.stringify([
    {vehicle_id:newBus,plan_route_end_id:end,earliest_departure_at:'2099-01-02T00:00Z',lct_at:'1999-01-01T00:00Z',roster_sequence:2},
  ])]);
  assert.equal(await scalar("select lct_at::text value from daily_vehicle_schedules where vehicle_id=$1",[newBus]),'2099-01-01 22:30:00+00','Roster reimport recalculates against the current PA, ignoring stale LCT');
  assert.equal(await scalar("select count(*)::int value from dispatch_trips where task_id=$1 and state='completed'",[task]),3,'Roster reimport preserves completed trips');
  assert.equal(await scalar("select has_function_privilege('authenticated','public.apply_overnight_scenario(uuid,uuid,date,boolean,text)','execute') value"),false);
  assert.equal(await scalar("select has_function_privilege('authenticated','public.assert_early_photo_access(uuid,uuid,dispatch_task_status)','execute') value"),false);
  const freshTask=await scalar('select id value from dispatch_tasks where vehicle_id=$1',[newBus]);
  const pending=await scalar("select open_photo_operation($1,$2,'chua_sac') value",[driver,freshTask]);
  const upload=await scalar("select reserve_operation_photo($1,$2,$3,'chua_sac',$4,0,0,1) value",[driver,freshTask,pending.id,'2'.repeat(64)]);
  await pg.query("update task_photo_uploads set state='uploaded',drive_file_id=$2,mime_type='image/webp',bytes=1000 where id=$1",[upload.upload.id,randomUUID()]);
  await apply(pa3);
  await assert.rejects(scalar("select commit_operation_task_proof($1,$2,$3,$4,'chua_sac','nhan_xe_dau_ben',$5::uuid[]) value",[driver,freshTask,pending.id,randomUUID(),[upload.upload.id]]),/PHOTO_NOT_READY/);
  assert.equal(await scalar('select count(*)::int value from task_events where task_id=$1',[freshTask]),0,'Stale PA evidence cannot confirm or create work');
  assert.equal(await scalar('select get_open_photo_operation($1) value',[driver]),null,'Stale preparation is cancelled for the next attempt');
  const newPlanId=await scalar('select id value from daily_plans where service_date=$1',[newDate]);
  assert.equal(await scalar('select actor_can_access_plan_station($1,$2,$3) value',[driver,plan,c]),true);
  assert.equal(await scalar('select actor_can_access_plan_station($1,$2,$3) value',[driver,newPlanId,c]),false,'Temporary permissions cannot be used for another shift');
  await pg.exec(fs.readFileSync('supabase/checks/verify_202612220003_operating_plans.sql','utf8'));
  console.log('PASS permissions, immutable route history, draft revisions, incomplete norms, incompatible PA, stale preview, new-shift creation and safe roster reimport');
  console.log('PASS PA change while preparing photos: no stale confirmation, no added trip, retained proof and clean reopening');
  if(process.argv.includes('--numbered')) {
    await pg.query("update overnight_plan_configs set name='PA2_Mất APD' where id=$1",[pa2]);
    await pg.exec(fs.readFileSync('supabase/migrations/202612240001_numbered_operating_scenarios.sql','utf8'));
    assert.equal(await scalar('select count(*)::int value from operating_scenarios'),3,'Historical revisions collapse to PA1/PA2/PA3');
    const families=(await pg.query('select * from operating_scenarios order by number')).rows;
    assert.equal(families[1].label,'Mất APD');
    const sourceRows=(await scalar('select jsonb_agg(to_jsonb(e)) value from overnight_plan_config_ends e where config_id=$1',[pa1]));
    const transfers=await scalar('select jsonb_agg(to_jsonb(e)) value from overnight_plan_transfers e where config_id=$1',[pa1]);
    const save=async(number,station,km,effective='2026-01-01')=>{
      const family=number ? (await pg.query('select * from operating_scenarios where number=$1',[number])).rows[0] : null;
      const expectedNumber=number ?? (await scalar('select max(number)+1 value from operating_scenarios'));
      return scalar('select save_numbered_scenario($1,$2,$3,$4,$5,$6,$7,$8,$9) value',[
        admin,family?.id??null,expectedNumber===1?'Mặc định':'Dự phòng',effective,'test.xlsx',
        JSON.stringify(sourceRows.map(row=>({...row,charging_station_id:station,outbound_km:km,return_km:km+1}))),JSON.stringify(transfers),family?.current_config_id??null,expectedNumber,
      ]);
    };
    const switchTo=async(saved,token)=>{
      if(!token) token=(await scalar('select apply_numbered_scenario($1,$2,$3,$4,true) value',[admin,saved.scenarioId,saved.id,'2099-01-01'])).token;
      return scalar('select apply_numbered_scenario($1,$2,$3,$4,false,$5) value',[admin,saved.scenarioId,saved.id,'2099-01-01',token]);
    };
    const baseline=await save(1,a,10);
    assert.equal(await scalar('select operating_config_id value from daily_plans where id=$1',[plan]),pa3,'Importing a revision cannot switch a running shift');
    await switchTo(baseline);
    await proof(driver,'chua_sac','nhan_xe_dau_ben',freshTask);
    const movingTrip=await scalar("select id value from dispatch_trips where task_id=$1 and state='active'",[freshTask]);
    const departure=await scalar('select started_at::text value from dispatch_trips where id=$1',[movingTrip]);
    const updated=await save(2,b,22);
    assert.equal(updated.revision,2); assert.equal(updated.scenarioId,families[1].id);
    assert.equal(await scalar('select count(*)::int value from operating_scenarios'),3);
    const oldPreview=await scalar('select apply_numbered_scenario($1,$2,$3,$4,true) value',[admin,updated.scenarioId,updated.id,'2099-01-01']);
    const latest=await save(2,b,23);
    await assert.rejects(scalar('select save_numbered_scenario($1,$2,$3,$4,$5,$6,$7,$8,$9) value',[
      admin,updated.scenarioId,'Dự phòng','2026-01-01','stale.xlsx',JSON.stringify(sourceRows),JSON.stringify(transfers),updated.id,2,
    ]),/SCENARIO_VERSION_CHANGED/);
    await assert.rejects(switchTo(updated,oldPreview.token),/SCENARIO_VERSION_CHANGED/);
    await switchTo(latest);
    assert.equal(await scalar("select id value from dispatch_trips where task_id=$1 and state='active'",[freshTask]),movingTrip);
    assert.equal(await scalar('select started_at::text value from dispatch_trips where id=$1',[movingTrip]),departure);
    await proof(driver,'nhan_xe_dau_ben','giao_tram_sac',freshTask);
    assert.equal(await scalar("select count(*)::int value from dispatch_trips where task_id=$1 and state='completed'",[freshTask]),1);
    await proof(second,'giao_tram_sac','nhan_tram_sac',freshTask);
    await switchTo(baseline);
    assert.equal(await scalar('select from_depot_id value from dispatch_tasks where id=$1',[freshTask]),depot);
    await proof(second,'nhan_tram_sac','hoan_thanh',freshTask);
    assert.equal(await scalar("select sum(distance_km)::text value from dispatch_trips where task_id=$1 and state='completed'",[freshTask]),'47.00');
    const oldTrip=(await pg.query('select to_id,distance_km from dispatch_trips where id=$1',[trip])).rows[0];
    assert.equal(oldTrip.to_id,b); assert.equal(oldTrip.distance_km,'20.00');
    await assert.rejects(scalar('select set_default_overnight_scenario($1,$2) value',[admin,latest.id]),/SCENARIO_BASELINE_ONLY/);
    const future=await save(1,a,50,'2099-02-01');
    const eligible=await scalar('select default_overnight_config($1) value',['2099-01-04']);
    assert.equal(eligible,baseline.id,'Future PA1 keeps the earlier effective baseline for earlier rosters');
    assert.notEqual(future.id,eligible);
    const autoSnapshot=await scalar('select to_jsonb(snapshot_active_overnight_config($1,$2)) value',['2099-01-04',admin]);
    assert.equal(autoSnapshot.operating_config_id,baseline.id);
    // Reproduce pre-numbering imports: complete PA1 head left as draft while
    // the previous revision remains active. Repair only the future baseline.
    await pg.query("update overnight_plan_configs set status='draft' where id=$1",[future.id]);
    await pg.query("update overnight_plan_configs set status='active' where id=$1",[baseline.id]);
    const savedDayConfig=await scalar('select operating_config_id value from daily_plans where id=$1',[plan]);
    const oldTripCount=await scalar('select count(*)::int value from dispatch_trips');
    assert.notEqual(await scalar('select default_overnight_config($1) value',['2099-02-01']),future.id);
    const verification=fs.readFileSync('supabase/checks/verify_202612240001_numbered_scenarios.sql','utf8');
    const verificationBlock=verification.slice(verification.indexOf('do $$'),verification.indexOf('end $$;')+7);
    await assert.rejects(pg.exec(verificationBlock),/PA1_BASELINE_NOT_CURRENT/);
    for(let replay=0;replay<2;replay++) await pg.exec(fs.readFileSync('supabase/migrations/202612240002_activate_imported_pa1.sql','utf8'));
    assert.equal(await scalar('select default_overnight_config($1) value',['2099-02-01']),future.id);
    assert.equal(await scalar('select default_overnight_config($1) value',['2099-01-04']),baseline.id);
    assert.equal(await scalar('select operating_config_id value from daily_plans where id=$1',[plan]),savedDayConfig);
    assert.equal(await scalar('select count(*)::int value from dispatch_trips'),oldTripCount);
    assert.equal(await scalar("select count(*)::int value from audit_logs where action='activate_imported_pa1'"),1);
    const fourth=await save(null,c,40); assert.equal(fourth.number,4); assert.equal(fourth.revision,1);
    await pg.exec(fs.readFileSync('supabase/checks/verify_202612240001_numbered_scenarios.sql','utf8'));
    assert.equal(await scalar("select has_function_privilege('authenticated','public.save_numbered_scenario(uuid,uuid,text,date,text,jsonb,jsonb,uuid,integer)','execute') value"),false);
    const reportRows=(await pg.query("select t.*,jsonb_build_object('full_name',p.full_name,'employee_code',p.employee_code) profiles,jsonb_build_object('license_plate',v.license_plate) vehicles from dispatch_trips t join profiles p on p.id=t.driver_id join vehicles v on v.id=t.vehicle_id where t.daily_plan_id=$1 and t.state<>'cancelled'",[plan])).rows;
    await require('./test-scenario-trip-report.cjs').verify({plan:{id:plan,service_date:'2099-01-01',source_name:'PA1'},trips:reportRows,stations:[],expectedCount:5,expectedKm:107});
    console.log('PASS numbered PA revisions: one library row per PA, stale preview rejection, PA1 baseline/future dates, one rerouted trip, original return depot and exact Excel totals');
    if (process.argv.includes('--charge-dispatch')) await require('./test-charge-aware-plan-switch.cjs').verify({ pg, scalar, admin, driver, second, depot, a, b, c });
  }

}
main().catch(error => { console.error(error); process.exitCode=1; }).finally(() => pg.close());
