const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');
const XLSX = require('xlsx');
function load(file) {
  const name = path.resolve(file), mod = new Module(name, module);
  mod.filename = name; mod.paths = Module._nodeModulePaths(path.dirname(name));
  mod.require = id => id === 'server-only' ? {} : id.startsWith('@/') ? load('src/' + id.slice(2) + '.ts') : require(id);
  mod._compile(ts.transpileModule(fs.readFileSync(name, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, name);
  return mod.exports;
}
async function main() {
  const { parseOvernightConfigSheet } = load('src/domain/route/parseOvernightConfigSheet.ts');
  const { GET } = load('src/app/api/v1/import/routes/template/route.ts');
  const response = await GET();
  assert.equal(response.status, 200);
  const book = XLSX.read(Buffer.from(await response.arrayBuffer()));
  assert.deepEqual(book.SheetNames, ['PA đậu đêm', 'Điều chuyển trạm']);
  const template = XLSX.utils.sheet_to_json(book.Sheets[book.SheetNames[0]], { header: 1 });
  assert.equal(template[0].length, 11);
  const rows = [template[0],
    ['65', 'Tuyến 65', 'Đầu vòng', 'Bãi A', 'Trạm A', 10, 20, 10, '', 10.5, 11.5],
    ['65', 'Tuyến 65', 'Đầu vòng', 'Bãi A', 'Trạm B', 10, 30, 10, '', 20.5, 21.5],
  ];
  book.Sheets[book.SheetNames[0]] = XLSX.utils.aoa_to_sheet(rows);
  book.Sheets['Điều chuyển trạm'] = XLSX.utils.aoa_to_sheet([
    ['Trạm đi', 'Trạm đến', 'Cự ly (km)', 'Thời gian di chuyển (phút)'], ['Trạm A', 'Trạm B', 7.5, 15],
  ]);
  const parsed = parseOvernightConfigSheet(XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }), 'pa.xlsx');
  assert.deepEqual(parsed.errors, []);
  assert.deepEqual(parsed.rows.map(row => row.routeEndKey), ['Đầu vòng__A', 'Đầu vòng__B']);
  assert.equal(parsed.rows[1].returnKm, 21.5);
  assert.deepEqual(parsed.transfers, [{ fromStation: 'Trạm A', toStation: 'Trạm B', distanceKm: 7.5, travelMinutes: 15 }]);
  const { appendTripSheets, workbookResponse } = load('src/infrastructure/operating-plans/tripWorkbook.ts');
  const output = XLSX.utils.book_new();
  const trips = Array.from({ length: 1505 }, (_, index) => ({ id: `trip-${index}`, kind: 'outbound', state: 'completed',
    from_name: 'Bãi A', to_name: 'Trạm B', plan_name: 'PA2', plan_version: 2, started_at: '2026-12-22T14:00:00Z',
    completed_at: '2026-12-22T14:30:00Z', distance_km: index ? 20 : null, adjustment_km: index ? 2 : 0,
    adjustment_note: index ? 'Đi vòng' : null, reroutes: [{}], profiles: { employee_code: 'LX1', full_name: 'Lái xe thử' },
    vehicles: { license_plate: `50E${index}` },
  }));
  appendTripSheets(output, { plan: { service_date: '2026-12-22' }, trips, people: [] });
  const result = workbookResponse(output, 'cham-cong.xlsx');
  assert.match(result.headers.get('content-type'), /spreadsheetml/);
  const decoded = XLSX.read(Buffer.from(await result.arrayBuffer()));
  assert.deepEqual(decoded.SheetNames, ['Sản lượng', 'Chi tiết chuyến']);
  const details = XLSX.utils.sheet_to_json(decoded.Sheets['Chi tiết chuyến'], { defval: '' });
  assert.equal(details.length, 1505, 'All rows beyond the 1000-row API page are retained');
  assert.equal(details[0]['Km định mức'], '');
  assert.equal(details[0]['Km ghi nhận'], '');
  assert.equal(details[1504]['Km ghi nhận'], 22);
  assert.equal(details[1504]['Số lần đổi đích'], 1);
  console.log('PASS PA workbook: round-trip import, A/B endpoints, directional norms, station transfers; Excel export: 1505 trips, unknown legacy km and approved adjustments');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
