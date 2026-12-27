const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');
const XLSX = require('xlsx');

exports.verify = async function verify({ plan, trips, stations, expectedCount, expectedKm, outputPath }) {
  const records = { daily_plans: [plan], dispatch_trips: trips, charging_stations: stations };
  const db = { from(table) {
    let rows = records[table];
    assert.ok(rows, table);
    const query = { select: () => query, order: () => query, limit: () => query,
      eq(key, value) { rows = rows.filter(row => row[key] === value); return query; },
      neq(key, value) { rows = rows.filter(row => row[key] !== value); return query; },
      in(key, values) { rows = rows.filter(row => values.includes(row[key])); return query; },
      range(from, to) { return Promise.resolve({ data: rows.slice(from, to + 1), error: null }); },
      maybeSingle() { return Promise.resolve({ data: rows[0] ?? null, error: null }); },
      then(resolve, reject) { return Promise.resolve({ data: rows, error: null }).then(resolve, reject); },
    }; return query;
  } };
  function load(file) {
    const filename = path.resolve(file), mod = new Module(filename, module);
    mod.filename = filename; mod.paths = Module._nodeModulePaths(path.dirname(filename));
    mod.require = id => id === 'server-only' ? {} : id === '@/infrastructure/supabase/server' ? { createServiceRoleClient: () => db }
      : id.startsWith('@/') ? load('src/' + id.slice(2) + '.ts') : id.startsWith('.') ? load(path.resolve(path.dirname(file), id) + '.ts') : require(id);
    mod._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, filename);
    return mod.exports;
  }
  const { loadTripReport } = load('src/infrastructure/operating-plans/tripReport.ts');
  const report = await loadTripReport({ userId: 'admin-test', role: 'admin' }, new URLSearchParams({ serviceDate: plan.service_date }));
  assert.equal(report.summary.completed, expectedCount);
  assert.equal(Math.round(report.summary.totalKm * 100) / 100, expectedKm);
  const { appendTripSheets, workbookResponse } = load('src/infrastructure/operating-plans/tripWorkbook.ts');
  const book = XLSX.utils.book_new(); appendTripSheets(book, report);
  const response = workbookResponse(book, 'test.xlsx');
  const bytes = Buffer.from(await response.arrayBuffer());
  const decoded = XLSX.read(bytes);
  const summary = XLSX.utils.sheet_to_json(decoded.Sheets['Sản lượng']);
  const detail = XLSX.utils.sheet_to_json(decoded.Sheets['Chi tiết chuyến']);
  assert.equal(summary.reduce((sum, row) => sum + row['Tổng chuyến hoàn thành'], 0), expectedCount);
  assert.equal(Math.round(summary.reduce((sum, row) => sum + row['Km đã đối soát'], 0) * 100) / 100, expectedKm);
  assert.equal(detail.filter(row => row['Trạng thái'] === 'Hoàn thành').length, expectedCount);
  assert.equal(new Set(detail.map(row => row['Mã chuyến'])).size, detail.length);
  if (outputPath) fs.writeFileSync(outputPath, bytes);
  console.log('PASS real ledger → KPI → Excel: matching completed-trip totals, km and unique trip IDs');
  return { report, summary, detail };
};
