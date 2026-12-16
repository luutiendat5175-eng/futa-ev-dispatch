const assert = require('node:assert/strict');
const { chromium } = require('playwright');
async function main() {
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  try {
    const context = await browser.newContext({ permissions: ['geolocation'], geolocation: { latitude: 10.8, longitude: 106.7 } });
    if (process.env.PHOTO_TEST_NO_WEBP) {
      await context.addInitScript(() => {
        Object.defineProperty(window, 'OffscreenCanvas', { value: undefined });
        const original = HTMLCanvasElement.prototype.toBlob;
        window.__photoEncodeCount = 0;
        HTMLCanvasElement.prototype.toBlob = function(callback, type, quality) { window.__photoEncodeCount++; return original.call(this, callback, type === 'image/webp' ? 'image/png' : type, quality); };
      });
    }
    const page = await context.newPage();
    const receiving = Boolean(process.env.PHOTO_TEST_RECEIVE), actionLabel = receiving ? 'Nhận xe' : 'Giao trạm sạc';
    const task = { id: 'task-test', status: receiving ? 'chua_sac' : 'nhan_xe_dau_ben', task_type: 'di_chuyen', movement_mode: 'di_doi', assigned_profile_id: receiving ? null : 'driver-test', vehicles: { license_plate: '50E12345' } };
    let failure = true, navigations = 0;
    page.on('framenavigated', frame => { if (frame === page.mainFrame()) navigations++; });
    await page.route('**/api/v1/**', async route => {
      const url = route.request().url(); let data = {}, status = 200;
      if (url.includes('/me')) data = { userId: 'driver-test', fullName: 'Lái xe test', role: 'lai_xe' };
      else if (url.includes('/dashboard/tasks')) data = { tasks: [task] };
      else if (url.includes('/map/yard')) data = { depots: [], stations: [], staffLocations: [] };
      else if (url.includes('/transition')) {
        if (process.env.PHOTO_TEST_NO_WEBP) {
          const body = route.request().postDataBuffer();
          assert.ok(body.includes(Buffer.from('Content-Type: image/jpeg')), 'Mobile upload must use real JPEG, not PNG');
          assert.ok(body.length < 205000, 'One compressed image plus form metadata must remain under the size cap');
        }
        if (failure) { status = 502; data = { error: { code: 'DRIVE_PERMISSION_FAILED', message: 'Ứng dụng chưa có quyền ghi thư mục Google Drive.' } }; }
        else data = { photoCount: 1 };
      }
      await route.fulfill({ status, json: data });
    });
    await page.goto(process.env.PHOTO_TEST_URL || 'http://localhost:3100/dashboard');
    const card = page.locator('.task-card').filter({ hasText: '50E12345' });
    await card.getByRole('button', { name: actionLabel, exact: true }).click();
    const image = await page.evaluate(() => {
      const canvas = document.createElement('canvas'); canvas.width = 1200; canvas.height = 900;
      const ctx = canvas.getContext('2d'); ctx.fillStyle = '#eee'; ctx.fillRect(0, 0, 1200, 900); ctx.fillStyle = '#000'; ctx.font = '100px sans-serif'; ctx.fillText('ODO 123456', 60, 400);
      return canvas.toDataURL('image/png').split(',')[1];
    });
    const beforeSelect = navigations;
    await card.locator('input[type=file][multiple]').setInputFiles({ name: 'odo.png', mimeType: 'image/png', buffer: Buffer.from(image, 'base64') });
    await card.getByAltText('Ảnh đã chọn: odo.png').waitFor();
    await card.getByText('Đã tối ưu 1 ảnh', { exact: false }).waitFor();
    assert.equal(navigations, beforeSelect, 'Selecting a photo must not navigate');
    if (process.env.PHOTO_TEST_NO_WEBP) {
      const firstCount = await page.evaluate(() => window.__photoEncodeCount);
      await card.locator('input[type=file][multiple]').setInputFiles({ name: 'odo2.png', mimeType: 'image/png', buffer: Buffer.from(image, 'base64') });
      await card.getByText('Đã tối ưu 2 ảnh', { exact: false }).waitFor();
      assert.equal(await page.evaluate(() => window.__photoEncodeCount), firstCount * 2, 'Appending one photo must not re-encode the first');
      await card.getByRole('button', { name: 'Bỏ ảnh 2', exact: true }).click();
      await card.getByText('Đã tối ưu 1 ảnh', { exact: false }).waitFor();
      assert.equal(await page.evaluate(() => window.__photoEncodeCount), firstCount * 2, 'Removing a photo must not re-encode the remaining one');
    }
    await page.evaluate(() => window.dispatchEvent(new Event('dispatch-tasks-refresh')));
    await card.getByAltText('Ảnh đã chọn: odo.png').waitFor();
    await card.getByRole('button', { name: `${actionLabel} (1 ảnh)` }).click();
    await card.getByText('Ứng dụng chưa có quyền ghi thư mục Google Drive.').waitFor();
    await card.getByAltText('Ảnh đã chọn: odo.png').waitFor();
    await page.reload();
    await card.getByAltText('Ảnh đã chọn: odo.png').waitFor();
    await card.getByText('Đã tối ưu 1 ảnh', { exact: false }).waitFor();
    failure = false;
    await card.getByRole('button', { name: `${actionLabel} (1 ảnh)` }).click();
    await card.getByText('Đã ghi nhận · 1 ảnh đã lưu Drive.').waitFor();
    assert.equal(await card.locator('img').count(), 0);
    await page.reload();
    await card.getByRole('button', { name: actionLabel, exact: true }).waitFor();
    assert.equal(await card.locator('img').count(), 0, 'Confirmed photo draft must be cleared');
    console.log('PASS: no navigation on select, thumbnail shown, realtime refresh preserves photo, failed upload retains photo, reload restores draft, success clears draft');
    await context.close();
  } finally { await browser.close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
