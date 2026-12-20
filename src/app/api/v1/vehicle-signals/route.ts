import { timingSafeEqual } from 'node:crypto';
import { NextResponse } from 'next/server';
import * as XLSX from 'xlsx';
import { z } from 'zod';
import { chargingShiftEnd, inChargingShift, inOperatingNight, plateKey, readSignalRows, sourceChargingState, sourceSoc, sourceTime, stationKey } from '@/domain/vehicle-signals/observations';
import { createServiceRoleClient } from '@/infrastructure/supabase/server';
import { getCurrentUserContext, UnauthenticatedError } from '@/infrastructure/auth/getCurrentUserContext';
import { readSignalPages, signalSchemaMissing } from '@/infrastructure/vehicle-signals/data';
import { saveOtherStationObservations, type ChargingObservation } from '@/infrastructure/vehicle-signals/saveStationReaderObservations';
import { readWorkbookForImport } from '@/shared/spreadsheets/readWorkbook';
import { auditChargingRoster, type ChargingAuditTask } from '@/infrastructure/vehicle-signals/auditChargingRoster';

const message = (text: string, status: number) => NextResponse.json({ error: { message: text } }, { status });
const planDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const checkSchema = z.object({
  action: z.literal('check'), taskId: z.string().uuid(), reportedAt: z.string().datetime({ offset: true }), decision: z.enum(['confirmed','wrong_depot','revoked']),
});
const readerSchema = z.object({
  serviceDate: planDate,
  observedAt: z.string().datetime({ offset: true }),
  preview: z.boolean().default(false),
  closeShift: z.boolean().default(false),
  rows: z.array(z.object({
    plate: z.string().max(40), station: z.string().max(160), sessionId: z.string().max(120),
    status: z.string().max(40), soc: z.union([z.string().max(20), z.number(), z.null()]),
    startedAt: z.string().max(50), finishedAt: z.string().max(50).optional(),
  })).max(12_000),
}).refine(({ closeShift, rows }) => closeShift || rows.length <= 2000);
type Incoming = { plate: unknown; startedAt: unknown; station?: unknown; sessionId?: unknown; status?: unknown; soc?: unknown; finishedAt?: unknown };
type TaskMatch = { vehicle_id: string; to_station_id: string; vehicles: { license_plate: string }; charging_stations: { name: string; code: string } };
type Station = { id: string; name: string; code: string };
type SavedFinalReading = Pick<ChargingObservation, 'vehicle_id' | 'station_id' | 'session_id' | 'soc' | 'finished_at'>;

