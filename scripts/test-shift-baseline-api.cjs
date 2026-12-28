const fs=require('node:fs'),path=require('node:path'),Module=require('node:module'),ts=require('typescript'),assert=require('node:assert/strict');
function load(file,overrides){const name=path.resolve(file),m=new Module(name,module);m.filename=name;m.paths=Module._nodeModulePaths(path.dirname(name));m.require=id=>id==='server-only'?{}:overrides[id]??(id.startsWith('@/')?load('src/'+id.slice(2)+'.ts',overrides):require(id));m._compile(ts.transpileModule(fs.readFileSync(name,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,name);return m.exports;}
(async()=>{
 let role='admin',calls=[],distanceCalls=0;
 const family='00000000-0000-4000-8000-000000000001',config='00000000-0000-4000-8000-000000000002';
 const db={rpc:async(name,args)=>{calls.push({name,args});return {data:{baseline:true,token:'fresh-token',missingPairs:[]},error:null};}};
 const {POST}=load('src/app/api/v1/operating-plans/route.ts',{
  '@/infrastructure/auth/getCurrentUserContext':{getCurrentUserContext:async()=>({userId:'admin',role}),UnauthenticatedError:class extends Error{}},
  '@/infrastructure/supabase/server':{createServiceRoleClient:()=>db},
  '@/infrastructure/operating-plans/scenarioData':{readScenarioLibrary:async()=>[{id:family,config_id:config,number:1}]},
  '@/infrastructure/operating-plans/roadDistance':{prepareRoadDistances:async()=>{distanceCalls++;return[];}},
 });
 const send=(action,extra={})=>POST(new Request('http://localhost/api/v1/operating-plans',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action,configId:config,scenarioId:family,serviceDate:'2026-12-27',...extra})}));
 role='lai_xe';assert.equal((await send('baseline-apply')).status,403);assert.equal(calls.length,0);
 role='dieu_phoi';assert.equal((await send('baseline-apply')).status,403);assert.equal(calls.length,0);
 role='admin';assert.equal((await send('baseline-preview',{configId:'00000000-0000-4000-8000-000000000003'})).status,409);assert.equal(calls.length,0);
 assert.equal((await send('baseline-preview')).status,200);assert.equal(calls.at(-1).name,'refresh_shift_baseline');assert.equal(calls.at(-1).args.p_preview,true);
 assert.equal((await send('baseline-distances')).status,200);assert.equal(calls.at(-1).args.p_preview,true);assert.equal(distanceCalls,1);
 assert.equal((await send('baseline-apply',{token:'fresh-token'})).status,200);assert.equal(calls.at(-1).args.p_preview,false);assert.equal(calls.at(-1).args.p_token,'fresh-token');
 assert.ok(calls.every(call=>call.name==='refresh_shift_baseline'),'Baseline actions must not invoke station-switch RPC');
 console.log('PASS API: admin only, rejects stale PA revisions, read-only preview/distance preparation, exact confirmation token, station-switch RPC untouched');
})().catch(error=>{console.error(error);process.exitCode=1});
