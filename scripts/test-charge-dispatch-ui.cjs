// Local browser test with mocked APIs; no production vehicle is operated.
const assert=require('node:assert/strict'), fs=require('node:fs');
const {chromium}=require('playwright');
async function main(){
  const browser=await chromium.launch({channel:'msedge',headless:true});
  let page;
  try{
    page=await browser.newPage({viewport:{width:390,height:844}});page.setDefaultTimeout(10000);
    const errors=[];page.on('pageerror',error=>errors.push(error.message));
    let role='dieu_phoi',targetSoc=90,choices=0,policies=0,applied=0,ready=false,calculated=0,prepared=0;
    const vehicles=[
      {taskId:'full',plate:'50E11111',soc:95,choice:'auto',decision:'return'},
      {taskId:'low',plate:'50E22222',soc:40,choice:'auto',decision:'transfer'},
      {taskId:'unknown',plate:'50E33333',soc:null,choice:'auto',decision:'unknown'},
    ].map(row=>({...row,vehicleId:row.taskId,stationId:'a',stationName:'An Phú Đông',validSoc:row.soc!=null,targetSoc}));
    await page.route('**/api/v1/**',async route=>{
      const url=new URL(route.request().url());let json={};
      if(url.pathname.endsWith('/me'))json={userId:'user',role,fullName:'Người kiểm thử'};
      if(url.pathname.endsWith('/operating-plans/dispatch')){
        if(route.request().method()==='POST'){
          const body=route.request().postDataJSON();
          if(body.action==='choices'){
            assert.equal(role,'dieu_phoi');choices++;assert.equal(body.choices.length,1);assert.equal(body.choices[0].taskId,'unknown');
            vehicles[2].choice=body.choices[0].decision;vehicles[2].decision=body.choices[0].decision;
            json={message:'Đã lưu lựa chọn. Admin đối chiếu và xác nhận áp dụng PA để thực hiện.'};
          }else if(body.action==='policy'){
            assert.equal(role,'admin');policies++;targetSoc=body.targetSoc;json={message:'Đã lưu ngưỡng pin cho ca.'};
          }else if(body.action==='distances'){
            assert.equal(role,'admin');calculated++;ready=true;json={message:'Đã tính 1 cặp điểm.'};
          }else if(body.action==='prepare-transfers'){
            assert.equal(role,'admin');prepared++;json={message:'An Phú Đông → Đỗ Mười: 7.25 km · khoảng 18 phút'};
          }else if(body.action==='zero-distances'){
            assert.equal(role,'admin');json={message:'Hai chiều: 7.25 km / 8.15 km. Chưa sửa định mức PA.'};
          }
        }else json={serviceDate:'2026-12-25',canSetPolicy:role==='admin',policy:{targetSoc,maxAgeMinutes:20},vehicles};
      }
      if(url.pathname.endsWith('/operating-plans')){
        if(route.request().method()==='POST'){
          const body=route.request().postDataJSON();
          if(body.action==='preview')json={planName:'PA2',newShift:false,token:'preview-token',changes:[{routeCode:'65',routeEnd:'Bến A',fromStation:'An Phú Đông',toStation:'Đỗ Mười',vehicles:2}],
            stationDecisions:vehicles,unknownCount:0,canApply:ready,missingPairs:ready?[]:[{fromKind:'station',fromId:'a',toKind:'station',toId:'b',fromName:'An Phú Đông',toName:'Đỗ Mười'}]};
          else{assert.equal(body.token,'preview-token');assert.equal(ready,true);applied++;json={applied:true};}
        }else json={scenarios:[1,2].map(n=>({id:'pa'+n,number:n,label:n===1?'Mặc định':'Thay thế',config_id:'c'+n,revision:1,effective_from:'2026-12-25',row_count:1,missing_distance_rows:0})),
          nextNumber:3,canApply:role==='admin',canChooseFlow:role==='admin',plan:{service_date:'2026-12-25',operating_config_id:applied?'c2':'c1',version:1+applied},current:{scenario_id:applied?'pa2':'pa1',scenario_revision:1}};
      }
      await route.fulfill({json});
    });
    const base=process.env.PLAN_TEST_URL??'http://127.0.0.1:3140';
    await page.goto(base+'/vehicle-routing');
    await page.getByRole('cell',{name:'50E33333',exact:true}).waitFor();
    assert.equal(await page.getByRole('button',{name:'Lưu ngưỡng pin',exact:true}).count(),0);
    await page.getByLabel('Chọn xe 50E33333',{exact:true}).check();
    await page.getByLabel('Phân luồng các xe đã chọn',{exact:true}).selectOption('transfer');
    await page.getByRole('button',{name:'Lưu phân luồng',exact:true}).click();
    await page.getByText('Đã lưu lựa chọn.',{exact:false}).waitFor();assert.equal(choices,1);assert.equal(applied,0);
    role='admin';await page.goto(base+'/import-demo');
    await page.getByLabel('Ngưỡng trả bãi (%)',{exact:true}).fill('95');
    await page.getByRole('button',{name:'Lưu ngưỡng pin',exact:true}).click();
    await page.getByText('Đã lưu ngưỡng pin cho ca.',{exact:true}).waitFor();assert.equal(policies,1);
    await page.getByLabel('Phương án',{exact:true}).selectOption('pa2');
    await page.getByRole('button',{name:'Đối chiếu trước khi áp dụng',exact:true}).click();
    await page.getByText('Còn 1 cặp điểm thiếu cự ly.',{exact:true}).waitFor();
    assert.equal(await page.getByRole('button',{name:'Xác nhận áp dụng',exact:true}).isDisabled(),true);
    fs.mkdirSync('artifacts/operating-plans',{recursive:true});
    await page.locator('section').filter({has:page.getByRole('heading',{name:'Phương án đậu đêm',exact:true})}).screenshot({path:'artifacts/operating-plans/charge-dispatch-mobile.png'});
    await page.getByRole('button',{name:'Tính km còn thiếu',exact:true}).click();
    await page.getByText('Đã tính 1 cặp điểm.',{exact:true}).waitFor();assert.equal(calculated,1);assert.equal(applied,0);
    await page.getByRole('button',{name:'Đối chiếu trước khi áp dụng',exact:true}).click();
    await page.getByRole('button',{name:'Xác nhận áp dụng',exact:true}).click();
    await page.getByText('Đã áp dụng PA2 cho ngày 2026-12-25.',{exact:true}).waitFor();assert.equal(applied,1);
    await page.getByRole('button',{name:'Chuẩn bị km chuyển trạm',exact:true}).click();
    await page.getByText('An Phú Đông → Đỗ Mười: 7.25 km · khoảng 18 phút',{exact:true}).waitFor();assert.equal(prepared,1);assert.equal(applied,1,'Preparing norms cannot apply the PA');
    await page.getByRole('button',{name:'Kiểm tra km 0',exact:true}).click();
    await page.getByText('Hai chiều: 7.25 km / 8.15 km. Chưa sửa định mức PA.',{exact:true}).waitFor();assert.equal(applied,1);
    await page.setViewportSize({width:1440,height:1000});
    await page.locator('section').filter({has:page.getByRole('heading',{name:'Phương án đậu đêm',exact:true})}).screenshot({path:'artifacts/operating-plans/charge-dispatch-desktop.png'});
    assert.deepEqual(errors,[]);console.log('PASS mobile/desktop charge dispatch: scoped operator choices, admin threshold, blocked missing km, preparation, confirmation and role visibility');
  }catch(error){if(page){fs.mkdirSync('artifacts/operating-plans',{recursive:true});await page.screenshot({path:'artifacts/operating-plans/charge-dispatch-failure.png',fullPage:true});console.error((await page.locator('body').innerText()).slice(-2500));}throw error;}
  finally{await browser.close();}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
