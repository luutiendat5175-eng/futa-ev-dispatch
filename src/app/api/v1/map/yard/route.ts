import { NextResponse } from 'next/server';
import { createServiceRoleClient } from '@/infrastructure/supabase/server';
import { getCurrentUserContext, UnauthenticatedError } from '@/infrastructure/auth/getCurrentUserContext';
import { assignedStationIds } from '@/infrastructure/operating-plans/stationAccess';

export async function GET() {
  try {
    const actor = await getCurrentUserContext();
    const db = createServiceRoleClient();
    const restricted = ['lai_xe', 'dieu_phoi'].includes(actor.role);
    const [planResult, assignmentsResult] = await Promise.all([
      db.from('daily_plans').select('id').order('service_date', { ascending: false }).limit(1).maybeSingle(),
      restricted ? db.from('employee_station_base_assignments').select('charging_station_id').eq('profile_id', actor.userId).eq('is_active', true) : Promise.resolve({ data: [] as { charging_station_id: string }[], error: null }),
    ]);
    if (planResult.error) throw planResult.error;
    if (assignmentsResult.error) throw assignmentsResult.error;
    const permitted = restricted ? new Set(planResult.data ? await assignedStationIds(db, actor.userId, planResult.data.id)
      : (assignmentsResult.data ?? []).map((row: { charging_station_id: string }) => row.charging_station_id)) : null;
    let stationQuery = db.from('charging_stations').select('id,name,x,y,is_active');
    if (permitted) stationQuery = permitted.size ? stationQuery.in('id', [...permitted]) : stationQuery.in('id', ['00000000-0000-0000-0000-000000000000']);
    const { data: stations, error: stationError } = await stationQuery;
    if (stationError) throw stationError;
    const stationIds = (stations ?? []).map((station: { id: string }) => station.id);
    const plan = planResult.data;
    const [{ data: ends, error: endError }, { data: events, error: eventError }] = await Promise.all([
      plan && stationIds.length ? db.from('plan_route_ends').select('overnight_depot_id,charging_station_id').eq('daily_plan_id', plan.id).in('charging_station_id', stationIds) : Promise.resolve({ data: [], error: null }),
      plan && stationIds.length ? db.from('task_events').select('id,occurred_at,to_status,actor_profile_id,metadata,profiles!task_events_actor_profile_id_fkey(full_name),dispatch_tasks!inner(daily_plan_id,to_station_id,from_depot_id,status,assigned_profile_id,routing,vehicles(license_plate))').eq('dispatch_tasks.daily_plan_id', plan.id).in('dispatch_tasks.to_station_id', stationIds).order('occurred_at', { ascending: false }).limit(1000) : Promise.resolve({ data: [], error: null }),
    ]);
    if (endError) throw endError;
    if (eventError) throw eventError;

    const depotIds = [...new Set([
      ...(ends ?? []).map((end: { overnight_depot_id: string | null }) => end.overnight_depot_id),
      ...(events ?? []).map((event: any) => event.dispatch_tasks?.from_depot_id as string | null),
    ].filter(Boolean))] as string[];
    const { data: depots, error: depotError } = depotIds.length ? await db.from('depots').select('id,name,x,y,address').in('id', depotIds) : { data: [], error: null };
    if (depotError) throw depotError;

    const latestByEmployee = new Map<string, any>();
    for (const event of (events ?? []) as any[]) if (event.actor_profile_id && !latestByEmployee.has(event.actor_profile_id)) latestByEmployee.set(event.actor_profile_id, event);
    const latestEventIds = [...latestByEmployee.values()].map((event) => event.id);
    const { data: alerts, error: alertError } = latestEventIds.length ? await db.from('operational_alerts').select('task_event_id,due_at').is('resolved_at', null).in('task_event_id', latestEventIds) : { data: [], error: null };
    if (alertError) throw alertError;
    const lateEventIds = new Map((alerts ?? []).map((alert: { task_event_id: string; due_at: string }) => [alert.task_event_id, alert.due_at]));
    const staffLocations = [...latestByEmployee.values()].flatMap((event) => {
      const task = event.dispatch_tasks;
      const snapshot = event.metadata?.route_snapshot;
      const live = ['nhan_xe_dau_ben', 'nhan_tram_sac'].includes(task?.status) && task.assigned_profile_id === event.actor_profile_id;
      const routing = live ? task?.routing : snapshot?.routing;
      const common = { originStationId: event.to_status === 'nhan_xe_dau_ben' ? routing?.origin_station_id : undefined, vehiclePlate: task?.vehicles?.license_plate ?? '—', employeeName: event.profiles?.full_name ?? '—', occurredAt: event.occurred_at, stationId: live ? task?.to_station_id : snapshot?.station_id ?? task?.to_station_id, depotId: snapshot?.depot_id ?? task?.from_depot_id };
      const withAlert = { ...common, isLate: lateEventIds.has(event.id), dueAt: lateEventIds.get(event.id) };
      if (event.to_status === 'nhan_xe_dau_ben') return [{ ...withAlert, kind: 'outbound' }];
      if (['giao_tram_sac', 'doi_sac'].includes(event.to_status)) return [{ ...withAlert, kind: 'station' }];
      if (event.to_status === 'nhan_tram_sac') return [{ ...withAlert, kind: 'inbound' }];
      if (['giao_dau_ben', 'hoan_thanh'].includes(event.to_status)) return [{ ...withAlert, kind: 'depot' }];
      return [];
    });
    // Retired places disappear from the catalogue, while an existing shift
    // may still need its referenced point to finish physical handovers.
    const referencedStations = new Set([
      ...(ends ?? []).map((end: { charging_station_id: string }) => end.charging_station_id),
      ...(events ?? []).map((event: any) => event.dispatch_tasks?.to_station_id),
    ]);
    return NextResponse.json({ depots: depots ?? [], stations: (stations ?? []).filter((row: { id: string; is_active: boolean }) => row.is_active || referencedStations.has(row.id)), staffLocations });
  } catch (error) {
    if (error instanceof UnauthenticatedError) return NextResponse.json({ error: { message: 'Bạn cần đăng nhập.' } }, { status: 401 });
    return NextResponse.json({ error: { message: error instanceof Error ? error.message : 'Không tải được bản đồ.' } }, { status: 500 });
  }
}
