import 'server-only';
import { createHash, sign } from 'node:crypto';
import { inOperatingNight, plateKey, reportTimeHeadings, sourceTime, textKey, vehiclePlateHeadings } from '@/domain/vehicle-signals/observations';
import { createServiceRoleClient } from '@/infrastructure/supabase/server';
import { readSignalPages } from './data';

export class ShiftSheetError extends Error {}

function configuration() {
  const spreadsheet = process.env.SHIFT_SHEET_ID?.trim();
  const tab = process.env.SHIFT_SHEET_TAB?.trim();
  const dateColumn = process.env.SHIFT_SHEET_TIME_COLUMN?.trim().toUpperCase();
  const plateColumn = process.env.SHIFT_SHEET_PLATE_COLUMN?.trim().toUpperCase();
  if (!spreadsheet || !/^[\w-]+$/.test(spreadsheet) || !tab || !dateColumn || !plateColumn
      || !/^[A-Z]{1,3}$/.test(dateColumn) || !/^[A-Z]{1,3}$/.test(plateColumn) || dateColumn === plateColumn) {
    throw new ShiftSheetError('Thiếu cấu hình ID, tab hoặc cột giờ và biển số của Google Sheet.');
  }
  const source = createHash('sha256').update(JSON.stringify([spreadsheet, tab, dateColumn, plateColumn])).digest('hex');
  return { spreadsheet, tab: `'${tab.replace(/'/g, "''")}'`, dateColumn, plateColumn, source };
}

async function readToken() {
  const clientId = process.env.SHIFT_SHEET_CLIENT_ID?.trim(), secret = process.env.SHIFT_SHEET_CLIENT_SECRET?.trim();
  const refresh = process.env.SHIFT_SHEET_REFRESH_TOKEN?.trim();
  const account = process.env.SHIFT_SHEET_SERVICE_ACCOUNT_EMAIL?.trim(), key = process.env.SHIFT_SHEET_SERVICE_ACCOUNT_KEY?.replace(/\\n/g, '\n').trim();
  const body = new URLSearchParams();
  if (clientId && secret && refresh) {
    body.set('grant_type', 'refresh_token'); body.set('client_id', clientId);
    body.set('client_secret', secret); body.set('refresh_token', refresh);
  } else if (account && key) {
    const now = Math.floor(Date.now() / 1000);
    const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
    const claims = `${encode({ alg: 'RS256', typ: 'JWT' })}.${encode({ iss: account, scope: 'https://www.googleapis.com/auth/spreadsheets.readonly', aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3300 })}`;
    body.set('grant_type', 'urn:ietf:params:oauth:grant-type:jwt-bearer');
    body.set('assertion', `${claims}.${sign('RSA-SHA256', Buffer.from(claims), key).toString('base64url')}`);
  } else throw new ShiftSheetError('Chưa cấp quyền đọc Google Sheet cho tác vụ đồng bộ.');
  const response = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', body, signal: AbortSignal.timeout(12000), cache: 'no-store' });
  const result = await response.json();
  if (!response.ok || typeof result.access_token !== 'string') throw new ShiftSheetError('Google từ chối cấp quyền đọc. Kiểm tra kết nối OAuth của Sheet.');
  return result.access_token as string;
}

function sheetTime(value: unknown) {
  if (typeof value !== 'number') return sourceTime(value);
  const ms = Date.UTC(1899, 11, 30) + Math.round(value * 86400000) - 7 * 3600000;
  return Number.isFinite(ms) && Math.abs(ms) < 8.64e15 ? new Date(ms).toISOString() : null;
}

