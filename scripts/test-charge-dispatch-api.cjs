const fs=require('node:fs'), path=require('node:path'), Module=require('node:module'), assert=require('node:assert/strict'), ts=require('typescript');
let role='admin', signed=true;
const calls=[];
class UnauthenticatedError extends Error {}
const db={ rpc:async(name,args)=>{calls.push({name,args});return {data:{serviceDate:'2026-12-25',policy:{targetSoc:95,maxAgeMinutes:20},vehicles:[]},error:null};} };
function load(file){
  const filename=path.resolve(file),mod=new Module(filename,module);mod.filename=filename;mod.paths=Module._nodeModulePaths(path.dirname(filename));
  mod.require=id=>id==='server-only'?{}:id==='@/infrastructure/supabase/server'?{createServiceRoleClient:()=>db}
    :id==='@/infrastructure/auth/getCurrentUserContext'?{UnauthenticatedError,getCurrentUserContext:async()=>{if(!signed)throw new UnauthenticatedError();return {userId:'actor',role};}}
      :id.startsWith('@/')?load('src/'+id.slice(2)+'.ts'):require(id);
  mod._compile(ts.transpileModule(fs.readFileSync(filename,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,filename);return mod.exports;
}
async function main(){
  const {fetchRoadDistance,validRoadPair}=load('src/infrastructure/operating-plans/roadDistance.ts');
  const pair={fromKind:'station',fromId:'a',toKind:'station',toId:'b',fromLat:10.8,fromLng:106.6,toLat:10.9,toLng:106.7};
  let count=0;
  const estimate=await fetchRoadDistance(pair,'test-key',async(url,options)=>{
    count++;assert.equal(url,'https://api.heigit.org/openrouteservice/v2/directions/driving-hgv/json');
    const body=JSON.parse(options.body);assert.deepEqual(body.coordinates,[[106.6,10.8],[106.7,10.9]]);assert.equal(body.options.vehicle_type,'bus');
    return Response.json({routes:[{summary:{distance:7256,duration:1060}}]});
  });
  assert.deepEqual(estimate,{km:7.26,minutes:18});assert.equal(count,1);
  assert.equal(validRoadPair({...pair,fromLat:null}),false);
  await assert.rejects(fetchRoadDistance({...pair,fromLat:null},'test-key',()=>{throw Error('Unexpected request');}),/ROUTE_COORDINATES_REQUIRED/);
  await assert.rejects(fetchRoadDistance(pair,'test-key',async()=>Response.json({}, {status:429})),/ROUTE_QUOTA/);
  await assert.rejects(fetchRoadDistance(pair,'test-key',async()=>Response.json({}, {status:403})),/ROUTE_KEY_INVALID/);
  await assert.rejects(fetchRoadDistance(pair,'test-key',async()=>Response.json({routes:[{summary:{distance:0,duration:0}}]})),/ROUTE_NO_DRIVABLE_PATH/);
  const {GET,POST}=load('src/app/api/v1/operating-plans/dispatch/route.ts');
  const post=body=>POST(new Request('http://test/api',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}));
  const day='2026-12-25',taskId='550e8400-e29b-41d4-a716-446655440000',updatedAt='2026-12-25T14:00:00Z';
  role='lai_xe';assert.equal((await GET(new Request('http://test/api?serviceDate='+day))).status,403);
  role='dieu_do';assert.equal((await post({action:'choices',serviceDate:day,choices:[{taskId,decision:'return',updatedAt}]})).status,403);
  role='dieu_phoi';assert.equal((await post({action:'policy',serviceDate:day,targetSoc:95,maxAgeMinutes:20})).status,403);
  assert.equal((await post({action:'prepare-transfers',serviceDate:day,scenarioId:taskId,configId:taskId})).status,403);
  assert.equal((await post({action:'zero-distances',serviceDate:day,scenarioId:taskId,configId:taskId})).status,403);
  assert.equal((await post({action:'choices',serviceDate:day,choices:[{taskId,decision:'return',updatedAt}]})).status,200);
  assert.equal(calls.at(-1).name,'save_plan_vehicle_dispositions');
  assert.equal((await GET(new Request('http://test/api?serviceDate='+day))).status,200);
  role='admin';assert.equal((await post({action:'policy',serviceDate:day,targetSoc:95,maxAgeMinutes:20})).status,200);
  assert.equal(calls.at(-1).name,'save_plan_charge_policy');
  assert.equal((await post({action:'policy',serviceDate:day,targetSoc:101,maxAgeMinutes:20})).status,400);
  signed=false;assert.equal((await GET(new Request('http://test/api?serviceDate='+day))).status,401);
  console.log('PASS charging dispatch API roles, threshold validation, choices, road coordinates, provider adapter, rate errors and invalid route responses');
}
main().catch(error=>{console.error(error);process.exitCode=1;});
