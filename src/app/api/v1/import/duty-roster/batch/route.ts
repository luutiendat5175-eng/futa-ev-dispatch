import { NextResponse } from 'next/server';
import { defaultConfigForDate } from '@/infrastructure/operating-plans/scenarioData';
import { batchDutyRosterSchema, MAX_ROSTER_FILES, MAX_ROSTER_PAYLOAD_BYTES, prepareDutyRosterFile, type BatchDutyRosterFile } from '@/domain/schedule/batchDutyRoster';
import { parseDutyRosterSheet } from '@/domain/schedule/parseDutyRosterSheet';
import { getCurrentUserContext, UnauthenticatedError } from '@/infrastructure/auth/getCurrentUserContext';
import { createClient, createServiceRoleClient, createUserAccessTokenClient } from '@/infrastructure/supabase/server';
import { canPerform } from '@/shared/permissions/permissionMatrix';
import { importVisibility } from '@/domain/operating-plans/viewContext';
import { operationError } from '@/shared/errors/operationError';

type Plan = { id: string; status: string };
type End = { id: string; route_code: string; route_end_key: string; route_end_name: string; mobilization_minutes: number; buffer_minutes: number };
type Vehicle = { id: string; license_plate: string; vehicle_type_code: string | null };
type VehicleType = { code: string; charge_minutes: number; is_active: boolean };
type Db = ReturnType<typeof createServiceRoleClient>;

const endFields = 'id,route_code,route_end_key,route_end_name,mobilization_minutes,buffer_minutes';
const normalize = (value: string) => value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[đð]/g, 'd').replace(/[^a-z0-9]+/g, '').replace(/[aeiouy]/g, '');
const fail = (message: string, status = 422, details: string[] = []) => NextResponse.json({ error: { message, details } }, { status });

async function readUpload(request: Request) {
  if (request.headers.get('content-type')?.includes('application/json')) {
    if (Number(request.headers.get('content-length')) > MAX_ROSTER_PAYLOAD_BYTES) throw new Error('Dữ liệu import quá lớn. Hãy giảm số file trong lượt này.');
    const text = await request.text();
    if (Buffer.byteLength(text, 'utf8') > MAX_ROSTER_PAYLOAD_BYTES) throw new Error('Dữ liệu import quá lớn. Hãy giảm số file trong lượt này.');
    return JSON.parse(text);
  }
  const form = await request.formData();
  const uploads = form.getAll('files').filter((item): item is File => item instanceof File && item.size > 0);
  if (!uploads.length || uploads.length > MAX_ROSTER_FILES) return null;
  const files: BatchDutyRosterFile[] = [];
  for (const file of uploads) {
    if (file.size > 10_000_000) throw new Error('Mỗi bảng tài tối đa 10 MB.');
    const parsed = parseDutyRosterSheet(new Uint8Array(await file.arrayBuffer()), file.name);
    files.push(prepareDutyRosterFile(file.name, parsed));
  }
  const confirmations = form.get('newVehicles');
  return {
    mode: form.get('mode') === 'commit' ? 'commit' : 'preview',
    serviceDate: String(form.get('serviceDate') ?? '').trim(),
    files,
    newVehicles: typeof confirmations === 'string' ? JSON.parse(confirmations) : [],
  };
}

async function readPlan(db: Db, serviceDate: string): Promise<Plan | null> {
  const { data, error } = await db.from('daily_plans').select('id,status').eq('service_date', serviceDate).maybeSingle();
  if (error) throw error;
  return data;
}

async function readEnds(db: Db, table: 'plan_route_ends' | 'overnight_plan_config_ends', id: string, routeCodes: string[]): Promise<End[]> {
  const idColumn = table === 'plan_route_ends' ? 'daily_plan_id' : 'config_id';
  const { data, error } = await db.from(table).select(endFields).eq(idColumn, id).in('route_code', routeCodes).order('route_end_key');
  if (error) throw error;
  return data ?? [];
}

async function readVehicles(db: Db, plates: string[]) {
  const vehicles = new Map<string, Vehicle>();
  // Keep the database filter URL short and avoid the per-query row limit.
  for (let offset = 0; offset < plates.length; offset += 100) {
    const { data, error } = await db.from('vehicles').select('id,license_plate,vehicle_type_code').in('license_plate', plates.slice(offset, offset + 100));
    if (error) throw error;
    for (const vehicle of data as Vehicle[]) vehicles.set(vehicle.license_plate, vehicle);
  }
  return vehicles;
}

