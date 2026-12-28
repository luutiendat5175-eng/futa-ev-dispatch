import { operatingPlanQuery } from '@/infrastructure/operating-plans/currentPlan';
import { NextResponse } from 'next/server';
import { createServiceRoleClient } from '@/infrastructure/supabase/server';
import { getCurrentUserContext, UnauthenticatedError } from '@/infrastructure/auth/getCurrentUserContext';
import { loadVehicleSignals, readSignalPages, signalSchemaMissing } from '@/infrastructure/vehicle-signals/data';
import { loadReceivingControls } from '@/infrastructure/vehicle-signals/receivingControls';
import { assignedStationIds } from '@/infrastructure/operating-plans/stationAccess';
import type { TaskRouting } from '@/domain/operating-plans/routing';
import { operatingView, displayServiceDate } from '@/domain/operating-plans/viewContext';

type ScheduleRow = {
  id: string; vehicle_id: string; earliest_departure_at: string; lct_at: string; roster_sequence: number | null; plan_route_end_id: string;
  plan_route_ends: { route_code: string; route_name: string; route_end_name: string; charging_station_id: string; overnight_depot_id: string | null; depots: { name: string } | null; charging_stations: { name: string } | null } | null;
  vehicles: { license_plate: string } | null;
};
type TaskRow = { id: string; daily_vehicle_schedule_id: string | null; status: string; updated_at: string; assigned_profile_id: string | null; to_station_id: string; routing: TaskRouting; from_depot_id: string | null; depots: { name: string } | null; charging_stations: { name: string } | null };

