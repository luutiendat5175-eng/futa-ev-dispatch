import { operatingPlanQuery } from '@/infrastructure/operating-plans/currentPlan';
import { NextResponse } from 'next/server';
import { createServiceRoleClient } from '@/infrastructure/supabase/server';
import { getCurrentUserContext, UnauthenticatedError } from '@/infrastructure/auth/getCurrentUserContext';
import { loadReceivingControls } from '@/infrastructure/vehicle-signals/receivingControls';
import { assignedStationIds } from '@/infrastructure/operating-plans/stationAccess';

const TASK_SELECT = 'id,daily_plan_id,updated_at,task_type,status,routing,eta_at,priority_lct_at,vehicle_id,assigned_profile_id,from_depot_id,to_station_id,vehicles(license_plate,vehicle_type_code),depots(name,x,y),charging_stations(name,x,y),daily_plans(service_date),daily_vehicle_schedules(roster_sequence,earliest_departure_at,plan_route_ends(route_code,route_end_name))';
const normalizePlace = (value: string | null | undefined) => String(value ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/gi, 'd').replace(/[^a-z0-9]/gi, '').toLowerCase();
function dispatchMode(task: any) {
  if (task.routing?.origin_station_id || task.routing?.transfer_station_id) return 'di_doi';
  const depot = task.depots; const station = task.charging_stations;
  if (!depot || !station) return 'di_doi';
  const sameName = normalizePlace(depot.name) === normalizePlace(station.name);
  const distanceSquared = (Number(depot.x) - Number(station.x)) ** 2 + (Number(depot.y) - Number(station.y)) ** 2;
  return sameName || (Number.isFinite(distanceSquared) && distanceSquared <= 0.000004) ? 'dau_tram' : 'di_doi';
}

export async function GET(request: Request) {
  const rawIds = new URL(request.url).searchParams.get('ids');
  const ids = rawIds?.split(',').filter(Boolean) ?? [];
  if (ids.length > 100 || ids.some(id => !/^[a-f0-9-]{36}$/i.test(id))) return NextResponse.json({ error: { message: 'Danh sách mã task không hợp lệ.' } }, { status: 400 });
  let actor;
  try {
    actor = await getCurrentUserContext();
  } catch (caught) {
    if (caught instanceof UnauthenticatedError) return NextResponse.json({ error: { code: 'UNAUTHENTICATED', message: 'Bạn cần đăng nhập.' } }, { status: 401 });
    throw caught;
  }
  const db = createServiceRoleClient();
  const restricted = ['lai_xe', 'dieu_phoi'].includes(actor.role);
  const planResult = await operatingPlanQuery(db, 'id,service_date,source_name').maybeSingle();
  if (planResult.error) return NextResponse.json({ error: { code: 'PLAN_QUERY_FAILED', message: planResult.error.message } }, { status: 500 });
  if (!planResult.data) {
    const carried = actor.role === 'lai_xe' ? await db.from('dispatch_tasks').select(TASK_SELECT)
      .eq('assigned_profile_id', actor.userId).eq('task_type', 'di_chuyen').in('status', ['nhan_xe_dau_ben', 'nhan_tram_sac']).order('id') : { data: [], error: null };
    if (carried.error) return NextResponse.json({ error: { message: 'Chưa kiểm tra được chuyến đang đi.' } }, { status: 503 });
    return NextResponse.json({ tasks: (carried.data ?? []).map((task: any) => ({ ...task, previous_shift_date: task.daily_plans?.service_date, movement_mode: 'di_doi' })), plan: null, scope: { mode: restricted ? 'station' : 'all', stationIds: [] }, notice: 'Chưa có Bảng tài cho ca hiện tại.' });
  }

  let stationIds: string[] = [];
  try { if (restricted) stationIds = await assignedStationIds(db, actor.userId, planResult.data.id); }
  catch { return NextResponse.json({ error: { message: 'Không tải được phân công trạm.' } }, { status: 503 }); }
  let query = db.from('dispatch_tasks').select(TASK_SELECT).eq('daily_plan_id', planResult.data.id).neq('status', 'qua_han').order('priority_lct_at', { ascending: true, nullsFirst: false }).order('id');
  if (ids.length) query = query.in('id', ids);
  if (restricted) {
    query = stationIds.length
      ? query.or(`to_station_id.in.(${stationIds.join(',')}),assigned_profile_id.eq.${actor.userId}`)
      : query.eq('assigned_profile_id', actor.userId);
  }
  const tasks: any[] = [];
  for (let offset = 0; ; offset += 1000) {
    const { data, error } = await query.range(offset, offset + 999);
    if (error) return NextResponse.json({ error: { code: 'QUERY_FAILED', message: error.message } }, { status: 500 });
    tasks.push(...(data ?? []));
    if (!data || data.length < 1000 || ids.length) break;
  }

  // A newer roster must not hide the driver's unfinished physical journey.
  // The receiving guard spans shifts, so show that same journey until handover.
  if (actor.role === 'lai_xe') {
    let activeQuery = db.from('dispatch_tasks').select(TASK_SELECT)
      .eq('assigned_profile_id', actor.userId).eq('task_type', 'di_chuyen')
      .neq('daily_plan_id', planResult.data.id)
      .in('status', ['nhan_xe_dau_ben', 'nhan_tram_sac']).order('id');
    if (ids.length) activeQuery = activeQuery.in('id', ids);
    const active = await activeQuery;
    if (active.error) return NextResponse.json({ error: { code: 'ACTIVE_TRIP_QUERY_FAILED', message: 'Chưa kiểm tra được chuyến đang đi. Hãy thử lại.' } }, { status: 503 });
    tasks.push(...(active.data ?? []));
  }

  let receivingControls;
  try {
    const vehicleIds = [...new Set<string>(tasks.filter(task => task.vehicle_id).map(task => task.vehicle_id))];
    receivingControls = tasks.length && vehicleIds.length
      ? await loadReceivingControls(db, planResult.data.id, ids.length ? vehicleIds : undefined) : null;
  } catch {
    return NextResponse.json({ error: { message: 'Chưa tải được thông tin khóa nhận xe. Hãy thử lại.' } }, { status: 503 });
  }
  return NextResponse.json({
    tasks: tasks.map(task => ({ ...task,
      previous_shift_date: task.daily_plan_id !== planResult.data.id ? task.daily_plans?.service_date ?? null : null,
      movement_mode: task.task_type === 'di_chuyen' ? dispatchMode(task) : 'di_doi',
      receiving_control: task.task_type === 'di_chuyen' && task.daily_plan_id === planResult.data.id ? receivingControls?.get(task.vehicle_id) ?? null : null })),
    plan: planResult.data,
    partial: ids.length > 0,
    scope: { mode: restricted ? 'station' : 'all', stationIds },
    notice: restricted && !stationIds.length ? 'Bạn chưa được phân công trạm nào. Liên hệ admin để được cấp trạm làm việc.' : null,
  });
}
