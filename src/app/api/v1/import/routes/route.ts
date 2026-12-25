import { NextResponse } from 'next/server';
import { parseOvernightConfigSheet } from '@/domain/route/parseOvernightConfigSheet';
import { paTextKey } from '@/domain/route/paConfigMerge';
import { createServiceRoleClient } from '@/infrastructure/supabase/server';
import { getCurrentUserContext, UnauthenticatedError } from '@/infrastructure/auth/getCurrentUserContext';
import { canPerform } from '@/shared/permissions/permissionMatrix';
import { planErrorResponse } from '@/infrastructure/operating-plans/errors';
import { createHash } from 'node:crypto';
import { readScenarioLibrary, readScenarioRows } from '@/infrastructure/operating-plans/scenarioData';
import { diffScenarioRows } from '@/domain/operating-plans/scenarioLibrary';
import { fetchAllPages } from '@/infrastructure/supabase/fetchAllPages';

export async function POST(request: Request) {
  try {
    const actor = await getCurrentUserContext();
    if (!canPerform(actor.role, 'import_bang_tuyen_sheet')) return NextResponse.json({ error: { message: 'Chỉ admin hoặc điều độ được import phương án.' } }, { status: 403 });
    const form = await request.formData();
    const file = form.get('file');
    if (!(file instanceof File) || file.size > 10_000_000) return NextResponse.json({ error: { message: 'Chọn file PA tối đa 10 MB.' } }, { status: 400 });
    const label = String(form.get('label') ?? '').trim().replace(/^PA\s*\d+[\s_:–—-]*/i, '');
    const scenarioId = String(form.get('scenarioId') ?? '').trim();
    const confirmed = form.get('confirm') === 'true';
    const effectiveFrom = String(form.get('effectiveFrom') ?? '').trim();
    if (label.length > 100 || !/^\d{4}-\d{2}-\d{2}$/.test(effectiveFrom)) return NextResponse.json({ error: { message: 'Nhập mô tả và ngày hiệu lực hợp lệ.' } }, { status: 400 });
    const parsed = parseOvernightConfigSheet(Buffer.from(await file.arrayBuffer()), file.name);
    if (!parsed.rows.length || parsed.errors.length) return NextResponse.json({ error: { message: 'File PA chưa hợp lệ.', details: parsed.errors } }, { status: 422 });
    const db = createServiceRoleClient();
    const library = await readScenarioLibrary(db);
    const scenario = scenarioId ? library.find(item => item.id === scenarioId) : null;
    if (scenarioId && !scenario) return NextResponse.json({ error: { message: 'Chọn PA cần cập nhật.' } }, { status: 400 });
    const number = scenario?.number ?? Math.max(0, ...library.map(item => item.number)) + 1;
    const expectedConfigId = scenario?.config_id ?? null;
    const [depots, stations] = await Promise.all([
      db.from('depots').select('id,name').eq('is_active', true),
      db.from('charging_stations').select('id,name').eq('is_active', true),
    ]);
    if (depots.error) throw depots.error;
    if (stations.error) throw stations.error;
    const depotByName = new Map<string, string>((depots.data ?? []).map((row: { name: string; id: string }) => [paTextKey(row.name), row.id]));
    const stationByName = new Map<string, string>((stations.data ?? []).map((row: { name: string; id: string }) => [paTextKey(row.name), row.id]));
    const missing = parsed.rows.flatMap(row => [
      depotByName.has(paTextKey(row.depotName)) ? null : `Dòng ${row.sourceRow}: chưa có bãi “${row.depotName}”.`,
      stationByName.has(paTextKey(row.stationName)) ? null : `Dòng ${row.sourceRow}: chưa có trạm “${row.stationName}”.`,
    ]).filter(Boolean);
    for (const transfer of parsed.transfers) {
      if (!stationByName.has(paTextKey(transfer.fromStation)) || !stationByName.has(paTextKey(transfer.toStation))) missing.push(`Chưa có trạm điều chuyển “${transfer.fromStation} → ${transfer.toStation}”.`);
    }
    if (missing.length) return NextResponse.json({ error: { message: 'Cần bổ sung địa điểm vào danh mục.', details: missing } }, { status: 422 });
    const rows = parsed.rows.map(row => ({
      route_code: row.routeCode, route_name: row.routeName, route_end_name: row.routeEndName, route_end_key: row.routeEndKey,
      overnight_depot_id: depotByName.get(paTextKey(row.depotName)), charging_station_id: stationByName.get(paTextKey(row.stationName)),
      planned_vehicle_count: row.plannedVehicleCount, mobilization_minutes: row.mobilizationMinutes,
      buffer_minutes: row.bufferMinutes, note: row.note, outbound_km: row.outboundKm, return_km: row.returnKm,
    }));
    const transfers = parsed.transfers.map(row => ({
      from_station_id: stationByName.get(paTextKey(row.fromStation)), to_station_id: stationByName.get(paTextKey(row.toStation)),
      distance_km: row.distanceKm, travel_minutes: row.travelMinutes,
    }));
    const missingKm = rows.filter(row => row.outbound_km === null || row.return_km === null).length;
    const currentRows = expectedConfigId ? await readScenarioRows(expectedConfigId, db) : [];
    const changes = diffScenarioRows(currentRows, rows as typeof currentRows);
    type Transfer = { from_station_id: string | undefined; to_station_id: string | undefined; distance_km: number; travel_minutes: number };
    const currentTransfers = expectedConfigId ? await fetchAllPages<Transfer>((from, to) => db.from('overnight_plan_transfers')
      .select('from_station_id,to_station_id,distance_km,travel_minutes').eq('config_id', expectedConfigId).order('from_station_id').order('to_station_id').range(from, to)) : [];
    const sorted = (value: Transfer[]) => JSON.stringify(value.map(item => JSON.stringify([
      item.from_station_id, item.to_station_id, Number(item.distance_km), Number(item.travel_minutes),
    ])).sort());
    const transfersChanged = sorted(currentTransfers) !== sorted(transfers);
    const unchanged = Boolean(scenario && !changes.added.length && !changes.changed.length && !changes.removed.length && !transfersChanged
      && scenario.label === label && scenario.effective_from === effectiveFrom);
    const token = createHash('sha256').update(JSON.stringify({ scenarioId, expectedConfigId, number, label, effectiveFrom, rows, transfers })).digest('hex');
    if (!confirmed) return NextResponse.json({ preview: true, token, number, unchanged, rowCount: rows.length, missingKm,
      added: changes.added.length, changed: changes.changed.length, removed: changes.removed.length, transfersChanged,
      details: [...changes.added, ...changes.changed, ...changes.removed].slice(0, 12).map(row => `Tuyến ${row.route_code} · ${row.route_end_name}`) });
    if (form.get('token') !== token) return planErrorResponse({ message: 'SCENARIO_VERSION_CHANGED' });
    if (unchanged) return NextResponse.json({ id: expectedConfigId, scenarioId, message: `PA${number} không thay đổi, giữ nguyên phiên bản hiện tại.` });
    const { data, error } = await db.rpc('save_numbered_scenario', {
      p_actor: actor.userId, p_scenario: scenarioId || null, p_label: label, p_effective_from: effectiveFrom,
      p_source: file.name, p_rows: rows, p_transfers: transfers, p_expected_config: expectedConfigId, p_expected_number: number,
    });
    if (error) return planErrorResponse(error);
    return NextResponse.json({ ...data, message: `Đã ${scenarioId ? 'cập nhật' : 'thêm'} PA${number} · v${data.revision}.${missingKm ? ` Còn ${missingKm} đầu bến thiếu cự ly, chưa thể áp dụng.` : ''}` });
  } catch (error) {
    if (error instanceof UnauthenticatedError) return NextResponse.json({ error: { message: 'Bạn cần đăng nhập.' } }, { status: 401 });
    return planErrorResponse(error);
  }
}
