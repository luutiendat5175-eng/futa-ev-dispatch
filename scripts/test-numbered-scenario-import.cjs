const assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), Module = require('node:module');
const ts = require('typescript'), XLSX = require('xlsx');
let role = 'admin'; const saves = [];
const family = { id: 'family2', number: 2, label: 'Dự phòng', config_id: 'config2', revision: 1, effective_from: '2026-12-21' };
const stored = { config_id: 'config2', route_code: '65', route_name: 'Tuyến 65', route_end_name: 'Bến A', route_end_key: 'Bến A',
  overnight_depot_id: 'd', charging_station_id: 's', planned_vehicle_count: 10, mobilization_minutes: 20, buffer_minutes: 10, note: null, outbound_km: 10, return_km: 11,
  depots: { name: 'Bãi A' }, charging_stations: { name: 'Trạm A' } };
const records = {
  operating_scenario_library: [family], operating_scenarios: [{ id: 'family2', current_config_id: 'config2' }],
  overnight_plan_configs: [{ id: 'old', scenario_revision: 1, name: 'PA2', effective_from: '2026-12-20' },
    { id: 'config2', scenario_revision: 2, name: 'PA2', effective_from: '2026-12-21' }],
  depots: [{ id: 'd', name: 'Bãi A', is_active: true }], charging_stations: [{ id: 's', name: 'Trạm A', is_active: true }],
  overnight_plan_config_ends: [{ ...stored, config_id: 'old', note: 'old file' }, stored], overnight_plan_transfers: [],
};
const db = { from(table) {
  let rows = records[table]; assert.ok(rows, table);
  const q = { select: () => q, order: () => q, limit: () => q,
    eq(key, value) { rows = rows.filter(row => row[key] === value); return q; },
    range(a, b) { return Promise.resolve({ data: rows.slice(a, b + 1), error: null }); },
    maybeSingle() { return Promise.resolve({ data: rows[0] ?? null, error: null }); },
    then(resolve, reject) { return Promise.resolve({ data: rows, error: null }).then(resolve, reject); },
  }; return q;
}, async rpc(name, args) {
  assert.equal(name, 'save_numbered_scenario'); saves.push(args);
  return { data: { id: 'saved', scenarioId: args.p_scenario ?? 'family3', number: args.p_expected_number, revision: 2 }, error: null };
} };
function load(file) {
  const filename = path.resolve(file), m = new Module(filename, module); m.filename = filename; m.paths = Module._nodeModulePaths(path.dirname(filename));
  m.require = id => id === 'server-only' ? {} : id === '@/infrastructure/supabase/server' ? { createServiceRoleClient: () => db }
    : id === '@/infrastructure/auth/getCurrentUserContext' ? { getCurrentUserContext: async () => ({ userId: 'admin', role }), UnauthenticatedError: class extends Error {} }
      : id.startsWith('@/') ? load('src/' + id.slice(2) + '.ts') : id.startsWith('.') ? load(path.resolve(path.dirname(file), id) + '.ts') : require(id);
  m._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, filename);
  return m.exports;
}
async function main() {
  const { POST } = load('src/app/api/v1/import/routes/route.ts');
  const contents = note => {
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([
      ['Mã tuyến', 'Tên tuyến', 'Đầu bến', 'Bãi đậu đêm', 'Trạm sạc', 'Số xe PA', 'Thời gian huy động (phút)', 'Buffer (phút)', 'Ghi chú', 'Cự ly bãi → trạm (km)', 'Cự ly trạm → bãi (km)'],
      ['65', 'Tuyến 65', 'Bến A', 'Bãi A', 'Trạm A', 10, 20, 10, note, 10, 11],
    ]), 'PA đậu đêm'); return XLSX.write(book, { type: 'buffer', bookType: 'xlsx' });
  };
  async function request({ note = '', token, scenarioId = 'family2', confirm = false } = {}) {
    const form = new FormData(); form.set('scenarioId', scenarioId); form.set('label', 'Dự phòng'); form.set('effectiveFrom', '2026-12-21');
    form.set('file', new File([contents(note)], 'PA2.xlsx')); if (token) form.set('token', token); if (confirm) form.set('confirm', 'true');
    const response = await POST(new Request('http://test/api/v1/import/routes', { method: 'POST', body: form }));
    return { status: response.status, body: await response.json() };
  }
  const same = await request(); assert.equal(same.status, 200); assert.equal(same.body.unchanged, true);
  await request({ confirm: true, token: same.body.token }); assert.equal(saves.length, 0, 'Unchanged file must not create revisions');
  const preview = await request({ note: 'Sửa ghi chú' }); assert.equal(preview.body.changed, 1); assert.equal(saves.length, 0);
  const bad = await request({ note: 'Sửa ghi chú', confirm: true, token: 'invalid' }); assert.equal(bad.status, 409);
  family.config_id = 'newer';
  assert.equal((await request({ note: 'Sửa ghi chú', confirm: true, token: preview.body.token })).status, 409);
  family.config_id = 'config2';
  const updated = await request({ note: 'Sửa ghi chú', confirm: true, token: preview.body.token }); assert.equal(updated.status, 200);
  assert.equal(saves.length, 1); assert.equal(saves[0].p_scenario, 'family2'); assert.equal(saves[0].p_expected_config, 'config2');
  const createPreview = await request({ scenarioId: '' }); assert.equal(createPreview.body.number, 3);
  await request({ scenarioId: '', confirm: true, token: createPreview.body.token }); assert.equal(saves[1].p_scenario, null); assert.equal(saves[1].p_expected_number, 3);
  role = 'lai_xe'; assert.equal((await request()).status, 403); role = 'admin';
  const { GET } = load('src/app/api/v1/export/overnight-plan/route.ts');
  const exported = await GET(new Request('http://test/api/v1/export/overnight-plan?scenarioId=family2'));
  assert.equal(exported.status, 200);
  const output = XLSX.read(Buffer.from(await exported.arrayBuffer()));
  const meta = XLSX.utils.sheet_to_json(output.Sheets['Thông tin PA']);
  const rows = XLSX.utils.sheet_to_json(output.Sheets['PA đậu đêm']);
  assert.equal(meta[0]['Phiên bản'], 2); assert.equal(rows.length, 1); assert.notEqual(rows[0]['Ghi chú'], 'old file');
  console.log('PASS actual import/export routes: preview only, no-op, stale/tampered confirmations, update vs create, role restriction and latest selected PA export');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
