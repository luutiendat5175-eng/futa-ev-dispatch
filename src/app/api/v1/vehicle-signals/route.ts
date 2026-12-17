import { timingSafeEqual } from 'node:crypto';
import { NextResponse } from 'next/server';
import * as XLSX from 'xlsx';
import { z } from 'zod';
import { inOperatingNight, plateKey, sourceSoc, sourceTime, stationKey, textKey } from '@/domain/vehicle-signals/observations';
import { createServiceRoleClient } from '@/infrastructure/supabase/server';
import { getCurrentUserContext, UnauthenticatedError } from '@/infrastructure/auth/getCurrentUserContext';
import { readSignalPages, signalSchemaMissing } from '@/infrastructure/vehicle-signals/data';
import { readWorkbookForImport } from '@/shared/spreadsheets/readWorkbook';

const message = (text: string, status: number) => NextResponse.json({ error: { message: text } }, { status });
const planDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const checkSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('check'), taskId: z.string().uuid(), reportedAt: z.string().datetime({ offset: true }), decision: z.enum(['confirmed','wrong_depot','revoked']) }),
  z.object({ action: z.literal('gate'), planId: z.string().uuid(), enabled: z.boolean() }),
]);
const readerSchema = z.object({
  serviceDate: planDate,
  observedAt: z.string().datetime({ offset: true }),
  rows: z.array(z.object({
    plate: z.string().max(40), station: z.string().max(160), sessionId: z.string().max(120),
    status: z.string().max(40), soc: z.union([z.string().max(20), z.number(), z.null()]),
    startedAt: z.string().max(50), finishedAt: z.string().max(50).optional(),
  })).max(2000),
});
type Incoming = { plate: unknown; startedAt: unknown; station?: unknown; sessionId?: unknown; status?: unknown; soc?: unknown; finishedAt?: unknown };
type TaskMatch = { vehicle_id: string; to_station_id: string; vehicles: { license_plate: string }; charging_stations: { name: string; code: string } };

