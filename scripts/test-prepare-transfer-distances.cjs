const fs=require('node:fs'),path=require('node:path'),Module=require('node:module'),assert=require('node:assert/strict'),ts=require('typescript');
let planPresent=true,closed=false;
const norms=new Map(),calls=[];
const records={
  daily_plans:[{id:'day',service_date:'2026-12-25',status:'draft'}],
  overnight_plan_config_ends:[
    {id:'n1',config_id:'target',route_code:'65',route_end_key:'A',charging_station_id:'b'},
    {id:'n2',config_id:'target',route_code:'65',route_end_key:'B',charging_station_id:'b'},
    {id:'base1',config_id:'base',route_code:'65',route_end_key:'A',charging_station_id:'a'},
  ],
  charging_stations:[{id:'a',name:'Trạm cũ',x:10.8,y:106.6,is_active:false},{id:'b',name:'Trạm mới',x:10.9,y:106.7},{id:'c',name:'Trạm thực tế khác',x:10.95,y:106.75}],
  plan_route_ends:[{id:'e1',daily_plan_id:'day',route_code:'65',route_end_key:'A',charging_station_id:'a'}, {id:'e2',daily_plan_id:'day',route_code:'65',route_end_key:'B',charging_station_id:'a'}],
  daily_vehicle_schedules:[{id:'s1',daily_plan_id:'day',plan_route_end_id:'e1'}],dispatch_tasks:[],
};
const db={from(table){
  assert.ok(records[table],table);let data=table==='daily_plans'&&!planPresent?[]:records[table].map(row=>({...row,...(table==='daily_plans'&&closed?{status:'superseded'}:{})}));
  const q={select:()=>q,order:()=>q,eq(k,v){data=data.filter(r=>r[k]===v);return q;},in(k,v){data=data.filter(r=>v.includes(r[k]));return q;},
    range(a,b){return Promise.resolve({data:data.slice(a,b+1),error:null});},maybeSingle(){return Promise.resolve({data:data[0]??null,error:null});}};return q;
},async rpc(name,args){calls.push({name,args});
  if(name==='default_overnight_config')return {data:'base',error:null};
  assert.equal(name,'resolved_station_transfer');return {data:norms.has(args.p_from+':'+args.p_to)?[norms.get(args.p_from+':'+args.p_to)]:[],error:null};
}};
function load(file){const filename=path.resolve(file),m=new Module(filename,module);m.filename=filename;m.paths=Module._nodeModulePaths(path.dirname(filename));m.require=id=>id==='server-only'?{}:id.startsWith('@/')?load('src/'+id.slice(2)+'.ts'):require(id);m._compile(ts.transpileModule(fs.readFileSync(filename,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,filename);return m.exports;}
async function main(){
  const {findTransferDistancePairs}=load('src/infrastructure/operating-plans/prepareTransferDistances.ts');
  let result=await findTransferDistancePairs(db,'target','2026-12-25');
  assert.equal(result.pending.length,1,'Several route ends share one directional pair even with no parked cars');
  assert.equal(result.pending[0].fromId,'a');assert.equal(result.pending[0].toId,'b');assert.equal(result.pending[0].fromLng,106.6);
  records.dispatch_tasks.push({id:'t1',daily_plan_id:'day',daily_vehicle_schedule_id:'s1',task_type:'di_chuyen',status:'giao_tram_sac',to_station_id:'c'});
  result=await findTransferDistancePairs(db,'target','2026-12-25');assert.equal(result.pending.length,2,'Actual parked station is also included');
  norms.set('a:b',{distance_km:'9.25',travel_minutes:20,source:'import'});
  result=await findTransferDistancePairs(db,'target','2026-12-25');assert.equal(result.available.length,1);assert.equal(result.available[0].km,9.25);assert.equal(result.pending.length,1);
  planPresent=false;norms.clear();
  result=await findTransferDistancePairs(db,'target','2026-12-25');assert.equal(result.pending.length,1,'A future shift uses PA1 as its source');
  planPresent=true;closed=true;await assert.rejects(findTransferDistancePairs(db,'target','2026-12-25'),/PLAN_SHIFT_CLOSED/);
  assert.ok(calls.every(c=>['default_overnight_config','resolved_station_transfer'].includes(c.name)));
  console.log('PASS transfer preflight: before arrival, directional deduplication, offline origin, actual parked station, approved/cache precedence, future PA1 baseline and no vehicle writes');
}
main().catch(error=>{console.error(error);process.exitCode=1;});
