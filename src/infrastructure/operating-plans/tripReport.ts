import 'server-only';
import type { CurrentUserContext } from '@/infrastructure/auth/getCurrentUserContext';
import { createServiceRoleClient } from '@/infrastructure/supabase/server';
import { fetchAllPages } from '@/infrastructure/supabase/fetchAllPages';
import { assignedStationIds } from './stationAccess';
import { currentOperatingDate } from '@/domain/operating-plans/routing';

export type Trip = {
  id: string; driver_id: string; state: 'active' | 'completed'; kind: 'outbound' | 'return' | 'transfer';
  from_name: string; to_name: string; depot_name: string; station_id: string;
  plan_name: string | null; plan_version: number | null; started_at: string | null; completed_at: string | null;
  deadline_at: string | null; distance_km: number | null; adjustment_km: number; adjustment_note: string | null;
  legacy: boolean; reroutes: unknown[]; distance_source?: string | null;
  profiles: { full_name: string; employee_code: string } | null;
  vehicles: { license_plate: string } | null;
};

type Person = {
  profileId: string; name: string; employeeCode: string; station: string; total: number; completed: number; onTime: number; late: number;
  outboundCompleted: number; returnCompleted: number; transferCompleted: number; totalKm: number; missingDistance: number;
  depotTrips: Record<string, number>;
};

export async function loadTripReport(actor: CurrentUserContext, params: URLSearchParams) {
  const db = createServiceRoleClient();
  const serviceDate = actor.role === 'lai_xe' ? currentOperatingDate() : params.get('serviceDate');
  let planQuery = db.from('daily_plans').select('id,service_date,source_name').order('service_date', { ascending: false }).limit(1);
  if (serviceDate) planQuery = planQuery.eq('service_date', serviceDate);
  const { data: plan, error: planError } = await planQuery.maybeSingle();
  if (planError) throw planError;
  const empty = { total: 0, completed: 0, onTime: 0, outboundCompleted: 0, returnCompleted: 0, transferCompleted: 0, totalKm: 0, missingDistance: 0 };
  if (!plan) return { plan: null, stations: [], people: [] as Person[], trips: [] as Trip[], summary: empty, canChooseDate: actor.role !== 'lai_xe', isPersonal: actor.role === 'lai_xe', canAdjust: actor.role === 'admin', selectedStationId: null };
  const { data: stationRows, error } = await db.from('charging_stations').select('id,code,name').order('code');
  if (error) throw error;
  const allowed = actor.role === 'dieu_phoi' ? await assignedStationIds(db, actor.userId, plan.id) : null;
  const stations = (stationRows ?? []).filter((station: { id: string }) => !allowed || allowed.includes(station.id));
  const requestedStation = params.get('stationId');
  if (requestedStation && allowed && !allowed.includes(requestedStation)) throw new Error('Trạm không thuộc phạm vi được phân công.');
  const selectedStationId = actor.role === 'lai_xe' ? null : requestedStation;
  const trips = allowed && !allowed.length ? [] : await fetchAllPages<Trip>((from, to) => {
    let query = db.from('dispatch_trips').select('id,driver_id,state,kind,from_name,to_name,depot_name,station_id,plan_name,plan_version,started_at,completed_at,deadline_at,distance_km,adjustment_km,adjustment_note,legacy,reroutes,distance_source,profiles!dispatch_trips_driver_id_fkey(full_name,employee_code),vehicles(license_plate)')
      .eq('daily_plan_id', plan.id).neq('state', 'cancelled').order('started_at', { nullsFirst: false }).order('id').range(from, to);
    if (actor.role === 'lai_xe') query = query.eq('driver_id', actor.userId);
    if (allowed) query = query.in('station_id', allowed);
    if (selectedStationId) query = query.eq('station_id', selectedStationId);
    return query;
  });
  const byPerson = new Map<string, Person>();
  for (const trip of trips) {
    const person = byPerson.get(trip.driver_id) ?? {
      profileId: trip.driver_id, name: trip.profiles?.full_name ?? '—', employeeCode: trip.profiles?.employee_code ?? '—',
      station: '', total: 0, completed: 0, onTime: 0, late: 0, outboundCompleted: 0, returnCompleted: 0, transferCompleted: 0,
      totalKm: 0, missingDistance: 0, depotTrips: {},
    };
    person.total++;
    if (trip.state === 'completed') {
      person.completed++;
      if (trip.kind === 'outbound') person.outboundCompleted++;
      if (trip.kind === 'return') person.returnCompleted++;
      if (trip.kind === 'transfer') person.transferCompleted++;
      if (trip.kind !== 'return' && trip.deadline_at && trip.completed_at) {
        if (Date.parse(trip.completed_at) <= Date.parse(trip.deadline_at)) person.onTime++; else person.late++;
      }
      if (trip.distance_km === null) person.missingDistance++;
      else person.totalKm += Number(trip.distance_km) + Number(trip.adjustment_km);
      person.depotTrips[trip.depot_name] = (person.depotTrips[trip.depot_name] ?? 0) + 1;
    }
    byPerson.set(trip.driver_id, person);
  }
  const people = [...byPerson.values()].sort((a, b) => b.completed - a.completed || a.name.localeCompare(b.name));
  const summary = people.reduce((total, person) => ({
    total: total.total + person.total, completed: total.completed + person.completed, onTime: total.onTime + person.onTime,
    outboundCompleted: total.outboundCompleted + person.outboundCompleted, returnCompleted: total.returnCompleted + person.returnCompleted,
    transferCompleted: total.transferCompleted + person.transferCompleted, totalKm: total.totalKm + person.totalKm, missingDistance: total.missingDistance + person.missingDistance,
  }), { ...empty });
  return { plan, stations, people, trips, summary, canChooseDate: actor.role !== 'lai_xe', selectedStationId, isPersonal: actor.role === 'lai_xe', canAdjust: actor.role === 'admin' };
}
