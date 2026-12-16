const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { randomUUID } = require('node:crypto');
async function main() {
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  try {
    const context = await browser.newContext({ permissions: ['geolocation'], geolocation: { latitude: 10.8, longitude: 106.7 }, ...(process.env.PHOTO_TEST_MOBILE ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } : {}) });
    if (process.env.PHOTO_TEST_NO_WEBP) {
      await context.addInitScript(() => {
        Object.defineProperty(window, 'OffscreenCanvas', { value: undefined });
        const original = HTMLCanvasElement.prototype.toBlob;
        window.__photoEncodeCount = 0;
        HTMLCanvasElement.prototype.toBlob = function(callback, type, quality) { window.__photoEncodeCount++; return original.call(this, callback, type === 'image/webp' ? 'image/png' : type, quality); };
      });
    }
    const page = await context.newPage();
    let sendRealtime;
    let realtimeReady;
    const subscribed = new Promise(resolve => { realtimeReady = resolve; });
    // Exercise the actual Supabase client handler using a fake Phoenix server.
    // This is a burst of 100 changes in one browser, not 100 live cloud sockets.
    await page.routeWebSocket('**/realtime/v1/websocket*', ws => {
      ws.onMessage(raw => {
        const message = JSON.parse(String(raw));
        const [joinRef, ref, topic, event, payload] = Array.isArray(message) ? message : [message.join_ref, message.ref, message.topic, message.event, message.payload];
        const send = (event, payload, refValue = ref) => ws.send(JSON.stringify([joinRef, refValue, topic, event, payload]));
        if (event === 'phx_join') {
          const filters = (payload.config?.postgres_changes || []).map((filter, i) => ({ ...filter, id: i + 1 }));
          send('phx_reply', { status: 'ok', response: { postgres_changes: filters } });
          if (topic.includes('dispatch_tasks_changes')) {
            const id = filters.find(filter => filter.table === 'dispatch_tasks')?.id;
            sendRealtime = record => send('postgres_changes', { ids: [id], data: { schema: 'public', table: 'dispatch_tasks', type: 'UPDATE', record, old_record: {}, columns: [], errors: null, commit_timestamp: new Date().toISOString() } }, null);
            realtimeReady();
          }
        } else if (event === 'heartbeat' || event === 'phx_leave') send('phx_reply', { status: 'ok', response: {} });
      });
    });
    const receiving = Boolean(process.env.PHOTO_TEST_RECEIVE), actionLabel = receiving ? 'Nhận xe' : 'Giao trạm sạc';
    const task = { id: 'task-test', status: receiving ? 'chua_sac' : 'nhan_xe_dau_ben', task_type: 'di_chuyen', movement_mode: 'di_doi', assigned_profile_id: receiving ? null : 'driver-test', daily_plan_id: 'plan-test', vehicle_id: null, from_depot_id: null, to_station_id: null, vehicles: { license_plate: '50E12345' } };
    const initialStatus = task.status;
    const second = { ...task, id: 'task-second', status: 'chua_sac', assigned_profile_id: null, vehicles: { license_plate: '50E99999' } };
    const prepareLabel = `Chuẩn bị ${actionLabel.toLowerCase()}`, confirmLabel = `Xác nhận ${actionLabel.toLowerCase()} (1 ảnh)`;
    let pendingOperation = null;
    let holdRead = false;
    const heldReads = [];
    let failure = true, navigations = 0, uploadCalls = 0, listCalls = 0;
    const requests = [];
    page.on('framenavigated', frame => { if (frame === page.mainFrame()) navigations++; });
    await page.route('**/api/v1/**', async route => {
      const url = route.request().url(); let data = {}, status = 200;
      if (url.includes('/me')) data = { userId: 'driver-test', fullName: 'Lái xe test', role: 'lai_xe' };
      else if (url.includes('/dashboard/tasks')) { listCalls++; data = { tasks: [task, second], plan: { id: 'plan-test' } }; }
      else if (url.includes('/map/yard')) data = { depots: [], stations: [], staffLocations: [] };
      else if (url.includes('/photo-operation')) {
        if (route.request().method() === 'POST') {
          const body = route.request().postDataJSON();
          if (pendingOperation && pendingOperation.taskId !== body.taskId) { status = 409; data = { error: { message: 'Xe trước chưa xác nhận.' } }; }
          else { pendingOperation ??= { id: randomUUID(), taskId: body.taskId, expectedStatus: body.expectedStatus, vehiclePlate: body.taskId === task.id ? '50E12345' : '50E99999' }; data = { operation: pendingOperation }; }
        } else if (route.request().method() === 'DELETE') { pendingOperation = null; data = { state: 'cancelled' }; }
        else if (holdRead) { const captured = pendingOperation; heldReads.push(() => route.fulfill({ status: 200, json: { operation: captured } })); return; }
        else data = { operation: pendingOperation };
      }
      else if (url.includes('/photos')) {
        uploadCalls++;
        if (process.env.PHOTO_TEST_NO_WEBP) {
          const body = route.request().postDataBuffer();
          assert.ok(body.includes(Buffer.from('Content-Type: image/jpeg')), 'Mobile upload must use real JPEG, not PNG');
          assert.ok(body.length < 205000, 'One compressed image plus form metadata must remain under the size cap');
        }
        data = { uploadId: randomUUID(), ready: true };
      }
      else if (url.includes('/confirm')) {
        requests.push(route.request().postDataJSON());
        assert.equal(route.request().headers()['content-type'], 'application/json');
        if (failure) { status = 503; data = { error: { code: 'PROOF_FAILED', message: 'Chưa nhận được xác nhận. Ảnh đã tải được giữ.' } }; }
        else { pendingOperation = null; task.status = receiving ? 'nhan_xe_dau_ben' : 'giao_tram_sac'; task.assigned_profile_id = 'driver-test'; task.updated_at = new Date(Date.now()+5000).toISOString(); data = { photoCount: 1, event: { id: randomUUID() }, task: { id: task.id, status: task.status, assigned_profile_id: task.assigned_profile_id, updated_at: task.updated_at } }; }
      }
      await route.fulfill({ status, json: data });
    });
    await page.goto(process.env.PHOTO_TEST_URL || 'http://localhost:3100/dashboard');
    const card = page.locator('.task-card').filter({ hasText: '50E12345' });
    const otherCard = page.locator('.task-card').filter({ hasText: '50E99999' });
    await card.getByRole('button', { name: prepareLabel, exact: true }).click();
    await card.getByText('Bước 1: Chuẩn bị ảnh', { exact: false }).waitFor();
    assert.ok(await otherCard.getByRole('button', { name: 'Chuẩn bị nhận xe', exact: true }).isDisabled(), 'Another car must be blocked while preparing this one');
    await card.getByRole('button', { name: 'Hủy bước chuẩn bị', exact: true }).click();
    await otherCard.getByRole('button', { name: 'Chuẩn bị nhận xe', exact: true }).click();
    await otherCard.getByText('Bước 1: Chuẩn bị ảnh', { exact: false }).waitFor();
    assert.equal(pendingOperation.taskId,second.id);
    await otherCard.getByRole('button', { name: 'Hủy bước chuẩn bị', exact: true }).click();
    await card.getByRole('button', { name: prepareLabel, exact: true }).click();
    await Promise.race([subscribed, new Promise((_, reject) => setTimeout(() => reject(new Error('Realtime subscription not established')), 10000))]);
    const listsBeforeBurst = listCalls;
    for (let i = 0; i < 100; i++) sendRealtime({ ...task, eta_at: '2000-01-01T00:00:00Z', updated_at: new Date(Date.now() + i).toISOString() });
    await card.getByText('Quá ETA', { exact: true }).waitFor();
    await page.evaluate(({ id, status }) => {
      for (let i = 0; i < 100; i++) window.dispatchEvent(new CustomEvent('dispatch-task-updated', { detail: { task: { id, status, updated_at: new Date(Date.now() + i).toISOString() } } }));
    }, { id: task.id, status: task.status });
    assert.equal(listCalls, listsBeforeBurst, '100 known-task patches must not reload the full task list');
    const image = await page.evaluate(() => {
      const canvas = document.createElement('canvas'); canvas.width = 1200; canvas.height = 900;
      const ctx = canvas.getContext('2d'); ctx.fillStyle = '#eee'; ctx.fillRect(0, 0, 1200, 900); ctx.fillStyle = '#000'; ctx.font = '100px sans-serif'; ctx.fillText('ODO 123456', 60, 400);
      return canvas.toDataURL('image/png').split(',')[1];
    });
    const beforeSelect = navigations;
    await card.locator('input[type=file][multiple]').setInputFiles({ name: 'odo.png', mimeType: 'image/png', buffer: Buffer.from(image, 'base64') });
    await card.getByAltText('Ảnh đã chọn: odo.png').waitFor();
    await card.getByText('Đã tải 1/1 ảnh lên Drive', { exact: false }).waitFor();
    assert.equal(requests.length, 0, 'Uploading photos must not imply a confirmed vehicle transition');
    await page.getByText('Xe 50E12345: chưa xác nhận giao/nhận', { exact: true }).waitFor();
    assert.equal(listCalls, listsBeforeBurst, '100 known-row realtime messages must not reload the full task list');
    assert.equal(navigations, beforeSelect, 'Selecting a photo must not navigate');
    if (process.env.PHOTO_TEST_NO_WEBP) {
      const firstCount = await page.evaluate(() => window.__photoEncodeCount);
      await card.locator('input[type=file][multiple]').setInputFiles({ name: 'odo2.png', mimeType: 'image/png', buffer: Buffer.from(image, 'base64') });
      await card.getByText('Đã tải 2/2 ảnh lên Drive', { exact: false }).waitFor();
      assert.equal(await page.evaluate(() => window.__photoEncodeCount), firstCount * 2, 'Appending one photo must not re-encode the first');
      await card.getByRole('button', { name: 'Bỏ ảnh 2', exact: true }).click();
      await card.getByText('Đã tải 1/1 ảnh lên Drive', { exact: false }).waitFor();
      assert.equal(await page.evaluate(() => window.__photoEncodeCount), firstCount * 2, 'Removing a photo must not re-encode the remaining one');
    }
    await page.evaluate(() => window.dispatchEvent(new Event('dispatch-tasks-refresh')));
    await card.getByAltText('Ảnh đã chọn: odo.png').waitFor();
    const uploadedBeforeConfirm = uploadCalls;
    await card.getByRole('button', { name: confirmLabel }).click();
    await card.getByText('CHƯA xác nhận giao/nhận xe. Chưa nhận được xác nhận. Ảnh đã tải được giữ.').waitFor();
    assert.ok(await otherCard.getByRole('button', { name: 'Chuẩn bị nhận xe', exact: true }).isDisabled(), 'Uncertain confirmation must keep other vehicles blocked');
    await card.getByAltText('Ảnh đã chọn: odo.png').waitFor();
    await page.reload();
    await card.getByAltText('Ảnh đã chọn: odo.png').waitFor();
    await card.getByText('Đã tải 1/1 ảnh lên Drive', { exact: false }).waitFor();
    assert.equal(uploadCalls, uploadedBeforeConfirm, 'Reload must reuse the durable upload receipt');
    failure = false;
    holdRead = true;
    await page.evaluate(() => window.dispatchEvent(new Event('photo-operation-refresh')));
    for (let i=0;i<100 && !heldReads.length;i++) await new Promise(resolve=>setTimeout(resolve,10));
    assert.equal(heldReads.length,1);
    await card.getByRole('button', { name: confirmLabel }).click();
    await page.getByText(`Đã xác nhận ${actionLabel.toLowerCase()} xe 50E12345 · 1 ảnh đã lưu.`,{exact:true}).waitFor();
    holdRead = false;
    await heldReads[0]();
    const nextPrepareLabel = receiving ? 'Chuẩn bị giao trạm sạc' : 'Chuẩn bị nhận xe trạm sạc';
    await card.getByRole('button', { name: nextPrepareLabel, exact: true }).waitFor();
    assert.equal(await card.locator('xpath=ancestor::section[contains(@class,"kanban-column")]').locator('header').innerText().then(t=>t.includes(receiving?'Đã nhận':'Giao trạm sạc')),true,'Successful confirm must move the car into its new status column');
    assert.equal(await page.getByText('Xe 50E12345: chưa xác nhận giao/nhận', { exact: true }).count(),0,'A late operation GET must not restore an already confirmed preparation');
    assert.equal(requests[0].requestId, requests[1].requestId, 'Retry after lost response must preserve request ID');
    assert.equal(uploadCalls, uploadedBeforeConfirm, 'Confirm must not re-upload images');
    assert.equal(await card.locator('img').count(), 0);
    await page.reload();
    await card.getByRole('button', { name: nextPrepareLabel, exact: true }).waitFor();
    assert.equal(await card.locator('img').count(), 0, 'Confirmed photo draft must be cleared');
    const oldDraftCleared = await page.evaluate(key=>new Promise((resolve,reject)=>{const open=indexedDB.open('futa-evidence-drafts');open.onsuccess=()=>{const request=open.result.transaction('photos').objectStore('photos').get(key);request.onsuccess=()=>resolve(!request.result?.files?.length);request.onerror=()=>reject(request.error);};open.onerror=()=>reject(open.error);}),`driver-test:task-test:${initialStatus}`);
    assert.ok(oldDraftCleared,'Clear the source-state draft only after valid DB confirmation');
    console.log('PASS: one pending car, explicit unconfirmed banner, no transition on upload, uncertain confirm stays locked, reload restores draft/operation, retry reuses IDs, cancel permits switching cars');
    await context.close();
  } finally { await browser.close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
