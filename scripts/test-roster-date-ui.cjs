const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { loadTs } = require('./lib/load-ts.cjs');
const { currentOperatingDate } = loadTs('src/domain/operating-plans/routing.ts');

(async () => {
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    const current = currentOperatingDate(), future = new Date(Date.parse(current) + 86400000).toISOString().slice(0, 10);
    let requests = 0;
    await page.route('**/api/v1/**', async route => {
      const url = new URL(route.request().url()); let json = {};
      if (url.pathname.endsWith('/me')) json = { role: 'lai_xe', userId: 'driver', fullName: 'Lái xe thử' };
      if (url.pathname.endsWith('/roster')) {
        requests++;
        const date = url.searchParams.get('serviceDate') || current;
        const readOnly = date !== current;
        json = { context: { operatingDate: current, viewDate: date, readOnly, message: date === future ? null : 'Chưa có Bảng tài cho ngày đang chọn.' }, receivingControlAvailable: true,
          routes: date === future ? [{ routeCode: '65', routeName: 'Test', ends: [{ name: 'Bến thử', rows: [{ taskId: 'test-task', taskStatus: 'chua_sac', scheduleId: 's1', licensePlate: 'TEST202', depotName: 'Bãi thử', depotId: 'd1', chargingStation: 'Trạm thử', location: 'Chưa nhận', departureAt: future + 'T05:00:00Z', priority: 1, sequence: 1, assignedUserId: null }] }] }] : [] };
      }
      await route.fulfill({ json });
    });
    const base = process.env.UI_TEST_BASE || 'http://127.0.0.1:3141';
    await page.goto(base + '/roster?serviceDate=' + future);
    await page.getByText('TEST202', { exact: true }).waitFor();
    assert.equal(await page.getByRole('button', { name: 'TEST202', exact: true }).count(), 0);
    await page.getByText(/Chỉ xem ca/).waitFor();
    await page.getByRole('button', { name: 'Ca đang vận hành', exact: true }).click();
    await page.getByText('Chưa có Bảng tài cho ngày đang chọn.').waitFor();
    assert.equal(new URL(page.url()).searchParams.get('serviceDate'), null);
    assert.equal(await page.getByText('TEST202', { exact: true }).count(), 0);
    const before = requests;
    await page.getByRole('button', { name: 'Ca đang vận hành', exact: true }).click();
    await page.getByText('Chưa có Bảng tài cho ngày đang chọn.').waitFor();
    assert.ok(requests > before, 'Reset on the same date must still reload, not clear the board permanently');
    await page.getByLabel('Ngày Bảng tài', { exact: true }).fill(future);
    await page.getByText('TEST202', { exact: true }).waitFor();
    assert.equal(new URL(page.url()).searchParams.get('serviceDate'), future);
    await page.goto(base + '/vehicle-balance?serviceDate=' + future);
    await page.getByText(/Chỉ xem ca/).waitFor();
    await page.getByRole('heading', { name: 'Cân đối xe theo vị trí', level: 2 }).waitFor();
    console.log('PASS mobile dated views: future rows readable without receipt actions, date switch clears old rows, repeated current-date reset reloads, balance uses the same selected day');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