export async function GET(request: Request) {
  let actor;
  try { actor = await getCurrentUserContext(); } catch (caught) {
    if (caught instanceof UnauthenticatedError) return NextResponse.json({ error: { code: 'UNAUTHENTICATED', message: 'Bạn cần đăng nhập.' } }, { status: 401 });
    throw caught;
  }
  try {
  const db = createServiceRoleClient();
  const context = operatingView(request?.url ? new URL(request.url).searchParams.get('serviceDate') : undefined);
  const { data: plan, error: planError } = await operatingPlanQuery(db, 'id,service_date,source_name', context.viewDate).maybeSingle();
  if (signalSchemaMissing(planError)) return NextResponse.json({ error: { message: 'Cần chạy migration 202612170001 để hiển thị trạng thái xe.' } }, { status: 503 });
  if (planError) throw planError;
  if (!plan) return NextResponse.json({ plan: null, context: { ...context, reason: 'NO_PLAN', message: `Chưa có Bảng tài ngày ${displayServiceDate(context.viewDate)}. Hãy chọn ngày đã import hoặc nhờ admin/điều độ kiểm tra ngày trong file.` }, routes: [] });
  const [schedules, tasks, { handoverFeedActive, signalFor }, receivingControls] = await Promise.all([
    readSignalPages<ScheduleRow>((a,b) => db.from('daily_vehicle_schedules').select('id,vehicle_id,earliest_departure_at,lct_at,roster_sequence,plan_route_end_id,plan_route_ends(route_code,route_name,route_end_name,charging_station_id,overnight_depot_id,depots(name),charging_stations(name)),vehicles(license_plate)').eq('daily_plan_id', plan.id).order('id').range(a,b)),
    readSignalPages<TaskRow>((a,b) => db.from('dispatch_tasks').select('id,daily_vehicle_schedule_id,status,updated_at,assigned_profile_id,to_station_id,from_depot_id,depots(name),routing,charging_stations(name)').eq('daily_plan_id', plan.id).eq('task_type','di_chuyen').neq('status','qua_han').order('id').range(a,b)),
    loadVehicleSignals(plan.id, plan.service_date),
    loadReceivingControls(db, plan.id),
  ]);

  let permittedStationIds: Set<string> | null = null;
  if (actor.role === 'lai_xe' || actor.role === 'dieu_phoi') {
    permittedStationIds = new Set(await assignedStationIds(db, actor.userId, plan.id));
  }
  const taskBySchedule = new Map<string, TaskRow>();
  for (const task of tasks) {
    if (!task.daily_vehicle_schedule_id) continue;
    const previous = taskBySchedule.get(task.daily_vehicle_schedule_id);
    if (!previous || Date.parse(task.updated_at) > Date.parse(previous.updated_at)) taskBySchedule.set(task.daily_vehicle_schedule_id, task);
  }
  // Old duplicate-import cleanup preserves evidence by expiring duplicate tasks.
  // Do not let such expired/orphan schedules appear as current vehicles.
  const allSchedules = schedules.filter((row) => {
    const status = taskBySchedule.get(row.id)?.status;
    return Boolean(status) && status !== 'qua_han';
  });
  const visible = allSchedules.filter(row => !permittedStationIds || permittedStationIds.has(taskBySchedule.get(row.id)?.to_station_id ?? ''));
  // Priority is a queue inside each charging station.  Five stations may therefore
  // all have a vehicle with priority 1.
  const priority = new Map<string, number>();
  const byStation = new Map<string, ScheduleRow[]>();
  for (const row of allSchedules) { const stationId = taskBySchedule.get(row.id)?.to_station_id ?? row.plan_route_ends?.charging_station_id; if (stationId) byStation.set(stationId, [...(byStation.get(stationId) ?? []), row]); }
  for (const rows of byStation.values()) rows.sort((a, b) => a.lct_at.localeCompare(b.lct_at)).forEach((row, index) => priority.set(row.id, index + 1));
  const groups = new Map<string, { routeCode: string; routeName: string; ends: Map<string, { name: string; rows: unknown[] }> }>();
  let chargingSyncedAt: string | null = null;

  for (const row of visible) {
    if (!row.plan_route_ends) continue;
    const endInfo = row.plan_route_ends;
    const route = groups.get(endInfo.route_code) ?? { routeCode: endInfo.route_code, routeName: endInfo.route_name, ends: new Map() };
    groups.set(endInfo.route_code, route);
    const end = route.ends.get(row.plan_route_end_id) ?? { name: endInfo.route_end_name, rows: [] };
    route.ends.set(row.plan_route_end_id, end);
    const task = taskBySchedule.get(row.id);
    const status = task?.status;
    const location = status === 'giao_dau_ben' || status === 'hoan_thanh' ? 'Đã trả xe'
      : status === 'nhan_xe_dau_ben' ? 'Đang về sạc'
        : status === 'nhan_tram_sac' ? 'Đang trả xe'
          : status === 'giao_tram_sac' || status === 'doi_sac' ? 'Trạm sạc'
            : 'Chưa nhận';
    const actualDepotId = task ? task.from_depot_id : endInfo.overnight_depot_id;
    const signals = signalFor(row.vehicle_id, actualDepotId);
    const charging = signals?.charging;
    if (charging?.source === 'station_reader' && charging.soc !== null
      && (!chargingSyncedAt || Date.parse(charging.observedAt) > Date.parse(chargingSyncedAt))) chargingSyncedAt = charging.observedAt;
    end.rows.push({ depotId: actualDepotId, depotName: (task ? task.depots?.name : endInfo.depots?.name) ?? "Bãi chưa xác định", scheduleId: row.id, sequence: row.roster_sequence, departureAt: row.earliest_departure_at, licensePlate: row.vehicles?.license_plate ?? '—', priority: priority.get(row.id), chargingStation: task?.charging_stations?.name ?? endInfo.charging_stations?.name ?? '—', location,
      taskId: task?.id, taskStatus: status, assignedUserId: task?.assigned_profile_id ?? null, routing: task?.routing,
      receivingControl: receivingControls?.get(row.vehicle_id) ?? null, signals });
  }
  const routeNumber = (code: string) => Number(code.replace(/\D/g, '')) || Number.MAX_SAFE_INTEGER;
  const reason = permittedStationIds?.size === 0 ? 'NO_ASSIGNMENT' : !visible.length ? 'NO_VEHICLES' : null;
  const message = reason === 'NO_ASSIGNMENT' ? 'Bạn chưa được phân công trạm cho ngày này. Liên hệ admin kiểm tra trạm cơ sở hoặc phân công theo ca.' : reason === 'NO_VEHICLES' ? `Ca ${displayServiceDate(context.viewDate)} chưa có xe được tạo task trong phạm vi của bạn. Admin cần kiểm tra kết quả import và task đã lưu trữ.` : null;
  return NextResponse.json({ plan, context: { ...context, reason, message, visibleVehicles: visible.length }, handoverFeedActive, chargingSyncedAt, receivingControlAvailable: receivingControls !== null, routes: [...groups.values()].sort((a, b) => routeNumber(a.routeCode) - routeNumber(b.routeCode) || a.routeCode.localeCompare(b.routeCode)).map((route) => ({ ...route, ends: [...route.ends.values()].map((end) => {
    const rows = (end.rows as { sequence: number | null; departureAt: string }[]).sort((a, b) => (a.sequence ?? Number.MAX_SAFE_INTEGER) - (b.sequence ?? Number.MAX_SAFE_INTEGER) || a.departureAt.localeCompare(b.departureAt));
    return { ...end, rows: rows.map((row, index) => ({ ...row, sequence: index + 1 })) };
  }) })) });
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('Ngày Bảng tài')) return NextResponse.json({ error: { code: 'INVALID_DATE', message: error.message } }, { status: 400 });
    console.error('Roster data query failed', { code: (error as { code?: string })?.code });
    return NextResponse.json({ error: { message: 'Không tải được Bảng tài. Hãy thử lại.' } }, { status: 500 });
  }
}
