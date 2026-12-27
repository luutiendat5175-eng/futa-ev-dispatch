// Browser regression with synthetic data and intercepted APIs only.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { chromium } = require('playwright');

(async () => {
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    page.setDefaultTimeout(10000);
    const errors = []; page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(() => {
      window.testMapLines = 0;
      const marker = { addTo() { return this; }, bindPopup() {} };
      const map = { setView() { return this; }, remove() {}, invalidateSize() {}, addLayer() {} };
      window.L = {
        map: () => map,
        tileLayer: () => ({ addTo() {}, on() {}, setUrl() {} }),
        layerGroup: () => ({ clearLayers() { window.testMapLines = 0; } }),
        circleMarker: () => marker,
        polyline: () => ({ addTo() { window.testMapLines++; return this; }, bindPopup() {} }),
      };
    });
    const task = { id: 'task', task_type: 'di_chuyen', vehicle_id: 'vehicle', daily_plan_id: 'plan',
      status: 'nhan_xe_dau_ben', assigned_profile_id: 'driver', from_depot_id: 'depot', to_station_id: 'station',
      eta_at: null, priority_lct_at: null, completed_at: null, created_at: '2026-12-27T13:00:00Z', updated_at: '2026-12-27T13:23:00Z',
      vehicles: { license_plate: 'TEST-MAP', vehicle_type_code: 'B30' }, charging_stations: { name: 'Trạm thử' },
      daily_vehicle_schedules: { roster_sequence: 1, earliest_departure_at: null, plan_route_ends: { route_code: 'TEST' } } };
    let mapRequests = 0, applied = 0;
    await page.route('**/api/v1/**', async route => {
      const url = new URL(route.request().url()); let json = {};
      if (url.pathname.endsWith('/me')) json = { userId: 'admin', role: 'admin', fullName: 'Admin thử' };
      if (url.pathname.endsWith('/map/yard')) {
        mapRequests++;
        json = { depots: [{ id: 'depot', name: 'Bãi cũ', x: 10.8, y: 106.6 }], stations: [{ id: 'station', name: 'Trạm thử', x: 10.9, y: 106.7 }],
          staffLocations: [{ taskId: 'task', employeeId: 'driver', vehiclePlate: 'TEST-MAP', employeeName: 'Lái xe thử',
            occurredAt: task.updated_at, depotId: 'depot', stationId: 'station', kind: 'outbound', isLate: false }] };
      }
      if (url.pathname.endsWith('/dashboard/tasks')) json = { tasks: [task], plan: { id: 'plan' } };
      if (url.pathname.endsWith('/operating-plans/dispatch')) json = { vehicles: [], policy: { targetSoc: 90, maxAgeMinutes: 20 } };
      if (url.pathname.endsWith('/operating-plans')) {
        if (route.request().method() === 'POST') {
          const body = route.request().postDataJSON();
          if (body.action !== 'preview') applied++;
          json = { token: 'preview', planName: 'PA1 v11', newShift: false, canApply: true, missingPairs: [], stationDecisions: [], unknownCount: 0,
            changes: [{ routeCode: 'TEST', routeEnd: 'Đầu bến thử', fromDepot: 'Bãi cũ', toDepot: 'Bãi mới', fromStation: 'Trạm thử', toStation: 'Trạm thử', vehicles: 5, outboundKm: 12, returnKm: 14 }] };
        } else json = { scenarios: [{ id: 'pa1', number: 1, label: 'Mặc định', config_id: 'new-config', revision: 11, effective_from: '2026-12-27', row_count: 155, missing_distance_rows: 0 }],
          canApply: true, canChooseFlow: true, nextNumber: 2, plan: { service_date: '2026-12-27', operating_config_id: 'old-config', version: 1 }, current: { scenario_id: 'pa1', scenario_revision: 9 } };
      }
      await route.fulfill({ json });
    });
    const base = process.env.PLAN_TEST_URL ?? 'http://127.0.0.1:3141';
    await page.goto(base + '/dashboard');
    await page.waitForFunction(() => window.testMapLines === 1);
    assert.equal(mapRequests, 1);
    await page.evaluate(task => window.dispatchEvent(new CustomEvent('dispatch-task-updated', { detail: { task: { ...task, status: 'chua_sac', updated_at: '2026-12-27T13:32:00Z' } } })), task);
    await page.waitForFunction(() => window.testMapLines === 0);
    assert.equal(mapRequests, 1, 'Rollback clears the route before the next map poll');
    await page.goto(base + '/import-demo');
    await page.getByText('Ca 2026-12-27 đang dùng PA1 v9.', { exact: false }).waitFor();
    await page.getByRole('button', { name: 'Đối chiếu trước khi áp dụng', exact: true }).click();
    await page.getByText('Bãi đậu: Bãi cũ → Bãi mới', { exact: false }).waitFor();
    assert.equal(applied, 0, 'Viewing a revision mismatch and preview cannot apply a PA');
    fs.mkdirSync('artifacts/operating-plans', { recursive: true });
    await page.locator('section').filter({ has: page.getByRole('heading', { name: 'Phương án đậu đêm', exact: true }) }).screenshot({ path: 'artifacts/operating-plans/pending-baseline-ui.png' });
    assert.deepEqual(errors, []);
    console.log('PASS browser: rollback clears moving line without map refetch; current/latest PA revisions and depot correction are visible; preview never applies');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
