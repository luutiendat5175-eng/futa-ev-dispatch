import 'server-only';
import { createServiceRoleClient } from '@/infrastructure/supabase/server';
import { inChargingShift, type VehicleSignals } from '@/domain/vehicle-signals/observations';

type QueryResult<T> = { data: T[] | null; error: { message: string; code?: string } | null };
export async function readSignalPages<T>(load: (from: number, to: number) => PromiseLike<QueryResult<T>>) {
  const rows: T[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await load(from, from + 999);
    if (error) throw error;
    rows.push(...(data ?? []));
    if ((data?.length ?? 0) < 1000) return rows;
  }
}

export function signalSchemaMissing(error: unknown) {
  return ['42P01', '42703', 'PGRST204', 'PGRST205'].includes((error as { code?: string } | null)?.code ?? '');
}

export async function loadVehicleSignals(planId: string, serviceDate: string) {
  const db = createServiceRoleClient();
  type Report = { vehicle_id: string; reported_at: string };
  type Check = Report & { depot_id: string; checked_at: string; decision: VehicleSignals['depotDecision'] };
  type Charging = { vehicle_id: string; station_id: string; state: 'charging' | 'finished'; soc: number | null; observed_at: string; source: string; started_at: string };
  const [reports, checks, charge, feed] = await Promise.all([
    readSignalPages<Report>((a,b) => db.from('vehicle_shift_reports').select('vehicle_id,reported_at').eq('daily_plan_id', planId).order('vehicle_id').range(a,b)),
    readSignalPages<Check>((a,b) => db.from('vehicle_depot_checks').select('vehicle_id,depot_id,reported_at,checked_at,decision').eq('daily_plan_id', planId).order('checked_at', {ascending:false}).order('id', {ascending:false}).range(a,b)),
    readSignalPages<Charging>((a,b) => db.from('vehicle_charging_observations').select('vehicle_id,station_id,state,soc,observed_at,source,started_at').eq('daily_plan_id', planId).order('vehicle_id').range(a,b)),
    db.from('vehicle_shift_sheet_progress').select('service_date').eq('service_date', serviceDate).limit(1).maybeSingle(),
  ]);
  if (feed.error && !signalSchemaMissing(feed.error)) throw feed.error;
  const reportByVehicle = new Map(reports.map(row => [row.vehicle_id, row]));
  const checkByVehicle = new Map<string, Check>();
  for (const check of checks) if (!checkByVehicle.has(check.vehicle_id)) checkByVehicle.set(check.vehicle_id, check);
  const chargeByVehicle = new Map(charge.map(row => [row.vehicle_id, row]));
  const handoverFeedActive = Boolean(feed.data) || reports.length > 0;
  const signalFor = (vehicleId: string | null, depotId: string | null, stationId: string | null, arrivedStationAt?: string | null): VehicleSignals | null => {
    if (!vehicleId) return null;
    const report = reportByVehicle.get(vehicleId), check = checkByVehicle.get(vehicleId), charging = chargeByVehicle.get(vehicleId);
    const relevantCheck = check?.depot_id === depotId ? check : null;
    // A reading from before this outbound trip reached the station must not follow the next trip.
    const currentCharge = charging && charging.station_id === stationId && arrivedStationAt
      && inChargingShift(charging.started_at, serviceDate) && inChargingShift(charging.observed_at, serviceDate)
      && Date.parse(charging.observed_at) >= Date.parse(arrivedStationAt)
      && Date.parse(charging.started_at) >= Date.parse(arrivedStationAt) - 15 * 60000;
    return {
      reportAt: report?.reported_at ?? null, depotDecision: relevantCheck?.decision ?? null, checkedAt: relevantCheck?.checked_at ?? null,
      readyAtDepot: Boolean(depotId && report && relevantCheck?.decision !== 'wrong_depot' && relevantCheck?.decision !== 'revoked'),
      charging: currentCharge ? { state: charging.state, soc: charging.soc, observedAt: charging.observed_at, source: charging.source } : null,
    };
  };
  return { handoverFeedActive, signalFor };
}
