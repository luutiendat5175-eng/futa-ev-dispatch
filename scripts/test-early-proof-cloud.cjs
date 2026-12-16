/* Real API load test. Run only against an isolated test project with disposable
 * driver accounts/tasks. Requires no service-role secret. Never logs tokens.
 * See docs/early-photo-rollout.md. The fixture/progress files contain private data
 * and must use an ignored .env.* filename outside version control.
 */
const fs = require('node:fs/promises'), path = require('node:path');
const assert = require('node:assert/strict');
const { randomUUID, createHash } = require('node:crypto');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const pct = (values, p) => Math.round([...values].sort((a,b) => a-b)[Math.ceil(values.length*p)-1] ?? 0);
async function main() {
  if (!process.argv.includes('--execute')) {
    console.log('No requests sent. Prepare an isolated test environment and follow docs/early-photo-rollout.md; then use --execute.'); return;
  }
  const fixturePath = process.env.LOAD_TEST_FIXTURE;
  assert.ok(fixturePath && path.basename(fixturePath).startsWith('.env.'), 'LOAD_TEST_FIXTURE must point to an ignored .env.* JSON file');
  const fixture = JSON.parse(await fs.readFile(fixturePath,'utf8'));
  assert.equal(fixture.environment,'isolated-test-only');
  const base = new URL(fixture.baseUrl).origin;
  const users = Number(process.env.LOAD_TEST_USERS || 20), photosEach = Number(process.env.LOAD_TEST_PHOTOS || 5);
  assert.ok([20,30,100].includes(users)); assert.ok(photosEach>=1 && photosEach<=5);
  assert.ok(fixture.users.length>=users && fixture.photos.length>=photosEach);
  const people=fixture.users.slice(0,users);
  assert.equal(new Set(people.map(u=>u.actorId)).size,users,'Use distinct drivers');
  assert.equal(new Set(people.map(u=>u.taskId)).size,users,'Use distinct tasks');
  const photos=await Promise.all(fixture.photos.slice(0,photosEach).map(async name=>{
    const bytes=await fs.readFile(path.resolve(path.dirname(fixturePath),name));
    const type=/\.webp$/i.test(name)?'image/webp':/\.jpe?g$/i.test(name)?'image/jpeg':null;
    assert.ok(type && bytes.length>0 && bytes.length<=200000,'Precompress JPEG/WebP to <=200000 bytes');
    return {bytes,type,name:path.basename(name)};
  }));
  const progressPath=path.join(path.dirname(fixturePath),'.env.load-test-progress.json');
  let saved={}; try{saved=JSON.parse(await fs.readFile(progressPath,'utf8'));}catch(error){if(error.code!=='ENOENT')throw error;}
  let writes=Promise.resolve();
  const persist=()=>{const body=JSON.stringify(saved);writes=writes.then(()=>fs.writeFile(progressPath,body,{mode:0o600}));return writes;};
  const uploadTimes=[], confirmTimes=[], totalTimes=[]; let errors=0;
  async function request(user,url,options={}) {
    for(let attempt=0;attempt<5;attempt++){
      try {
        const response=await fetch(`${base}${url}`,{...options,headers:{Authorization:`Bearer ${user.token}`,...options.headers},signal:AbortSignal.timeout(65000)});
        const body=await response.json();
        if(!response.ok){const error=new Error(`HTTP_${response.status}_${body.error?.code || 'FAILED'}`);error.retry=[429,502,503,504].includes(response.status);throw error;}
        return body;
      }catch(error){if(error.retry===false || attempt===4)throw error;await delay(Math.min(8000,1000*2**attempt)+Math.random()*500);}
    }
  }
  // Read-only validation first; do not start a burst with expired tokens or wrong tasks.
  for(const user of people){
    const me=await request(user,'/api/v1/me'); assert.equal(me.userId,user.actorId);assert.equal(me.role,'lai_xe');
    const list=await request(user,`/api/v1/dashboard/tasks?ids=${user.taskId}`);
    const task=list.tasks.find(t=>t.id===user.taskId);assert.ok(task,'Test task must be visible');
    const key=`${base}:${user.actorId}:${user.taskId}:${user.expectedStatus}`;
    const previous=saved[key];assert.ok(task.status===user.expectedStatus || (previous?.uploadIds?.length && task.status===user.nextStatus),'Unexpected test task state');
    if(!previous){saved[key]={requestId:randomUUID(),uploadIds:[],photoKeys:photos.map((photo,i)=>createHash('sha256').update(photo.bytes).update(`${key}:${i}`).digest('hex'))};}
  }
  await persist();
  const prepared=await Promise.all(people.map(async user=>{
    const started=performance.now(),state=saved[`${base}:${user.actorId}:${user.taskId}:${user.expectedStatus}`];
    try{
      if(!state.operationId){const opened=await request(user,'/api/v1/photo-operation',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({taskId:user.taskId,expectedStatus:user.expectedStatus})});state.operationId=opened.operation.id;await persist();}
      for(let i=0;i<photosEach;i+=2)await Promise.all(photos.slice(i,i+2).map(async(photo,j)=>{
        const index=i+j;if(state.uploadIds[index])return;
        const body=new FormData();body.set('operationId',state.operationId);body.set('photo',new File([photo.bytes],photo.name,{type:photo.type}));body.set('photoKey',state.photoKeys[index]);body.set('expectedStatus',user.expectedStatus);
        body.set('latitude',String(fixture.latitude));body.set('longitude',String(fixture.longitude));body.set('accuracy','10');
        let result=await request(user,`/api/v1/tasks/${user.taskId}/photos`,{method:'POST',body});
        for(let poll=0;!result.ready && poll<50;poll++){
          await delay(2000);
          result=result.retry ? await request(user,`/api/v1/tasks/${user.taskId}/photos`,{method:'POST',body}) : await request(user,`/api/v1/tasks/${user.taskId}/photos?uploadId=${result.uploadId}`);
        }
        assert.ok(result.ready,'Upload did not finish');state.uploadIds[index]=result.uploadId;await persist();
      }));
      uploadTimes.push(performance.now()-started);return{user,state,started};
    }catch(error){errors++;console.error('Upload failed',{code:error.message});return null;}
  }));
  const events=await Promise.all(prepared.filter(Boolean).map(async({user,state,started})=>{
    try{
      const at=performance.now(),body=JSON.stringify({requestId:state.requestId,operationId:state.operationId,uploadIds:state.uploadIds,expectedStatus:user.expectedStatus,nextStatus:user.nextStatus});
      const result=await request(user,`/api/v1/tasks/${user.taskId}/confirm`,{method:'POST',headers:{'Content-Type':'application/json'},body});
      confirmTimes.push(performance.now()-at);totalTimes.push(performance.now()-started);
      assert.equal(result.photoCount,photosEach);assert.equal(result.task.status,user.nextStatus);assert.ok(result.event.id);
      const replay=await request(user,`/api/v1/tasks/${user.taskId}/confirm`,{method:'POST',headers:{'Content-Type':'application/json'},body});
      assert.equal(replay.event.id,result.event.id,'Retry created a different event');
      return result.event.id;
    }catch(error){errors++;console.error('Confirm failed',{code:error.message});return null;}
  }));
  const confirmed=events.filter(Boolean);assert.equal(new Set(confirmed).size,confirmed.length);
  console.log(JSON.stringify({users,photosEach,confirmed:confirmed.length,errors,uploadP95Ms:pct(uploadTimes,.95),confirmP50Ms:pct(confirmTimes,.5),confirmP95Ms:pct(confirmTimes,.95),totalP95Ms:pct(totalTimes,.95),targetConfirmP95Met:errors===0 && pct(confirmTimes,.95)<=3000}));
  if(errors || confirmed.length!==users)process.exitCode=1;
}
main().catch(error=>{console.error('Test stopped:',error.message);process.exitCode=1;});
