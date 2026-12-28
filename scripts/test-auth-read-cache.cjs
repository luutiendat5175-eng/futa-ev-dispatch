const assert=require('node:assert/strict'),{loadTs}=require('./lib/load-ts.cjs');
(async()=>{
 let session={access_token:'test-A',expires_at:Date.now()/1000+3600},observer,calls=0;
 const client={auth:{onAuthStateChange(callback){observer=callback},getSession:async()=>({data:{session}}),refreshSession:async()=>({data:{session}})}};
 const saved=global.fetch;
 global.fetch=async(_input,init)=>{calls++;await new Promise(resolve=>setTimeout(resolve,10));return Response.json({actor:init.headers.get('authorization')})};
 try{
  const {authFetch}=loadTs('src/infrastructure/auth/authFetch.ts',{'@/infrastructure/supabase/client':{createClient:()=>client}});
  const replies=await Promise.all([authFetch('/api/v1/me'),authFetch('/api/v1/me'),authFetch('/api/v1/me')]);
  assert.equal(calls,1);for(const response of replies)assert.equal((await response.json()).actor,'Bearer test-A');
  observer('SIGNED_OUT',null);session={access_token:'test-B',expires_at:Date.now()/1000+3600};observer('SIGNED_IN',session);
  assert.equal((await(await authFetch('/api/v1/me')).json()).actor,'Bearer test-B');assert.equal(calls,2);
  await authFetch('/api/v1/task',{method:'POST'});await authFetch('/api/v1/me');assert.equal(calls,4,'Mutation invalidates profile cache');
  console.log('PASS auth reads: concurrent requests coalesced; token/user isolation; logout clears cache; mutations invalidate profile');
 }finally{global.fetch=saved;}
})().catch(error=>{console.error(error);process.exitCode=1});
