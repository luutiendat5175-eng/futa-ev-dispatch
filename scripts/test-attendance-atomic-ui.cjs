// Local browser + intercepted APIs, synthetic image and identity only.
const assert=require('node:assert/strict'),{chromium}=require('playwright');
(async()=>{
 const browser=await chromium.launch({channel:'msedge',headless:true});
 try {
  const page=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
  const requests=[],errors=[];let active=null,fail=true;
  page.on('pageerror',error=>errors.push(error.message));
  await page.addInitScript(()=>{window.gpsCalls=0;Object.defineProperty(navigator,'geolocation',{value:{getCurrentPosition(resolve){window.gpsCalls++;resolve({coords:{latitude:10.8,longitude:106.7,accuracy:10}})}}});});
  await page.route('**/api/v1/**',async route=>{
   const path=new URL(route.request().url()).pathname;
   if(path.endsWith('/me'))return route.fulfill({json:{userId:'test-driver',fullName:'Driver test',role:'lai_xe'}});
   if(path.endsWith('/attendance')&&route.request().method()==='POST'){
    const form=await new Request('http://local',{method:'POST',headers:{'content-type':route.request().headers()['content-type']},body:route.request().postDataBuffer()}).formData();
    requests.push({id:form.get('requestId'),action:form.get('action'),gps:form.has('latitude'),photos:form.getAll('photos').length});
    if(fail){fail=false;return route.fulfill({status:503,json:{error:{message:'Ảnh chưa lưu đủ. Hãy thử lại.'}}});}
    active=form.get('action')==='in'?{id:'test-session',checked_in_at:new Date().toISOString()}:null;
    return route.fulfill({json:{session:active,photoCount:1}});
   }
   return route.fulfill({json:{sessions:[],actorId:'test-driver',actorName:'Driver test',actorRole:'lai_xe',activeSession:active,plan:{service_date:'2026-12-28'}}});
  });
  await page.goto((process.env.PLAN_TEST_URL??'http://127.0.0.1:3141')+'/attendance');
  const image=await page.evaluate(()=>{const c=document.createElement('canvas');c.width=640;c.height=480;const x=c.getContext('2d');x.fillStyle='gray';x.fillRect(0,0,640,480);return c.toDataURL('image/jpeg').split(',')[1]});
  const select=()=>page.locator('input[type=file][multiple]').setInputFiles({name:'odo.jpg',mimeType:'image/jpeg',buffer:Buffer.from(image,'base64')});
  await select();await page.getByRole('button',{name:'Vào ca',exact:true}).click();
  await page.getByText('Ảnh chưa lưu đủ. Hãy thử lại.',{exact:true}).waitFor();
  assert.equal(active,null);assert.equal(await page.getByRole('button',{name:'Vào ca',exact:true}).count(),1);
  await page.getByRole('button',{name:'Vào ca',exact:true}).click();
  await page.getByRole('button',{name:'Ra ca',exact:true}).waitFor();
  assert.equal(requests[0].id,requests[1].id,'Retry must reuse one immutable request');assert.equal(await page.evaluate(()=>window.gpsCalls),1);
  await select();await page.getByRole('button',{name:'Ra ca',exact:true}).click();
  await page.getByRole('button',{name:'Vào ca',exact:true}).waitFor();
  assert.equal(requests[2].gps,false);assert.equal(await page.evaluate(()=>window.gpsCalls),1);
  assert.deepEqual(errors,[]);console.log('PASS attendance mobile: upload failure keeps session unchanged; retry retains request; GPS once at check-in; no GPS wait on check-out');
 }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1});
