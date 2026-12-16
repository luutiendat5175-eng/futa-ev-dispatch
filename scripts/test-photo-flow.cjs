const assert = require('node:assert/strict');
const { chromium } = require('playwright');
async function main() {
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  try {
    const context = await browser.newContext({ permissions: ['geolocation'], geolocation: { latitude: 10.8, longitude: 106.7 } });
    const page = await context.newPage();
    const task = { id: 'task-test', status: 'nhan_xe_dau_ben', task_type: 'di_chuyen', movement_mode: 'di_doi', assigned_profile_id: 'driver-test', vehicles: { license_plate: '50E12345' } };
    let failure = true, navigations = 0;
    page.on('framenavigated', frame => { if (frame === page.mainFrame()) navigations++; });
    await page.route('**/api/v1/**', async route => {
      const url = route.request().url(); let data = {}, status = 200;
      if (url.includes('/me')) data = { userId: 'driver-test', fullName: 'Lái xe test', role: 'lai_xe' };
      else if (url.includes('/dashboard/tasks')) data = { tasks: [task] };
      else if (url.includes('/map/yard')) data = { depots: [], stations: [], staffLocations: [] };
      else if (url.includes('/transition')) {
        if (failure) { status = 502; data = { error: { code: 'DRIVE_PERMISSION_FAILED', message: 'Ứng dụng chưa có quyền ghi thư mục Google Drive.' } }; }
        else data = { photoCount: 1 };
      }
      await route.fulfill({ status, json: data });
    });
    await page.goto(process.env.PHOTO_TEST_URL || 'http://localhost:3100/dashboard');
    const card = page.locator('.task-card').filter({ hasText: '50E12345' });
    await card.getByRole('button', { name: 'Giao trạm sạc', exact: true }).click();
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
    await page.evaluate(() => window.dispatchEvent(new Event('dispatch-tasks-refresh')));
    await card.getByAltText('Ảnh đã chọn: odo.png').waitFor();
    await card.getByRole('button', { name: 'Giao trạm sạc (1 ảnh)' }).click();
    await card.getByText('Ứng dụng chưa có quyền ghi thư mục Google Drive.').waitFor();
    await card.getByAltText('Ảnh đã chọn: odo.png').waitFor();
    await page.reload();
    await card.getByAltText('Ảnh đã chọn: odo.png').waitFor();
    await card.getByText('Đã tối ưu 1 ảnh', { exact: false }).waitFor();
    failure = false;
    await card.getByRole('button', { name: 'Giao trạm sạc (1 ảnh)' }).click();
    await card.getByText('Đã ghi nhận · 1 ảnh đã lưu Drive.').waitFor();
    assert.equal(await card.locator('img').count(), 0);
    await page.reload();
    await card.getByRole('button', { name: 'Giao trạm sạc', exact: true }).waitFor();
    assert.equal(await card.locator('img').count(), 0, 'Confirmed photo draft must be cleared');
    console.log('PASS: no navigation on select, thumbnail shown, realtime refresh preserves photo, failed upload retains photo, reload restores draft, success clears draft');
    await context.close();
  } finally { await browser.close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
