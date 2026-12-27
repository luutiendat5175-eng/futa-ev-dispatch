import 'server-only';
import type { RoadPair } from '@/domain/operating-plans/chargeDispatch';
import type { createServiceRoleClient } from '@/infrastructure/supabase/server';
import { fetchAllPages } from '@/infrastructure/supabase/fetchAllPages';

type End = { id: string; route_code: string; route_end_key: string; charging_station_id: string };
type Schedule = { id: string; plan_route_end_id: string };
type Parked = { id: string; daily_vehicle_schedule_id: string | null; to_station_id: string };
type Station = { id: string; name: string; x: number; y: number };
export type AvailableTransfer = { pair: string; km: number; minutes: number; source: string };

// Preparing a fallback PA must also work before any vehicle reaches the old
// station. This only finds directional norms; it never writes a plan or task.
export async function findTransferDistancePairs(db: ReturnType<typeof createServiceRoleClient>, configId: string, serviceDate: string) {
  const { data: plan, error } = await db.from('daily_plans').select('id,status').eq('service_date', serviceDate).maybeSingle();
  if (error) throw error;
  if (plan?.status === 'superseded') throw new Error('PLAN_SHIFT_CLOSED');
  const [target, stations] = await Promise.all([
    fetchAllPages<End>((a, b) => db.from('overnight_plan_config_ends').select('id,route_code,route_end_key,charging_station_id').eq('config_id', configId).order('id').range(a, b)),
    fetchAllPages<Station>((a, b) => db.from('charging_stations').select('id,name,x,y').order('id').range(a, b)),
  ]);
  let source: End[];
  let schedules: Schedule[] = [], parked: Parked[] = [];
  if (plan) {
    [source, schedules, parked] = await Promise.all([
      fetchAllPages<End>((a, b) => db.from('plan_route_ends').select('id,route_code,route_end_key,charging_station_id').eq('daily_plan_id', plan.id).order('id').range(a, b)),
      fetchAllPages<Schedule>((a, b) => db.from('daily_vehicle_schedules').select('id,plan_route_end_id').eq('daily_plan_id', plan.id).order('id').range(a, b)),
      fetchAllPages<Parked>((a, b) => db.from('dispatch_tasks').select('id,daily_vehicle_schedule_id,to_station_id').eq('daily_plan_id', plan.id).eq('task_type', 'di_chuyen').in('status', ['giao_tram_sac', 'doi_sac']).order('id').range(a, b)),
    ]);
  } else {
    const baseline = await db.rpc('default_overnight_config', { p_service_date: serviceDate });
    if (baseline.error) throw baseline.error;
    source = baseline.data ? await fetchAllPages<End>((a, b) => db.from('overnight_plan_config_ends').select('id,route_code,route_end_key,charging_station_id').eq('config_id', baseline.data).order('id').range(a, b)) : [];
  }
  const key = (row: End) => JSON.stringify([row.route_code, row.route_end_key]);
  const targetByEnd = new Map(target.map(row => [key(row), row.charging_station_id]));
  const endById = new Map(source.map(row => [row.id, row]));
  const endBySchedule = new Map(schedules.map(row => [row.id, endById.get(row.plan_route_end_id)]));
  const points = new Map(stations.map(row => [row.id, row]));
  const pairs = new Map<string, { from: string; to: string }>();
  const add = (from: string, to: string | undefined) => { if (to && from !== to) pairs.set(from + ':' + to, { from, to }); };
  for (const row of source) add(row.charging_station_id, targetByEnd.get(key(row)));
  for (const row of parked) {
    const end = row.daily_vehicle_schedule_id ? endBySchedule.get(row.daily_vehicle_schedule_id) : null;
    if (end) add(row.to_station_id, targetByEnd.get(key(end)));
  }
  const pending: RoadPair[] = [], available: AvailableTransfer[] = [];
  for (const { from, to } of [...pairs.values()].sort((a, b) => (a.from + a.to).localeCompare(b.from + b.to))) {
    const start = points.get(from), finish = points.get(to);
    if (!start || !finish) throw new Error('ROUTE_COORDINATES_REQUIRED');
    const resolved = await db.rpc('resolved_station_transfer', { p_config: configId, p_from: from, p_to: to });
    if (resolved.error) throw resolved.error;
    if (resolved.data?.length) {
      const norm = resolved.data[0];
      available.push({ pair: `${start.name} → ${finish.name}`, km: Number(norm.distance_km), minutes: norm.travel_minutes, source: norm.source });
    } else pending.push({ fromKind: 'station', fromId: from, toKind: 'station', toId: to,
      fromName: start.name, toName: finish.name, fromLat: start.x, fromLng: start.y, toLat: finish.x, toLng: finish.y });
  }
  return { pending, available };
}
