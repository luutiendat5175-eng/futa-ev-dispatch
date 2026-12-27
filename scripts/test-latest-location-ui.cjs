const assert=require('node:assert/strict'),XLSX=require('xlsx'),{chromium}=require('playwright');
(async()=>{const browser=await chromium.launch({channel:'msedge',headless:true});try{for(const width of [390,1440]){
 const context=await browser.newContext({viewport:{width,height:950}}),page=await context.newPage();page.setDefaultTimeout(12000);let committed=0,reset=0;const failures=[];page.on('pageerror',e=>failures.push(e.message));
 await page.route('**/api/v1/**',async route=>{const path=new URL(route.request().url()).pathname;let json={};
  if(path.endsWith('/me'))json={userId:'admin',role:'admin',fullName:'Admin thử'};
  if(path.endsWith('/operating-plans'))json={scenarios:[],nextNumber:1,canApply:false,plan:null,current:null};
  if(path.endsWith('/import/depots')){const data=route.request().postDataBuffer().toString();const confirm=data.includes('name="confirm"');if(confirm){assert.ok(data.includes('catalog-token'));committed++;}json={preview:!confirm,token:'catalog-token',rows:2,created:1,updated:1,deactivated:1,deactivatedNames:['Bãi cũ'],message:confirm?'Đã cập nhật danh mục.':'Đã đối chiếu. Chưa thay đổi dữ liệu.'};}
  if(path.endsWith('/task-history'))json={canRollback:true,events:reset?[]:[{id:'event',task_id:'old-task',event_type:'transition',from_status:'chua_sac',to_status:'nhan_xe_dau_ben',occurred_at:'2026-12-27T04:00:00Z',latitude:10.8,longitude:106.7,profiles:{full_name:'Lái xe thử',employee_code:'TEST'},dispatch_tasks:{status:'nhan_xe_dau_ben',updated_at:'2026-12-27T04:00:00Z',daily_plans:{service_date:'2026-12-25'},vehicles:{license_plate:'TEST-OLD'},charging_stations:{name:'Trạm A'},depots:{name:'Bãi A'},daily_vehicle_schedules:{plan_route_ends:{route_code:'TEST'}}}}]};
  if(path.endsWith('/rollback')){const body=route.request().postDataJSON();assert.equal(body.mode,'cancel_mistaken');assert.equal(body.targetStatus,'chua_sac');assert.equal(body.updatedAt,'2026-12-27T04:00:00Z');assert.equal(body.note,'Dữ liệu thử, xe chưa di chuyển');reset++;json={event:{id:'reset-event'}};}
  await route.fulfill({json});
 });
 const base=process.env.PLAN_TEST_URL??'http://127.0.0.1:3141';await page.goto(base+'/import-demo');
 const book=XLSX.utils.book_new();XLSX.utils.book_append_sheet(book,XLSX.utils.aoa_to_sheet([['Tên bãi','X','Y'],['Bãi mới',10.8,106.7]]),'Bãi');
 await page.getByLabel('File danh mục bãi đậu',{exact:true}).setInputFiles({name:'catalog.xlsx',mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',buffer:XLSX.write(book,{type:'buffer',bookType:'xlsx'})});
 const card=page.locator('article').filter({has:page.getByRole('heading',{name:'1. Import bãi đậu',exact:true})});await card.getByRole('button',{name:'Đối chiếu danh mục',exact:true}).click();
 await card.getByText('2 địa điểm · Thêm 1 · Sửa 1 · Ngừng dùng 1',{exact:true}).waitFor();assert.equal(committed,0);await card.getByText('Địa điểm ngừng dùng',{exact:true}).click();await card.getByText('Bãi cũ',{exact:true}).waitFor();
 await card.getByRole('button',{name:'Xác nhận thay thế danh mục',exact:true}).click();await card.getByText('Đã cập nhật danh mục.',{exact:true}).waitFor();assert.equal(committed,1);
 await page.goto(base+'/task-history');await page.getByText('Xử lý lượt nhận nhầm',{exact:true}).click();await page.getByLabel('Xe nhận nhầm',{exact:true}).selectOption('old-task');
 const confirm=page.getByRole('button',{name:'Xác nhận hủy lượt nhận nhầm',exact:true});assert.equal(await confirm.isDisabled(),true);await page.getByLabel('Lý do hủy lượt nhận',{exact:true}).fill('Dữ liệu thử, xe chưa di chuyển');assert.equal(reset,0);
 await confirm.click();await page.getByText('Đã hủy lượt nhận nhầm, không cộng chuyến. Ảnh và lịch sử vẫn được giữ.',{exact:true}).waitFor();assert.equal(reset,1);assert.deepEqual(failures,[]);await context.close();
 }console.log('PASS catalogue and old-trip recovery UI on mobile/desktop: explicit preview/retirement confirmation and required reason before cancelling mistaken receipt');}finally{await browser.close();}})().catch(e=>{console.error(e);process.exitCode=1});