export async function syncShiftSheet() {
  const config = configuration();
  const db = createServiceRoleClient();
  const now = Date.now();
  const serviceDate = new Date(now + 19 * 3600000).toISOString().slice(0, 10);
  const [plan, progress] = await Promise.all([
    db.from('daily_plans').select('id').eq('service_date', serviceDate).maybeSingle(),
    db.from('vehicle_shift_sheet_progress').select('next_row').eq('source_key', config.source).maybeSingle(),
  ]);
  if (plan.error) throw plan.error;
  if (progress.error) throw progress.error;
  if (!plan.data) return { serviceDate, skipped: 'no_plan', saved: 0 };
  const token = await readToken();

  // Read the two configured columns in one request. Revisit earlier rows to cover the handover window.
  const first = Math.max(2, (progress.data?.next_row ?? 2) - 3500);
  const url = new URL(`https://sheets.googleapis.com/v4/spreadsheets/${config.spreadsheet}/values:batchGet`);
  url.searchParams.append('ranges', `${config.tab}!${config.dateColumn}${first}:${config.dateColumn}`);
  url.searchParams.append('ranges', `${config.tab}!${config.plateColumn}${first}:${config.plateColumn}`);
  url.searchParams.append('ranges', `${config.tab}!${config.dateColumn}1`);
  url.searchParams.append('ranges', `${config.tab}!${config.plateColumn}1`);
  url.searchParams.set('valueRenderOption', 'UNFORMATTED_VALUE');
  url.searchParams.set('dateTimeRenderOption', 'SERIAL_NUMBER');
  const response = await fetch(url, { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store', signal: AbortSignal.timeout(20000) });
  if (!response.ok) throw new ShiftSheetError('Google Sheets chưa trả dữ liệu. Kiểm tra quyền xem, mã bảng và tên tab.');
  const body = await response.json();
  if (!Array.isArray(body.valueRanges) || body.valueRanges.length !== 4) throw new ShiftSheetError('Không đọc được đủ hai cột dữ liệu.');
  const timeHeading = textKey(body.valueRanges[2].values?.[0]?.[0]);
  const plateHeading = textKey(body.valueRanges[3].values?.[0]?.[0]);
  if (!reportTimeHeadings.includes(timeHeading) || !vehiclePlateHeadings.includes(plateHeading)) {
    throw new ShiftSheetError('Tiêu đề cột Google Sheet chưa khớp với cột thời gian và biển số đã cấu hình.');
  }
  const times = body.valueRanges[0].values ?? [], plates = body.valueRanges[1].values ?? [];
  const reports = new Map<string, string>();
  let invalid = 0;
  for (let i = 0; i < Math.max(times.length, plates.length); i++) {
    if (!times[i]?.[0] && !plates[i]?.[0]) continue;
    const timestamp = sheetTime(times[i]?.[0]);
    const plate = plateKey(plates[i]?.[0]);
    if (!timestamp || !/^[A-Z0-9]{5,15}$/.test(plate) || Date.parse(timestamp) > now + 60000) { invalid++; continue; }
    if (inOperatingNight(timestamp, serviceDate) && (reports.get(plate) ?? '') < timestamp) reports.set(plate, timestamp);
  }
  const tasks = reports.size ? await readSignalPages<{vehicle_id: string; vehicles: {license_plate: string}}>((from, to) => db.from('dispatch_tasks')
    .select('vehicle_id,vehicles!inner(license_plate)').eq('daily_plan_id',plan.data.id).eq('task_type','di_chuyen').neq('status','qua_han').order('id').range(from,to)) : [];
  const byPlate = new Map<string, Set<string>>();
  for (const row of tasks) {
    const key = plateKey(row.vehicles.license_plate), ids = byPlate.get(key) ?? new Set<string>();
    ids.add(row.vehicle_id); byPlate.set(key, ids);
  }
  const matched = [...reports].flatMap(([plate, reported_at]) => {
    const ids = byPlate.get(plate);
    return ids?.size === 1 ? [{ vehicle_id: [...ids][0], reported_at }] : [];
  });
  let saved = 0;
  if (matched.length) {
    const inserted = await db.rpc('import_sheet_shift_reports', { p_plan: plan.data.id, p_rows: matched });
    if (inserted.error) throw inserted.error;
    saved = inserted.data;
  }
  const updated = await db.rpc('save_shift_sheet_progress', {
    p_source: config.source, p_plan: plan.data.id, p_date: serviceDate,
    p_next_row: first + Math.max(times.length, plates.length), p_require_report: matched.length > 0 && process.env.SHIFT_SHEET_REQUIRE_REPORT === 'true',
  });
  if (updated.error) throw updated.error;
  return { serviceDate, matched: matched.length, saved, invalid, unmatched: reports.size - matched.length };
}
