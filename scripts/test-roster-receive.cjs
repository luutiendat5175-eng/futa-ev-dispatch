const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { chromium } = require('playwright');

async function main() {
  const browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--use-fake-device-for-media-stream'] });
  try {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true,
      permissions: ['camera', 'geolocation'], geolocation: { latitude: 10.8, longitude: 106.7 },
    });
    const page = await context.newPage();
    const taskId = randomUUID();
    const row = {
      taskId, taskStatus: 'chua_sac', assignedUserId: null, receivingControl: null,
      scheduleId: 'test-schedule', licensePlate: '50E12345', depotId: 'test-depot', depotName: 'Bãi thử',
      chargingStation: 'Trạm thử', location: 'Chưa nhận', priority: 1, sequence: 1,
      departureAt: '2099-01-01T05:00:00Z',
    };
    let actor = { userId: 'test-driver', role: 'lai_xe', fullName: 'Lái xe thử' };
    let operation = null;
    let uploads = 0;
    await page.route('**/api/v1/**', async route => {
      const { pathname } = new URL(route.request().url());
      const method = route.request().method();
      let json = {};
      if (pathname.endsWith('/me')) json = actor;
      if (pathname.endsWith('/roster')) json = {
        receivingControlAvailable: true,
        routes: [{ routeCode: '65', routeName: 'Tuyến thử', ends: [{ name: 'Bến thử', rows: [row] }] }],
      };
      if (pathname.endsWith('/photo-operation')) {
        if (method === 'POST') operation = { id: randomUUID(), taskId, expectedStatus: row.taskStatus };
        json = { operation };
      }
      if (pathname.endsWith('/photos')) {
        uploads++;
        json = { uploadId: randomUUID(), ready: true };
      }
      if (pathname.endsWith('/confirm')) {
        const body = route.request().postDataJSON();
        assert.equal(body.uploadIds.length, 1, 'Only the retained photo may be confirmed');
        row.taskStatus = 'nhan_xe_dau_ben';
        row.location = 'Đang về sạc';
        operation = null;
        json = { task: { id: taskId, status: row.taskStatus }, event: { id: randomUUID() }, photoCount: 1 };
      }
      if (pathname.endsWith('/receiving-control')) {
        const { locked, note } = route.request().postDataJSON();
        assert.equal(actor.role, 'dieu_phoi');
        row.receivingControl = { locked, note, updatedAt: new Date().toISOString() };
        json = { control: row.receivingControl };
      }
      await route.fulfill({ json });
    });
    const url = process.env.ROSTER_TEST_URL ?? 'http://127.0.0.1:3100/roster';
    const plate = page.getByRole('button', { name: row.licensePlate, exact: true });
    const dialog = page.getByRole('dialog');
    await page.goto(url);
    await plate.click();
    await dialog.getByRole('button', { name: 'Chụp ảnh', exact: true }).click();
    const shutter = dialog.getByRole('button', { name: 'Chụp ảnh', exact: true });
    await dialog.locator('video').waitFor();
    await shutter.click();
    await dialog.getByText('Còn 4 ảnh').waitFor();
    await shutter.click();
    await dialog.getByText('Còn 3 ảnh').waitFor();
    await dialog.getByRole('button', { name: 'Xong, xem lại' }).click();
    await dialog.getByRole('button', { name: 'Xem ảnh 2', exact: true }).click();
    await dialog.getByRole('button', { name: 'Bỏ ảnh 2', exact: true }).click();
    assert.equal(uploads, 0, 'Review must not upload discarded pictures');
    await dialog.getByRole('button', { name: 'Xác nhận nhận xe (1 ảnh)' }).click();
    await page.getByText('Đã nhận xe 50E12345 và lưu ảnh.').waitFor();
    assert.equal(uploads, 1);

    row.taskStatus = 'chua_sac';
    row.location = 'Chưa nhận';
    actor = { userId: 'test-coordinator', role: 'dieu_phoi', fullName: 'Điều phối thử' };
    await page.reload();
    await plate.click();
    await dialog.getByRole('checkbox', { name: 'Khóa không cho nhận xe' }).check();
    await dialog.getByLabel('Ghi chú cho nhân viên').fill('Kiểm tra lốp');
    await dialog.getByRole('button', { name: 'Lưu thay đổi' }).click();
    await page.getByText('Đã lưu thay đổi cho xe 50E12345.').waitFor();

    actor = { userId: 'test-driver', role: 'lai_xe', fullName: 'Lái xe thử' };
    await page.reload();
    const lockedRow = page.getByRole('row').filter({ has: plate });
    await lockedRow.getByText('Kiểm tra lốp', { exact: true }).waitFor();
    assert.equal(await lockedRow.getByText('Có ghi chú', { exact: true }).count(), 0);
    assert.equal(await lockedRow.getByRole('cell').first().evaluate(cell => getComputedStyle(cell).backgroundColor), 'rgb(241, 245, 249)');
    await plate.click();
    await dialog.getByText('Kiểm tra lốp', { exact: true }).waitFor();
    assert.equal(await dialog.getByText('Chưa nhận', { exact: true }).count(), 0);
    assert.equal(await dialog.getByRole('button', { name: 'Chụp ảnh' }).count(), 0);
    assert.equal(await dialog.getByRole('checkbox').count(), 0);
    console.log('PASS roster receive: continuous capture, preview/removal, one photo submitted, coordinator control and driver read-only display');
  } finally {
    await browser.close();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