function authorizedReader(request: Request) {
  const secret = process.env.STATION_READER_TOKEN;
  const supplied = request.headers.get('x-station-reader-token');
  if (!secret || secret.length < 32 || !supplied) return false;
  const a = Buffer.from(secret), b = Buffer.from(supplied);
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function POST(request: Request) {
  try {
    const db = createServiceRoleClient();
    const machine = request.headers.has('x-station-reader-token');
    if (machine && !authorizedReader(request)) return message('Máy đồng bộ chưa được cấp quyền.', 401);
    const actor = machine ? null : await getCurrentUserContext();
    const formRequest = request.headers.get('content-type')?.includes('multipart/form-data');
    if (!machine && !formRequest) {
      const input = checkSchema.safeParse(await request.json());
      if (!input.success) return message('Thông tin xác nhận không hợp lệ.', 400);
      const { taskId, decision, reportedAt } = input.data;
      const result = await db.rpc('check_vehicle_handover', { p_actor: actor!.userId, p_task: taskId, p_decision: decision, p_reported_at: reportedAt });
      if (result.error?.message.includes('HANDOVER_FORBIDDEN')) return message('Bạn không có quyền xác nhận xe này.', 403);
      if (result.error?.message.includes('HANDOVER_')) return message('Xe hoặc báo hết ca đã thay đổi. Hãy làm mới Bảng tài.', 409);
      if (result.error) throw result.error;
      return NextResponse.json({ ok: true });
    }
    if (!machine && actor?.role !== 'admin' && actor?.role !== 'dieu_phoi') return message('Chỉ admin và điều phối được nhập file đồng bộ.', 403);
    let incoming: Incoming[], kind: string, observedAt: string | null, serviceDate: string, preview = false, closeShift = false;
    if (machine) {
      const result = readerSchema.safeParse(await request.json());
      if (!result.success) return message('Dữ liệu máy đồng bộ không đúng định dạng.', 400);
      ({ rows: incoming, observedAt, serviceDate, preview, closeShift } = result.data);
      kind = 'charging';
    } else {
      const form = await request.formData(), file = form.get('file');
      kind = String(form.get('kind')); serviceDate = String(form.get('serviceDate'));
      observedAt = sourceTime(form.get('observedAt')); preview = form.get('confirm') !== 'true';
      if (!['handover','charging'].includes(kind) || !planDate.safeParse(serviceDate).success || !(file instanceof File) || file.size > 4_000_000 || !/\.(xlsx|xls|csv)$/i.test(file.name)) {
        return message('Chọn đúng ngày vận doanh và file Excel hoặc CSV dưới 4 MB.', 400);
      }
      try {
        const workbook = readWorkbookForImport(Buffer.from(await file.arrayBuffer()), file.name);
        const sheet = workbook.Sheets[workbook.SheetNames[0]];
        if (!sheet) throw new Error('File không có bảng dữ liệu.');
        const range = XLSX.utils.decode_range(sheet['!ref'] ?? 'A1');
        if (range.e.r - range.s.r > 60000 || range.e.c - range.s.c > 80) throw new Error('File quá lớn. Hãy xuất phạm vi dữ liệu của một ca.');
        const matrix = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: '', raw: false, dateNF: 'dd/mm/yyyy hh:mm:ss' });
        incoming = readSignalRows(matrix, kind);
      } catch (error) { return message(error instanceof Error ? error.message : 'Không đọc được file.', 400); }
    }
    const closingTime = chargingShiftEnd(serviceDate);
    const observedTime = observedAt ? Date.parse(observedAt) : NaN;
    if (closeShift && !(observedTime >= closingTime && observedTime < closingTime + 12 * 3_600_000 && observedTime <= Date.now() + 60000)) {
      return message('Lượt chốt cần báo cáo tải từ 08:00 đến trước 20:00 của ngày sau ngày Bảng tài (giờ Việt Nam).', 400);
    }
    if (kind === 'charging' && !closeShift && (!observedAt || observedTime > Date.now() + 60000 || !inChargingShift(observedAt, serviceDate))) {
      return message('Giờ lấy dữ liệu phải từ 20:00 ngày Bảng tài đến trước 08:00 sáng hôm sau (giờ Việt Nam) và không được ở tương lai.', 400);
    }
    const plan = await db.from('daily_plans').select('id').eq('service_date', serviceDate).maybeSingle();
    if (plan.error) throw plan.error;
    if (!plan.data) return message('Ngày vận doanh này chưa có Bảng tài.', 404);
    let selection = db.from('dispatch_tasks').select('id,vehicle_id,status,to_station_id,vehicles!inner(license_plate),charging_stations!inner(name,code)')
      .eq('daily_plan_id', plan.data.id).eq('task_type','di_chuyen').neq('status','qua_han').order('id');
    if (actor?.role === 'dieu_phoi') {
      const assignments = await db.from('employee_station_base_assignments').select('charging_station_id').eq('profile_id',actor.userId).eq('is_active',true);
      if (assignments.error) throw assignments.error;
      if (!assignments.data?.length) return message('Bạn chưa được phân công trạm để nhập dữ liệu xe.',403);
      selection = selection.in('to_station_id', assignments.data.map((row: {charging_station_id:string}) => row.charging_station_id));
    }
    const [tasks, stations] = await Promise.all([
      readSignalPages<TaskMatch & ChargingAuditTask>((from, to) => selection.range(from,to)),
      machine ? readSignalPages<Station>((from, to) => db.from('charging_stations').select('id,name,code').order('id').range(from, to)) : Promise.resolve([]),
    ]);
    const stationIdsByName = new Map<string, Set<string>>();
    for (const { id, name, code } of stations) {
      for (const key of [stationKey(name), stationKey(code)].filter(Boolean)) {
        const ids = stationIdsByName.get(key) ?? new Set<string>();
        ids.add(id);
        stationIdsByName.set(key, ids);
      }
    }
    const byPlate = new Map<string, Map<string, TaskMatch[]>>();
    for (const task of tasks) {
      const key = plateKey(task.vehicles.license_plate);
      const vehicles = byPlate.get(key) ?? new Map<string, TaskMatch[]>();
      const entries = vehicles.get(task.vehicle_id) ?? [];
      entries.push(task); vehicles.set(task.vehicle_id, entries); byPlate.set(key, vehicles);
    }
    const pending = new Map<string, { vehicle_id: string; reported_at: string }>();
    const charging = new Map<string, ChargingObservation & { otherStation: boolean }>();
    const issues: string[] = [];
    const reportPlates = new Set<string>();
    const finishedByPlate = new Map<string, { startedAt: string; finishedAt: string }[]>();
    const counts = { outside: 0, unmatched: 0, invalid: 0, ignored: 0 };
    function issue(type: keyof typeof counts, plate: string, details: string) {
      counts[type]++;
      if (issues.length < 12 && type !== 'outside' && type !== 'ignored') issues.push(`${plate || 'Dòng thiếu biển số'} · ${details}`);
    }
    const inWindow = kind === 'charging' ? inChargingShift : inOperatingNight;
    for (const row of incoming) {
      const plate = plateKey(row.plate), started = sourceTime(row.startedAt);
      if (!started || !/^[A-Z0-9]{5,15}$/.test(plate)) { issue('invalid', /^[A-Z0-9]{5,15}$/.test(plate) ? plate : '', 'Kiểm tra biển số hoặc định dạng thời gian.'); continue; }
      if (!inWindow(started, serviceDate)) { counts.outside++; continue; }
      if (Date.parse(started) > Date.now() + 60000) { issue('invalid', plate, 'Thời gian ghi nhận nằm trong tương lai.'); continue; }
      if (closeShift) reportPlates.add(plate);
      const vehicles = byPlate.get(plate);
      if (!vehicles || vehicles.size !== 1) { issue('unmatched', plate, 'Biển số không khớp duy nhất trong Bảng tài.'); continue; }
      const vehicleTasks = vehicles.values().next().value!;
      const id = vehicleTasks[0].vehicle_id;
      if (kind === 'handover') {
        const previous = pending.get(id);
        if (!previous || started > previous.reported_at) pending.set(id, { vehicle_id: id, reported_at: started });
        continue;
      }
      const state = sourceChargingState(row.status);
      if (!state) { counts.ignored++; continue; }
      const soc = sourceSoc(row.soc), end = sourceTime(row.finishedAt), session = String(row.sessionId ?? '').trim();
      // A report downloaded after 08:00 can contain later readings. Only a final
      // SOC with a source timestamp inside the shift is safe to backfill.
      if (closeShift && (state !== 'finished' || !end || Date.parse(end) >= closingTime || soc == null)) { counts.ignored++; continue; }
      if (!session || session.length > 120 || soc === undefined || (state === 'finished' && (!end || end < started)) || (end ?? started) > observedAt!) {
        issue('invalid', plate, 'Kiểm tra mã phiên, SOC hoặc giờ lấy dữ liệu.'); continue;
      }
      if (closeShift && end) {
        const sessions = finishedByPlate.get(plate) ?? [];
        sessions.push({ startedAt: started, finishedAt: end });
        finishedByPlate.set(plate, sessions);
      }
      const station = stationKey(row.station);
      const plannedStations = new Set(vehicleTasks.filter(task => station && [task.charging_stations.name, task.charging_stations.code].map(stationKey).includes(station)).map(task => task.to_station_id));
      const otherStation = machine && plannedStations.size === 0;
      const matches = otherStation ? stationIdsByName.get(station) : plannedStations;
      if (matches?.size !== 1) { issue('unmatched', plate, 'Không xác định được trạm sạc thực tế.'); continue; }
      const previous = charging.get(id);
      if (!previous || started > previous.started_at || (started === previous.started_at && state === 'finished')) {
        charging.set(id, { vehicle_id: id, station_id: [...matches][0], session_id: session, state, soc, otherStation,
          started_at: started, finished_at: state === 'finished' ? end : null, observed_at: closeShift ? end! : observedAt! });
      }
    }
    const rows = kind === 'handover' ? [...pending.values()] : [...charging.values()];
    const audit = closeShift ? await auditChargingRoster(db, tasks, closingTime, reportPlates, finishedByPlate) : undefined;
    if (preview || rows.length === 0) return NextResponse.json({ preview, matched: rows.length, saved: 0, issues, counts, audit });
    const settled = machine && [...charging.values()].some((row) => row.state === 'finished')
      ? await readSignalPages<SavedFinalReading>((from, to) => db.from('vehicle_charging_observations')
        .select('vehicle_id,station_id,session_id,soc,finished_at').eq('daily_plan_id', plan.data.id).eq('state','finished').order('vehicle_id').range(from,to))
      : [];
    const finalByVehicle = new Map(settled.map((row) => [row.vehicle_id, row]));
    const parameters = { p_plan: plan.data.id, p_actor: actor?.userId ?? null };
    let unchanged = 0;
    const actualStationReadings: ChargingObservation[] = [], plannedStationReadings: ChargingObservation[] = [];
    for (const { otherStation, ...reading } of charging.values()) {
      const previous = finalByVehicle.get(reading.vehicle_id);
      if (reading.state === 'finished' && previous?.session_id === reading.session_id && previous.station_id === reading.station_id
        && previous.soc === reading.soc && previous.finished_at && reading.finished_at
        && Date.parse(previous.finished_at) === Date.parse(reading.finished_at)) { unchanged++; continue; }
      (otherStation ? actualStationReadings : plannedStationReadings).push(reading);
    }
    if (unchanged === rows.length) return NextResponse.json({ matched: rows.length, saved: 0, unchanged, issues, counts, audit });
    const result = kind === 'handover'
      ? await db.rpc('import_vehicle_signals', { ...parameters, p_kind: kind, p_rows: rows })
      : await db.rpc('import_vehicle_charging_shift', { ...parameters, p_rows: plannedStationReadings });
    if (kind === 'charging' && result.error?.code === 'PGRST202') {
      return message('Cần chạy migration 202612200001 để lưu dữ liệu ca sạc 20:00–08:00.', 503);
    }
    if (result.error) throw result.error;
    const saved = (result.data ?? 0) + await saveOtherStationObservations(db, plan.data.id, actualStationReadings);
    return NextResponse.json({ matched: rows.length, saved, unchanged, issues, counts, audit });
  } catch (error) {
    if (error instanceof UnauthenticatedError) return message('Vui lòng đăng nhập lại.', 401);
    if (signalSchemaMissing(error) || (error as {code?: string})?.code === 'PGRST202') return message('Cần chạy migration 202612170001 trước khi đồng bộ.', 503);
    console.error('Vehicle signal operation failed', { code: (error as { code?: string })?.code });
    return message('Chưa xử lý được dữ liệu. Hãy thử lại.', 500);
  }
}
