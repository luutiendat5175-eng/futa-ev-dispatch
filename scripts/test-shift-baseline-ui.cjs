// All API requests are intercepted. This never applies a PA in production.
const assert=require('node:assert/strict'),fs=require('node:fs');
const {chromium}=require('playwright');
(async()=>{
 const browser=await chromium.launch({channel:'msedge',headless:true});
 try{
  const page=await browser.newPage({viewport:{width:1440,height:1000}});page.setDefaultTimeout(10000);
  const errors=[];page.on('pageerror',error=>errors.push(error.message));
  let ready=false,applied=0,calculated=0,previews=0;
  const scenarios=[{id:'pa1',number:1,label:'Mặc định',config_id:'baseline-v11',revision:11,effective_from:'2026-12-27',row_count:155,missing_distance_rows:0},
   {id:'pa2',number:2,label:'Mất điện',config_id:'station-v3',revision:3,effective_from:'2026-12-25',row_count:155,missing_distance_rows:0}];
  await page.route('**/api/v1/**',async route=>{
   const url=new URL(route.request().url());let json={};
   if(url.pathname.endsWith('/me'))json={userId:'admin',role:'admin',fullName:'Admin thử'};
   if(url.pathname.endsWith('/operating-plans/dispatch'))json={vehicles:[],policy:{targetSoc:90,maxAgeMinutes:20}};
   if(url.pathname.endsWith('/operating-plans')){
    if(route.request().method()==='GET')json={scenarios,nextNumber:3,canApply:true,canChooseFlow:true,plan:{service_date:'2026-12-27',operating_config_id:'station-v3',version:2+applied},current:{scenario_id:'pa2',scenario_revision:3}};
    else{
     const body=route.request().postDataJSON();assert.equal(body.configId,'baseline-v11');assert.equal(body.scenarioId,'pa1');
     if(body.action==='baseline-preview'){
      previews++;json={baseline:true,token:'baseline-token',planName:'Bãi gốc PA1 v11',newShift:false,canApply:ready,
       retainedTasks:[{taskId:'retained',plate:'TEST-RETAINED',routeCode:'41',depot:'Bãi cũ'}],
       changes:[{routeCode:'48',routeEnd:'Đầu bến thử',fromDepot:'Bãi cũ',toDepot:'Bãi mới',fromStation:'Trạm PA2',toStation:'Trạm PA2',vehicles:5,outboundKm:13.1,returnKm:13.1}],
       missingPairs:ready?[]:[{fromKind:'depot',fromId:'depot',toKind:'station',toId:'station',fromName:'Bãi mới',toName:'Trạm PA2'}]};
     }else if(body.action==='baseline-distances'){calculated++;ready=true;json={message:'Đã tính km cho bãi gốc. Đối chiếu lại.'};}
     else{assert.equal(body.action,'baseline-apply');assert.equal(body.token,'baseline-token');assert.equal(ready,true);applied++;json={applied:true,baseline:true};}
    }
   }
   await route.fulfill({json});
  });
  await page.goto((process.env.PLAN_TEST_URL??'http://127.0.0.1:3141')+'/import-demo');
  const preview=page.getByRole('button',{name:'Đối chiếu bãi gốc từ PA1 mới nhất',exact:true});
  await preview.click();await page.getByText('Bãi gốc PA1 v11 · 2026-12-27',{exact:true}).waitFor();
  await page.getByText('Giữ bãi và km của 1 xe đã thực hiện chuyến:',{exact:false}).waitFor();
  assert.equal(await page.getByRole('button',{name:'Xác nhận áp dụng',exact:true}).isEnabled(),false);assert.equal(applied,0);
  await page.getByRole('button',{name:'Tính km còn thiếu',exact:true}).click();
  await page.getByText('Đã tính km cho bãi gốc. Đối chiếu lại.',{exact:true}).waitFor();assert.equal(calculated,1);assert.equal(applied,0);
  await preview.click();await page.getByRole('button',{name:'Xác nhận áp dụng',exact:true}).click();
  await page.getByText('Đã cập nhật bãi gốc theo PA1 cho ngày 2026-12-27.',{exact:false}).waitFor();
  assert.equal(applied,1);assert.equal(previews,2);
  assert.equal(await page.getByLabel('Phương án',{exact:true}).textContent().then(text=>text.includes('PA2')),true);
  assert.equal(await page.getByLabel('Phương án',{exact:true}).getAttribute('value'),null);
  assert.equal(await page.getByLabel('Phương án',{exact:true}).evaluate(el=>el.value),'pa2');
  await page.setViewportSize({width:390,height:844});await preview.click();
  await page.getByText('Chỉ cập nhật bãi gốc cho xe chưa thực hiện chuyến; giữ nguyên trạm sạc đang dùng.',{exact:true}).waitFor();
  fs.mkdirSync('artifacts/operating-plans',{recursive:true});
  await page.locator('section').filter({has:page.getByRole('heading',{name:'Phương án đậu đêm',exact:true})}).screenshot({path:'artifacts/operating-plans/shift-baseline-mobile.png'});
  assert.deepEqual(errors,[]);console.log('PASS browser: PA1 baseline independent of selected PA2, missing-km confirmation block, isolated distance action, explicit confirmation, PA2 selection retained on mobile/desktop');
 }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1});