function excelRows(matrix: unknown[][], kind: string): Incoming[] {
  const headers = matrix.findIndex((row, i) => i < 30 && row.map(textKey).some(cell => ['bien so xe','bien so','bsx','bks'].includes(cell)));
  if (headers < 0) throw new Error('Không tìm thấy cột biển số xe trong file.');
  const headings = matrix[headers].map(textKey);
  const find = (...labels: string[]) => headings.findIndex(cell => labels.includes(cell));
  const plate = find('bien so xe','bien so','bsx','bks');
  const start = kind === 'handover' ? find('thoi gian thao tac','dau thoi gian','timestamp','thoi gian gui','thoi gian') : find('thoi gian bat dau','bat dau');
  const station = find('tram sac','ten tram sac'), session = find('ma phien sac','ma phien'), status = find('trang thai','trang thai phien sac');
  const soc = find('soc ket thuc','soc hien tai','pin hien tai','phan tram pin');
  const end = find('thoi gian ket thuc','ket thuc');
  if (start < 0 || (kind === 'charging' && [station, session, status, soc, end].some(index => index < 0))) {
    throw new Error(kind === 'handover' ? 'Cần cột thời gian gửi Form hoặc thời gian thao tác.' : 'File cần mã phiên, trạm, trạng thái, SOC và giờ bắt đầu/kết thúc.');
  }
  return matrix.slice(headers + 1).filter(row => row.some(cell => String(cell ?? '').trim())).map(row => ({
    plate: row[plate], startedAt: row[start], station: row[station], sessionId: row[session], status: row[status], soc: row[soc], finishedAt: row[end],
  }));
}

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
      if (input.data.action === 'check') {
        const { taskId, decision, reportedAt } = input.data;
        const result = await db.rpc('check_vehicle_handover', { p_actor: actor!.userId, p_task: taskId, p_decision: decision, p_reported_at: reportedAt });
        if (result.error?.message.includes('HANDOVER_FORBIDDEN')) return message('Bạn không có quyền xác nhận xe này.', 403);
        if (result.error?.message.includes('HANDOVER_')) return message('Xe hoặc báo hết ca đã thay đổi. Hãy làm mới Bảng tài.', 409);
        if (result.error) throw result.error;
      } else {
        if (actor?.role !== 'admin') return message('Chỉ admin được đổi quy tắc nhận xe.', 403);
        const { planId, enabled } = input.data;
        const result = await db.from('daily_plans').update({ require_depot_handover: enabled }).eq('id', planId).select('id').maybeSingle();
        if (result.error) throw result.error;
        if (!result.data) return message('Kế hoạch đã thay đổi. Hãy tải lại trang.', 409);
      }
      return NextResponse.json({ ok: true });
    }
    if (!machine && actor?.role !== 'admin' && actor?.role !== 'dieu_phoi') return message('Chỉ admin và điều phối được nhập file đồng bộ.', 403);
    let incoming: Incoming[], kind: string, observedAt: string | null, serviceDate: string, preview = false;
    if (machine) {
      const result = readerSchema.safeParse(await request.json());
      if (!result.success) return message('Dữ liệu máy đồng bộ không đúng định dạng.', 400);
      ({ rows: incoming, observedAt, serviceDate } = result.data);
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
        incoming = excelRows(matrix, kind);
      } catch (error) { return message(error instanceof Error ? error.message : 'Không đọc được file.', 400); }
    }
    if (kind === 'charging' && (!observedAt || Date.parse(observedAt) > Date.now() + 60000 || !inOperatingNight(observedAt, serviceDate))) {
      return message('Chọn giờ lấy dữ liệu thuộc đêm vận hành của bảng tài, không chọn giờ tương lai.', 400);
    }
    const plan = await db.from('daily_plans').select('id').eq('service_date', serviceDate).maybeSingle();
    if (plan.error) throw plan.error;
    if (!plan.data) return message('Ngày vận doanh này chưa có Bảng tài.', 404);
    let selection = db.from('dispatch_tasks').select('vehicle_id,to_station_id,vehicles!inner(license_plate),charging_stations!inner(name,code)')
      .eq('daily_plan_id', plan.data.id).eq('task_type','di_chuyen').neq('status','qua_han').order('id');
    if (actor?.role === 'dieu_phoi') {
      const assignments = await db.from('employee_station_base_assignments').select('charging_station_id').eq('profile_id',actor.userId).eq('is_active',true);
      if (assignments.error) throw assignments.error;
      if (!assignments.data?.length) return message('Bạn chưa được phân công trạm để nhập dữ liệu xe.',403);
      selection = selection.in('to_station_id', assignments.data.map((row: {charging_station_id:string}) => row.charging_station_id));
    }
    const tasks = await readSignalPages<TaskMatch>((from, to) => selection.range(from,to));
    const byPlate = new Map<string, Map<string, TaskMatch[]>>();
    for (const task of tasks) {
      const key = plateKey(task.vehicles.license_plate);
      const vehicles = byPlate.get(key) ?? new Map<string, TaskMatch[]>();
      const entries = vehicles.get(task.vehicle_id) ?? [];
      entries.push(task); vehicles.set(task.vehicle_id, entries); byPlate.set(key, vehicles);
    }
    const pending = new Map<string, { vehicle_id: string; reported_at: string }>();
    const charging = new Map<string, { vehicle_id: string; station_id: string; session_id: string; state: string; soc: number | null; started_at: string; finished_at: string | null; observed_at: string }>();
    const issues: string[] = [];
    const counts = { outside: 0, unmatched: 0, invalid: 0, ignored: 0 };
    function issue(type: keyof typeof counts, plate: string, details: string) {
      counts[type]++;
      if (issues.length < 12 && type !== 'outside' && type !== 'ignored') issues.push(`${plate || 'Dòng thiếu biển số'} · ${details}`);
    }
    for (const row of incoming) {
      const plate = plateKey(row.plate), started = sourceTime(row.startedAt);
      if (!started || !/^[A-Z0-9]{5,15}$/.test(plate)) { issue('invalid', /^[A-Z0-9]{5,15}$/.test(plate) ? plate : '', 'Kiểm tra biển số hoặc định dạng thời gian.'); continue; }
      if (!inOperatingNight(started, serviceDate)) { counts.outside++; continue; }
      if (Date.parse(started) > Date.now() + 60000) { issue('invalid', plate, 'Thời gian ghi nhận nằm trong tương lai.'); continue; }
      const vehicles = byPlate.get(plate);
      if (!vehicles || vehicles.size !== 1) { issue('unmatched', plate, 'Biển số không khớp duy nhất trong Bảng tài.'); continue; }
      const vehicleTasks = vehicles.values().next().value!;
      const id = vehicleTasks[0].vehicle_id;
      if (kind === 'handover') {
        const previous = pending.get(id);
        if (!previous || started > previous.reported_at) pending.set(id, { vehicle_id: id, reported_at: started });
        continue;
      }
      const status = textKey(row.status);
      const state = ['dang sac','charging'].includes(status) ? 'charging' : ['da ket thuc','finished','completed'].includes(status) ? 'finished' : null;
      if (!state) { counts.ignored++; continue; }
      const station = stationKey(row.station);
      const matches = new Set(vehicleTasks.filter(task => station && [task.charging_stations.name, task.charging_stations.code].map(stationKey).includes(station)).map(task => task.to_station_id));
      if (matches.size !== 1) { issue('unmatched', plate, 'Trạm sạc thực tế không khớp duy nhất với kế hoạch.'); continue; }
      const soc = sourceSoc(row.soc), end = sourceTime(row.finishedAt), session = String(row.sessionId ?? '').trim();
      if (!session || session.length > 120 || soc === undefined || (state === 'finished' && (!end || end < started)) || (end ?? started) > observedAt!) {
        issue('invalid', plate, 'Kiểm tra mã phiên, SOC hoặc giờ lấy dữ liệu.'); continue;
      }
      const previous = charging.get(id);
      if (!previous || started > previous.started_at || (started === previous.started_at && state === 'finished')) {
        charging.set(id, { vehicle_id: id, station_id: [...matches][0], session_id: session, state, soc,
          started_at: started, finished_at: state === 'finished' ? end : null, observed_at: observedAt! });
      }
    }
    const rows = kind === 'handover' ? [...pending.values()] : [...charging.values()];
    if (preview || rows.length === 0) return NextResponse.json({ preview, matched: rows.length, saved: 0, issues, counts });
    const result = await db.rpc('import_vehicle_signals', { p_plan: plan.data.id, p_kind: kind, p_rows: rows, p_actor: actor?.userId ?? null });
    if (result.error) throw result.error;
    return NextResponse.json({ matched: rows.length, saved: result.data, issues, counts });
  } catch (error) {
    if (error instanceof UnauthenticatedError) return message('Vui lòng đăng nhập lại.', 401);
    if (signalSchemaMissing(error) || (error as {code?: string})?.code === 'PGRST202') return message('Cần chạy migration 202612170001 trước khi đồng bộ.', 503);
    console.error('Vehicle signal operation failed', { code: (error as { code?: string })?.code });
    return message('Chưa xử lý được dữ liệu. Hãy thử lại.', 500);
  }
}
