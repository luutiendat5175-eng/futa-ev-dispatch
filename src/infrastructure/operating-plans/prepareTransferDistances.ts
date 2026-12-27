import 'server-only';
import type { RoadPair } from '@/domain/operating-plans/chargeDispatch';
import type { createServiceRoleClient } from '@/infrastructure/supabase/server';
import { fetchAllPages } from '@/infrastructure/supabase/fetchAllPages';

type End = { id: string; route_code: string; route_end_key: string; charging_station_id: string };
type Schedule = { id: string; plan_route_end_id: string };
type Parked = { id: string; daily_vehicle_schedule_id: string | null; to_station_id: string };
type Station = { id: string; name: string; x: number; y: number };
type ZeroEnd = End & { route_end_name: string; overnight_depot_id: string; outbound_km: number | null; return_km: number | null };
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

// This is a diagnostic proposal only. Explicitly imported zeroes stay intact
// until an operator imports and confirms a revised PA through the normal flow.
export async function findZeroDistancePairs(db: ReturnType<typeof createServiceRoleClient>, configId: string) {
  const [ends, depots, stations] = await Promise.all([
    fetchAllPages<ZeroEnd>((a, b) => db.from('overnight_plan_config_ends').select('id,route_code,route_end_key,route_end_name,overnight_depot_id,charging_station_id,outbound_km,return_km').eq('config_id', configId).order('id').range(a, b)),
    fetchAllPages<Station>((a, b) => db.from('depots').select('id,name,x,y').order('id').range(a, b)),
    fetchAllPages<Station>((a, b) => db.from('charging_stations').select('id,name,x,y').order('id').range(a, b)),
  ]);
  const dm = new Map(depots.map(row => [row.id, row])), sm = new Map(stations.map(row => [row.id, row]));
  const pairKey = (p: Pick<RoadPair, 'fromKind' | 'fromId' | 'toKind' | 'toId'>) => [p.fromKind, p.fromId, p.toKind, p.toId].join(':');
  const pairs = new Map<string, RoadPair>();
  const candidates = ends.flatMap(row => {
    const depot = dm.get(row.overnight_depot_id), station = sm.get(row.charging_station_id);
    if (!depot || !station || (row.outbound_km !== 0 && row.return_km !== 0)
      || (Math.abs(depot.x - station.x) <= .001 && Math.abs(depot.y - station.y) <= .001)) return [];
    const forward: RoadPair = { fromKind: 'depot', fromId: depot.id, toKind: 'station', toId: station.id,
      fromName: depot.name, toName: station.name, fromLat: depot.x, fromLng: depot.y, toLat: station.x, toLng: station.y };
    const reverse: RoadPair = { fromKind: 'station', fromId: station.id, toKind: 'depot', toId: depot.id,
      fromName: station.name, toName: depot.name, fromLat: station.x, fromLng: station.y, toLat: depot.x, toLng: depot.y };
    if (row.outbound_km === 0) pairs.set(pairKey(forward), forward);
    if (row.return_km === 0) pairs.set(pairKey(reverse), reverse);
    return [{ row, depot, station, forward, reverse }];
  });
  const pending: RoadPair[] = [];
  const available = new Map<string, { pair: string; km: number; minutes: number }>();
  for (const [key, pair] of pairs) {
    const { data, error } = await db.rpc('cached_road_distance', { p_from_kind: pair.fromKind, p_from: pair.fromId, p_to_kind: pair.toKind, p_to: pair.toId });
    if (error) throw error;
    if (data?.length) available.set(key, { pair: `${pair.fromName} → ${pair.toName}`, km: Number(data[0].distance_km), minutes: data[0].travel_minutes });
    else pending.push(pair);
  }
  const repairs = candidates.map(({ row, depot, station, forward, reverse }) => ({
    routeCode: row.route_code, routeEndKey: row.route_end_key, routeEnd: row.route_end_name,
    depot: depot.name, station: station.name, oldOutboundKm: row.outbound_km, oldReturnKm: row.return_km,
    outboundKm: row.outbound_km === 0 ? available.get(pairKey(forward))?.km ?? null : row.outbound_km,
    returnKm: row.return_km === 0 ? available.get(pairKey(reverse))?.km ?? null : row.return_km,
  }));
  return { pending, available: [...available.values()], repairs };
}
