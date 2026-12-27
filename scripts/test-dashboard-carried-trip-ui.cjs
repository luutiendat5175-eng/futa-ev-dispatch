// Local application, isolated APIs and photos: no live journey is operated.
const assert=require('node:assert/strict'),fs=require('node:fs'),{randomUUID}=require('node:crypto'),{chromium}=require('playwright');
(async()=>{
 const browser=await chromium.launch({channel:'msedge',headless:true});
 try{
  for(const width of [390,1440]){
   const context=await browser.newContext({viewport:{width,height:950},permissions:['geolocation'],geolocation:{latitude:10.8,longitude:106.7}}),page=await context.newPage();page.setDefaultTimeout(12000);
   const failures=[];page.on('pageerror',e=>failures.push(e.message));let op=null,confirmed=0,uploaded=0,ended=false;
   const shared={task_type:'di_chuyen',movement_mode:'di_doi',eta_at:null,vehicle_id:'vehicle',from_depot_id:null,to_station_id:null,updated_at:'2026-12-27T10:00:00Z'};
   const carried={...shared,id:'old-task',daily_plan_id:'old-plan',status:'nhan_xe_dau_ben',assigned_profile_id:'driver',previous_shift_date:'2026-12-25',vehicles:{license_plate:'TEST-OLD'}};
   const current={...shared,id:'new-task',daily_plan_id:'new-plan',status:'chua_sac',assigned_profile_id:null,vehicles:{license_plate:'TEST-NEW'}};
   await page.route('**/api/v1/**',async route=>{
    const url=new URL(route.request().url());let json={};
    if(url.pathname.endsWith('/me'))json={userId:'driver',role:'lai_xe',fullName:'Lái xe thử'};
    else if(url.pathname.endsWith('/map/yard'))json={depots:[],stations:[],staffLocations:[]};
    else if(url.pathname.endsWith('/dashboard/tasks'))json={tasks:ended?[current]:[current,carried],plan:{id:'new-plan',service_date:'2026-12-27'}};
    else if(url.pathname.endsWith('/photo-operation')){
     if(route.request().method()==='POST'){const body=route.request().postDataJSON();assert.equal(body.taskId,'old-task');op={id:randomUUID(),taskId:'old-task',expectedStatus:'nhan_xe_dau_ben',vehiclePlate:'TEST-OLD'};}
     json={operation:op};
    }else if(url.pathname.endsWith('/photos')){uploaded++;json={uploadId:randomUUID(),ready:true};}
    else if(url.pathname.endsWith('/confirm')){const body=route.request().postDataJSON();assert.equal(body.expectedStatus,'nhan_xe_dau_ben');assert.equal(body.nextStatus,'giao_tram_sac');assert.equal(body.uploadIds.length,1);assert.equal(body.operationId,op.id);confirmed++;ended=true;op=null;json={photoCount:1,event:{id:randomUUID()},task:{id:'old-task',status:'giao_tram_sac',assigned_profile_id:null,updated_at:'2026-12-27T11:00:00Z'}};}
    await route.fulfill({json});
   });
   await page.goto((process.env.PLAN_TEST_URL??'http://127.0.0.1:3140')+'/dashboard');
   await page.getByRole('heading',{name:'Xe đang di chuyển của bạn',exact:true}).waitFor();
   await page.getByText('Chuyến ca 25/12/2026 chưa kết thúc',{exact:true}).waitFor();
   assert.equal(await page.locator('.task-card').count(),1);assert.equal(await page.getByText('TEST-NEW',{exact:true}).count(),0);
   const card=page.locator('.task-card');await card.getByRole('button',{name:'Chuẩn bị giao trạm sạc',exact:true}).click();
   const image=await page.evaluate(()=>{const c=document.createElement('canvas');c.width=400;c.height=300;const x=c.getContext('2d');x.fillStyle='white';x.fillRect(0,0,400,300);x.fillStyle='black';x.font='36px sans-serif';x.fillText('TEST ODO 123',20,120);return c.toDataURL('image/png').split(',')[1];});
   await card.locator('input[type="file"][multiple]').setInputFiles({name:'odo-test.png',mimeType:'image/png',buffer:Buffer.from(image,'base64')});
   await card.getByText('Đã tải 1/1 ảnh lên Drive',{exact:false}).waitFor();assert.equal(confirmed,0);assert.equal(uploaded,1);
   await card.getByRole('button',{name:'Xác nhận giao trạm sạc (1 ảnh)',exact:true}).click();
   await page.getByRole('heading',{name:'Task di chuyển',exact:true}).waitFor();await page.getByText('TEST-NEW',{exact:true}).waitFor();
   assert.equal(confirmed,1);assert.equal(await page.getByText('TEST-OLD',{exact:true}).count(),0);assert.equal(await page.getByText('Chuyến ca 25/12/2026 chưa kết thúc',{exact:true}).count(),0);
   assert.deepEqual(failures,[]);fs.mkdirSync('artifacts/operating-plans',{recursive:true});await page.screenshot({path:`artifacts/operating-plans/carried-trip-after-handover-${width}.png`});
   await context.close();
  }
  console.log('PASS mobile/desktop: carried journey displayed alone with original shift; photo upload does not release guard; one confirmed handover removes it and restores current roster');
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