function mapRouteEnds(files: BatchDutyRosterFile[], ends: End[]) {
  const byRoute = new Map<string, Map<string, End[]>>();
  for (const end of ends) {
    const names = byRoute.get(end.route_code) ?? new Map<string, End[]>();
    const key = normalize(end.route_end_name);
    names.set(key, [...(names.get(key) ?? []), end]);
    byRoute.set(end.route_code, names);
  }
  const issues = files.flatMap(({ fileName, routeCode, terminals, trips }) => {
    const names = byRoute.get(routeCode);
    if (!names) return [`${fileName}: PA chưa có tuyến ${routeCode}.`];
    const missing = [...new Set([...terminals, ...trips.map((trip) => trip.diemDau)])].filter((name) => !names.has(normalize(name)));
    return missing.length ? [`${fileName}: đầu bến không khớp PA: ${missing.join(', ')}.`] : [];
  });
  return { byRoute, issues };
}

export async function POST(request: Request) {
  try {
    const actor = await getCurrentUserContext();
    if (!canPerform(actor.role, 'import_bang_tuyen_sheet')) return fail('Chỉ admin hoặc điều độ được import bảng tài hàng loạt.', 403);

    const input = batchDutyRosterSchema.safeParse(await readUpload(request));
    if (!input.success) return fail(`Chọn từ 1 đến ${MAX_ROSTER_FILES} bảng tài và kiểm tra lại ngày vận doanh.`, 400);
    const { mode, files, newVehicles } = input.data;
    const serviceDate = input.data.serviceDate || files[0].date;
    const routeCodes = files.map((file) => file.routeCode);
    if (new Set(routeCodes).size !== files.length) {
      const duplicates = routeCodes.filter((code, index) => routeCodes.indexOf(code) !== index);
      return fail(`Mỗi tuyến chỉ được xuất hiện một lần trong phiên: ${[...new Set(duplicates)].join(', ')}.`);
    }
    if (files.some((file) => file.date !== serviceDate)) {
      return fail(`Ngày trong các file phải trùng ngày vận doanh ${serviceDate}.`, 422, files.map((file) => `${file.fileName}: ${file.date}`));
    }

    const routeByPlate = new Map<string, string>();
    const duplicates = new Set<string>();
    for (const file of files) {
      for (const trip of file.trips) {
        const previous = routeByPlate.get(trip.bienSo);
        if (previous && previous !== file.routeCode) duplicates.add(`${trip.bienSo}: tuyến ${previous}, ${file.routeCode}`);
        else routeByPlate.set(trip.bienSo, file.routeCode);
      }
    }
    if (duplicates.size) return fail('Có xe xuất hiện ở nhiều tuyến trong cùng phiên.', 422, [...duplicates]);

    const db = createServiceRoleClient();
    let plan = await readPlan(db, serviceDate);
    if (plan && plan.status !== 'draft') return fail('Kế hoạch ngày này đã khóa.', 409);
    let ends: End[];
    if (plan) {
      ends = await readEnds(db, 'plan_route_ends', plan.id, routeCodes);
    } else {
      const config = await defaultConfigForDate(db, serviceDate);
      if (!config) return fail(`Chưa có PA đậu đêm đang hiệu lực cho ngày ${serviceDate}. Kiểm tra ngày hiệu lực của PA rồi đối soát lại.`, 409);
      ends = await readEnds(db, 'overnight_plan_config_ends', config.id, routeCodes);
    }
    let { byRoute, issues } = mapRouteEnds(files, ends);
    if (issues.length) return fail('Có bảng tài chưa khớp PA đậu đêm.', 422, issues);

    const plates = [...routeByPlate.keys()];
    const vehicles = await readVehicles(db, plates);
    const missing = plates.filter((plate) => !vehicles.has(plate));
    const confirmed = new Map(newVehicles.map(({ licensePlate, vehicleTypeCode }) => [licensePlate.trim().toUpperCase(), vehicleTypeCode.trim().toUpperCase()]));
    const { data: typeRows, error: typeError } = await db.from('vehicle_types').select('code,charge_minutes,is_active');
    if (typeError) throw typeError;
    const types = new Map((typeRows as VehicleType[]).map((type) => [type.code, type]));
    const summary = files.map((file) => ({ fileName: file.fileName, routeCode: file.routeCode, rowsRead: file.rowsRead }));
    if (missing.some((plate) => !confirmed.get(plate))) {
      return NextResponse.json({
        needsVehicleConfirmation: true, missingVehicles: missing,
        vehicleTypes: [...types.values()].filter((type) => type.is_active).map((type) => type.code).sort(),
        files: summary.map((file) => ({ ...file, status: 'needs_vehicle' })),
        message: 'Chọn loại xe cho các biển số mới rồi đối soát lại.',
      }, { status: 422 });
    }
    const invalidTypes = plates.filter((plate) => {
      const vehicle = vehicles.get(plate);
      const type = types.get((vehicle ? vehicle.vehicle_type_code : confirmed.get(plate)) ?? '');
      return !type || (!vehicle && !type.is_active);
    });
    if (invalidTypes.length) return fail('Một số xe chưa có loại xe hoặc thời gian sạc hợp lệ.', 422, invalidTypes);

    const summaries = summary.map((file, index) => ({ ...file, vehicles: new Set(files[index].trips.map((trip) => trip.bienSo)).size, status: 'valid' }));
    if (mode === 'preview') {
      return NextResponse.json({ preview: true, serviceDate, files: summaries, missingVehicles: missing, message: `Đã đối soát ${files.length} tuyến. Chưa ghi dữ liệu.` });
    }

    if (!plan) {
      const { data, error } = await db.rpc('snapshot_active_overnight_config', { p_service_date: serviceDate, p_actor_id: actor.userId });
      plan = data?.id ? data : await readPlan(db, serviceDate);
      if (!plan) return fail(`Không tạo được kế hoạch ngày ${serviceDate} từ PA đậu đêm. ${error?.message ?? ''}`.trim(), 409);
      if (plan.status !== 'draft') return fail('Kế hoạch ngày này đã khóa.', 409);
      ends = await readEnds(db, 'plan_route_ends', plan.id, routeCodes);
      ({ byRoute, issues } = mapRouteEnds(files, ends));
      if (issues.length) return fail('PA đậu đêm đã thay đổi. Hãy đối soát lại.', 409, issues);
    }

    if (missing.length) {
      const { error } = await db.from('vehicles').upsert(missing.map((plate) => ({ license_plate: plate, vehicle_type_code: confirmed.get(plate) })), { onConflict: 'license_plate', ignoreDuplicates: true });
      if (error) throw error;
      for (const [plate, vehicle] of await readVehicles(db, missing)) vehicles.set(plate, vehicle);
    }

    const routes = files.map((file) => {
      const names = byRoute.get(file.routeCode)!;
      const first = new Map<string, typeof file.trips[number]>();
      for (const trip of file.trips) {
        const previous = first.get(trip.bienSo);
        if (!previous || trip.gioXB < previous.gioXB) first.set(trip.bienSo, trip);
      }
      const trips = [...first.values()].sort((a, b) => a.gioXB.localeCompare(b.gioXB) || a.soTai - b.soTai);
      const sequences = new Map<string, number>();
      const schedules = trips.map((trip) => {
        const candidates = names.get(normalize(trip.diemDau))!;
        const end = candidates[trip.endOrdinal] ?? candidates[0];
        const vehicle = vehicles.get(trip.bienSo);
        const type = vehicle?.vehicle_type_code ? types.get(vehicle.vehicle_type_code) : undefined;
        if (!vehicle || !type) throw new Error(`Loại xe ${trip.bienSo} đã thay đổi. Hãy đối soát lại.`);
        const departure = new Date(`${serviceDate}T${trip.gioXB}:00+07:00`);
        const sequence = (sequences.get(end.id) ?? 0) + 1;
        sequences.set(end.id, sequence);
        return {
          vehicle_id: vehicle.id, plan_route_end_id: end.id, roster_sequence: sequence, source_trip_count: 1,
          earliest_departure_at: departure.toISOString(),
          lct_at: new Date(+departure - (type.charge_minutes + end.mobilization_minutes + end.buffer_minutes) * 60_000).toISOString(),
        };
      });
      return { routeCode: file.routeCode, schedules };
    });

    const authorization = request.headers.get('authorization');
    const writer = authorization?.startsWith('Bearer ') ? createUserAccessTokenClient(authorization.slice(7)) : await createClient();
    const { data: result, error } = await writer.rpc('replace_route_rosters_batch', { p_daily_plan_id: plan.id, p_routes: routes });
    if (error) { const detail = operationError(error, 'Chưa xác nhận được phiên import. Hãy kiểm tra Bảng tài của ngày đã chọn trước khi gửi lại.'); return NextResponse.json({ error: detail }, { status: detail.status }); }
    const visibility = importVisibility(serviceDate);
    return NextResponse.json({ serviceDate, files: summaries, result, addedVehicles: missing, visibility, message: `Đã import ${routes.length} tuyến. ${visibility.message}` });
  } catch (error) {
    if (error instanceof UnauthenticatedError) return fail('Bạn cần đăng nhập lại.', 401);
    if (error instanceof SyntaxError) return fail('Nội dung phiên import chưa hợp lệ. Hãy giữ file, tải lại trang và đối soát lại.', 400);
    if (error instanceof Error) return fail(error.message, 400);
    const databaseError = error as { code?: string; message?: string };
    console.error('Batch roster import failed', { code: databaseError?.code });
    const detail = operationError(error, 'Chưa xử lý được Bảng tài. Hãy giữ file và thử đối soát lại.');
    return NextResponse.json({ error: detail }, { status: detail.status });
  }
}
