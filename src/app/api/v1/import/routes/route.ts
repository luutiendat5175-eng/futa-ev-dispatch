import { NextResponse } from 'next/server';
import { parseOvernightConfigSheet } from '@/domain/route/parseOvernightConfigSheet';
import { paTextKey } from '@/domain/route/paConfigMerge';
import { createServiceRoleClient } from '@/infrastructure/supabase/server';
import { getCurrentUserContext, UnauthenticatedError } from '@/infrastructure/auth/getCurrentUserContext';
import { canPerform } from '@/shared/permissions/permissionMatrix';
import { planErrorResponse } from '@/infrastructure/operating-plans/errors';

export async function POST(request: Request) {
  try {
    const actor = await getCurrentUserContext();
    if (!canPerform(actor.role, 'import_bang_tuyen_sheet')) return NextResponse.json({ error: { message: 'Chỉ admin hoặc điều độ được import phương án.' } }, { status: 403 });
    const form = await request.formData();
    const file = form.get('file');
    if (!(file instanceof File) || file.size > 10_000_000) return NextResponse.json({ error: { message: 'Chọn file PA tối đa 10 MB.' } }, { status: 400 });
    const name = String(form.get('name') ?? '').trim() || file.name.replace(/\.[^.]+$/, '');
    const effectiveFrom = String(form.get('effectiveFrom') ?? '').trim();
    if (!name || name.length > 120 || !/^\d{4}-\d{2}-\d{2}$/.test(effectiveFrom)) return NextResponse.json({ error: { message: 'Nhập tên phương án và ngày hiệu lực hợp lệ.' } }, { status: 400 });
    const parsed = parseOvernightConfigSheet(Buffer.from(await file.arrayBuffer()), file.name);
    if (!parsed.rows.length || parsed.errors.length) return NextResponse.json({ error: { message: 'File PA chưa hợp lệ.', details: parsed.errors } }, { status: 422 });
    const db = createServiceRoleClient();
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
    const { data, error } = await db.rpc('save_overnight_scenario', {
      p_actor: actor.userId, p_name: name, p_effective_from: effectiveFrom, p_source: file.name, p_rows: rows, p_transfers: transfers,
    });
    if (error) return planErrorResponse(error);
    const missingKm = rows.filter(row => row.outbound_km === null || row.return_km === null).length;
    return NextResponse.json({ id: data, message: `Đã lưu phương án “${name}” gồm ${rows.length} đầu bến.${missingKm ? ` Còn ${missingKm} đầu bến thiếu cự ly, cần bổ sung trước khi áp dụng.` : ''}` });
  } catch (error) {
    if (error instanceof UnauthenticatedError) return NextResponse.json({ error: { message: 'Bạn cần đăng nhập.' } }, { status: 401 });
    return planErrorResponse(error);
  }
}
