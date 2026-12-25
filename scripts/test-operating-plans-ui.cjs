// Browser smoke test against a local production build. All API requests are
// intercepted. This script never changes a live plan or a real work record.
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const XLSX = require('xlsx');
const fs = require('node:fs');

async function main() {
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  let page;
  try {
    const base = process.env.PLAN_TEST_URL ?? 'http://127.0.0.1:3139';
    page = await browser.newPage({ viewport: { width: 390, height: 844 }, permissions: ['geolocation'], geolocation: { latitude: 10.8, longitude: 106.6 } });
    page.setDefaultTimeout(10000);
    page.on('pageerror', error => console.error('UI error:', error.message));
    let role = 'admin', applied = 0, detailRequests = 0;
    const configs = [
      { id: 'pa1', name: 'PA1 bình thường', version: 1, effective_from: '2026-12-01', status: 'active' },
      { id: 'pa2', name: 'PA2 dự phòng', version: 2, effective_from: '2026-12-01', status: 'draft' },
    ];
    const scenarios = configs.map((item, index) => ({ id: item.id, number: index + 1, label: index ? 'Dự phòng' : 'Mặc định', config_id: item.id, revision: index ? 1 : 8, effective_from: item.effective_from, row_count: 2, missing_distance_rows: 0 }));
    let imported = 0, exportedScenario = '';
    const trip = { id: 'trip1', driver_id: 'driver', kind: 'outbound', state: 'completed', from_name: 'Quang Trung', to_name: 'Hóc Môn',
      plan_name: configs[1].name, plan_version: 2, distance_km: 20, adjustment_km: 0, reroutes: [{}],
      started_at: '2026-12-22T14:00:00Z', completed_at: '2026-12-22T14:30:00Z', vehicles: { license_plate: '50E12345' } };
    const book = XLSX.utils.book_new();
    for (const name of ['Vào ra ca', 'Sản lượng', 'Chi tiết chuyến']) XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([['Kiểm thử']]), name);
    const excel = XLSX.write(book, { type: 'buffer', bookType: 'xlsx' });
    await page.route('**/api/v1/**', async route => {
      const url = new URL(route.request().url());
      let json = {};
      if (url.pathname.endsWith('/me')) json = { userId: 'test', role, fullName: 'Nhân viên thử' };
      if (url.pathname.endsWith('/operating-plans')) {
        if (route.request().method() === 'POST') {
          const body = route.request().postDataJSON();
          assert.equal(body.scenarioId, 'pa2');
          assert.equal(body.configId, scenarios[1].config_id);
          if (body.action === 'preview') json = { token: 'reviewed', planName: configs[1].name, newShift: false,
            changes: [{ routeCode: '65', routeEnd: 'Quang Trung', fromStation: 'An Phú Đông', toStation: 'Hóc Môn', vehicles: 3 }] };
          else { assert.equal(body.token, 'reviewed'); applied++; json = { applied: true, planName: configs[1].name }; }
        } else json = { scenarios, nextNumber: scenarios.length + 1,
          current: { scenario_id: applied ? 'pa2' : 'pa1', scenario_revision: applied ? 1 : 8 },
          plan: { service_date: '2026-12-22', operating_config_id: applied ? 'pa2' : 'pa1' }, canApply: role === 'admin' };
      }
      if (url.pathname.endsWith('/import/routes')) {
        const form = await new Request('http://test', { method: 'POST', headers: route.request().headers(), body: route.request().postDataBuffer() }).formData();
        const creating = !form.get('scenarioId');
        const number = creating ? 3 : 2;
        if (form.get('confirm') !== 'true') json = { token: 'file-reviewed', number, unchanged: false, rowCount: 2, missingKm: 0, added: creating ? 2 : 0, changed: creating ? 0 : 1, removed: 0, transfersChanged: false, details: [] };
        else {
          assert.equal(form.get('token'), 'file-reviewed'); imported++;
          if (creating) scenarios.push({ ...scenarios[1], id: 'pa3', number: 3, config_id: 'pa3', revision: 1, label: 'Dự phòng 3' });
          else { assert.equal(form.get('scenarioId'), 'pa2'); scenarios[1].config_id = 'pa2-r2'; scenarios[1].revision = 2; }
          json = { id: scenarios[number - 1].config_id, scenarioId: 'pa' + number, number, revision: creating ? 1 : 2, message: 'Đã cập nhật PA' + number };
        }
      }
      if (url.pathname.endsWith('/export/overnight-plan')) { exportedScenario = url.searchParams.get('scenarioId'); return route.fulfill({ body: excel, contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }); }
      if (url.pathname.endsWith('/kpi')) {
        if (url.searchParams.has('detailUser')) detailRequests++;
        json = { plan: { service_date: '2026-12-22' }, stations: [], canChooseDate: role !== 'lai_xe', isPersonal: role === 'lai_xe', canAdjust: role === 'admin',
          people: [{ profileId: 'driver', name: 'Lái xe thử', employeeCode: 'LX1', outboundCompleted: 1, returnCompleted: 0, transferCompleted: 0, completed: 1, totalKm: 20 }],
          trips: url.searchParams.has('detailUser') || role === 'lai_xe' ? [trip] : [],
          summary: { completed: 1, outboundCompleted: 1, returnCompleted: 0, transferCompleted: 0, totalKm: 20, missingDistance: 0 } };
      }
      if (url.pathname.endsWith('/attendance')) json = { plan: { service_date: '2026-12-22' }, sessions: [], activeSession: null, actorRole: role, actorName: 'Nhân viên thử' };
      if (url.pathname.endsWith('/export')) return route.fulfill({ body: excel, contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
      return route.fulfill({ json });
    });
    await page.goto(base + '/import-demo');
    await page.getByRole('heading', { name: 'Phương án đậu đêm', exact: true }).waitFor();
    await page.getByLabel('Phương án', { exact: true }).selectOption('pa2');
    await page.getByRole('button', { name: 'Đối chiếu trước khi áp dụng', exact: true }).click();
    await page.getByText('An Phú Đông → Hóc Môn · 3 xe', { exact: false }).waitFor();
    assert.equal(applied, 0, 'Preview cannot apply the plan');
    fs.mkdirSync('artifacts/operating-plans', { recursive: true });
    const planPanel = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Phương án đậu đêm', exact: true }) });
    await planPanel.screenshot({ path: 'artifacts/operating-plans/mobile-preview.png' });
    await page.getByRole('button', { name: 'Xác nhận áp dụng', exact: true }).click();
    await page.getByRole('status').getByText('Đã áp dụng', { exact: false }).waitFor();
    assert.equal(applied, 1);
    const library = page.getByRole('region', { name: 'Các phương án hiện tại' });
    assert.equal(await library.locator('tbody tr').count(), 2);
    await page.getByLabel('Lưu vào phương án').selectOption('pa2');
    await page.getByLabel('File phương án').setInputFiles({ name: 'PA2.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: Buffer.from('mock workbook') });
    await page.getByRole('button', { name: 'Kiểm tra file', exact: true }).click();
    await page.getByRole('button', { name: 'Xác nhận cập nhật PA2', exact: true }).waitFor();
    assert.equal(imported, 0, 'File preview cannot create a revision');
    await page.getByRole('button', { name: 'Xác nhận cập nhật PA2', exact: true }).click();
    await page.getByRole('status').filter({ hasText: 'Đã cập nhật PA2' }).waitFor();
    assert.equal(await library.locator('tbody tr').count(), 2, 'Updating PA2 keeps one row for PA2');
    await library.getByRole('cell', { name: 'v2', exact: true }).waitFor();
    const paDownload = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Tải dữ liệu PA đã chọn', exact: true }).click(); await paDownload;
    assert.equal(exportedScenario, 'pa2');
    await page.getByLabel('Lưu vào phương án').selectOption('new');
    await page.getByLabel('File phương án').setInputFiles({ name: 'PA3.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: Buffer.from('mock workbook') });
    await page.getByRole('button', { name: 'Kiểm tra file', exact: true }).click();
    await page.getByRole('button', { name: 'Xác nhận thêm PA3', exact: true }).click();
    await page.getByRole('status').filter({ hasText: 'Đã cập nhật PA3' }).waitFor();
    assert.equal(await library.locator('tbody tr').count(), 3);
    role = 'dieu_do';
    await page.reload();
    await page.getByRole('heading', { name: 'Phương án đậu đêm', exact: true }).waitFor();
    await page.getByRole('cell', { name: /PA2 · Dự phòng/ }).waitFor();
    assert.equal(await page.getByRole('button', { name: 'Đối chiếu trước khi áp dụng', exact: true }).count(), 0);
    role = 'admin';
    await page.goto(base + '/kpi');
    await page.getByRole('button', { name: 'Chi tiết', exact: true }).click();
    await page.getByText('Quang Trung → Hóc Môn', { exact: false }).waitFor();
    assert.equal(detailRequests, 1);
    await page.goto(base + '/attendance');
    const downloaded = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Xuất Excel', exact: true }).click();
    const download = await downloaded;
    assert.match(download.suggestedFilename(), /\.xlsx$/);
    const actual = XLSX.read(fs.readFileSync(await download.path()));
    assert.deepEqual(actual.SheetNames, ['Vào ra ca', 'Sản lượng', 'Chi tiết chuyến']);
    role = 'lai_xe';
    await page.goto(base + '/kpi');
    await page.getByRole('heading', { name: 'KPI cá nhân', exact: true }).waitFor();
    assert.equal(await page.getByRole('button', { name: 'Xuất Excel', exact: true }).count(), 0);
    assert.equal(await page.getByLabel('Ngày vận doanh', { exact: true }).count(), 0);
    role = 'admin';
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto(base + '/import-demo');
    await page.getByLabel('Phương án', { exact: true }).selectOption('pa2');
    await page.getByRole('button', { name: 'Đối chiếu trước khi áp dụng', exact: true }).click();
    await page.getByRole('button', { name: 'Xác nhận áp dụng', exact: true }).waitFor();
    await planPanel.screenshot({ path: 'artifacts/operating-plans/desktop-preview.png' });
    assert.equal(await page.getByRole('heading', { name: '5. Import bảng tài tiêu chuẩn', exact: true }).count(), 0);
    console.log('PASS mobile/desktop UI: one row per PA, update PA2, create PA3, confirm before saving, download selected PA, switching, role restrictions and Excel');
  } catch (error) {
    if (page) {
      fs.mkdirSync('artifacts/operating-plans', { recursive: true });
      await page.screenshot({ path: 'artifacts/operating-plans/ui-failure.png', fullPage: true });
      console.error((await page.locator('body').innerText()).slice(-4500));
    }
    throw error;
  } finally { await browser.close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
