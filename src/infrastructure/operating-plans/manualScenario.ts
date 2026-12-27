import 'server-only';
import { createServiceRoleClient } from '@/infrastructure/supabase/server';
import { fetchAllPages } from '@/infrastructure/supabase/fetchAllPages';
import { mergePaRows, paTextKey, type StoredPaRow } from '@/domain/route/paConfigMerge';

export async function saveManualScenario(actorId: string, body: Record<string, unknown>) {
  const text = (key: string) => String(body[key] ?? '').trim();
  const number = (key: string) => {
    const value = text(key) === '' ? NaN : Number(body[key]);
    if (!Number.isFinite(value) || value < 0) throw new Error(`Giá trị ${key} không hợp lệ.`);
    return value;
  };
  const db = createServiceRoleClient();
  const [config, depots, stations] = await Promise.all([
    db.from('overnight_plan_configs').select('id,name,scenario_id,effective_from').eq('id', text('configId')).single(),
    db.from('depots').select('id,name').eq('is_active', true),
    db.from('charging_stations').select('id,name').eq('is_active', true),
  ]);
  if (config.error || !config.data) throw new Error('Chọn phương án cần thêm hoặc sửa dòng.');
  if (depots.error) throw depots.error;
  if (stations.error) throw stations.error;
  const depot = depots.data?.find((row: { name: string }) => paTextKey(row.name) === paTextKey(text('depotName')));
  const station = stations.data?.find((row: { name: string }) => paTextKey(row.name) === paTextKey(text('stationName')));
  if (!depot || !station || !text('routeCode') || !text('routeEndName')) throw new Error('Nhập đủ tuyến, đầu bến, bãi và trạm.');
  const [rows, transfers] = await Promise.all([
    fetchAllPages<StoredPaRow>((from, to) => db.from('overnight_plan_config_ends')
      .select('route_code,route_name,route_end_name,route_end_key,overnight_depot_id,charging_station_id,planned_vehicle_count,mobilization_minutes,buffer_minutes,note,outbound_km,return_km')
      .eq('config_id', config.data.id).order('id').range(from, to)),
    fetchAllPages((from, to) => db.from('overnight_plan_transfers').select('from_station_id,to_station_id,distance_km,travel_minutes')
      .eq('config_id', config.data.id).order('from_station_id').order('to_station_id').range(from, to)),
  ]);
  const slot = text('routeEndSlot').toUpperCase();
  const sameEnd = rows.filter(row => row.route_code === text('routeCode') && paTextKey(row.route_end_name) === paTextKey(text('routeEndName')));
  if (!slot && sameEnd.some(row => /__(A|B)$/i.test(row.route_end_key))) throw new Error('Chọn đầu bến A hoặc B cho tuyến vòng cùng tên.');
  if (['A', 'B'].includes(slot)) {
    // A formerly single endpoint becomes A when a second same-name endpoint is
    // added. Its identity stays separate from B in the new immutable revision.
    for (const row of sameEnd) if (!/__(A|B)$/i.test(row.route_end_key)) row.route_end_key = `${row.route_end_name}__A`;
  }
  const routeEndKey = ['A', 'B'].includes(slot) ? `${text('routeEndName')}__${slot}` : text('routeEndName');
  const incoming: StoredPaRow = {
    route_code: text('routeCode'), route_name: text('routeName') || `Tuyến ${text('routeCode')}`,
    route_end_name: text('routeEndName'), route_end_key: routeEndKey, overnight_depot_id: depot.id, charging_station_id: station.id,
    planned_vehicle_count: number('plannedVehicleCount'), mobilization_minutes: number('mobilizationMinutes'),
    buffer_minutes: number('bufferMinutes'), note: text('note') || null,
    outbound_km: text('outboundKm') === '' ? null : number('outboundKm'), return_km: text('returnKm') === '' ? null : number('returnKm'),
  };
  const merged = mergePaRows(rows, [incoming]);
  const { data: family, error: familyError } = await db.from('operating_scenarios').select('id,number,label').eq('id', config.data.scenario_id).single();
  if (familyError) throw familyError;
  const { data, error } = await db.rpc('save_numbered_scenario', {
    p_actor: actorId, p_scenario: family.id, p_label: family.label, p_effective_from: text('effectiveFrom') || config.data.effective_from,
    p_source: 'Thêm thủ công', p_rows: merged.merged, p_transfers: transfers, p_expected_config: config.data.id, p_expected_number: family.number,
  });
  if (error) throw error;
  return { ...data, message: `Đã cập nhật PA${family.number} · v${data.revision}. Chọn PA để đối chiếu và áp dụng cho ca.` };
}
