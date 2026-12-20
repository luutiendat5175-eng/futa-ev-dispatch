import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import * as XLSX from 'xlsx';
import { chargingShiftEnd, getChargingServiceDate, getClosingChargingServiceDate, inChargingShift, plateKey, readSignalRows, sourceChargingState, sourceSoc, sourceTime, textKey } from '../src/domain/vehicle-signals/observations.ts';

const sourceUrl = 'https://admin.futaev.vn/charge-transaction';
const destination = 'https://futa-ev-dispatch.vercel.app/api/v1/vehicle-signals';
const args = process.argv.slice(2);
const fileArg = args.find(arg => !arg.startsWith('--'));
const preview = args.includes('--preview');
const closeShift = args.includes('--close-shift');
const profile = resolve(process.env.FUTA_CHARGING_BROWSER_PROFILE || join(process.env.LOCALAPPDATA || process.cwd(), 'FUTA-EV-Dispatch', 'charging-browser'));
const runLog = process.env.FUTA_CHARGING_LOG;
const loginMarker = join(profile, '.futa-charging-ready');

function logResult(message) {
  console.log(message);
  if (!runLog) return;
  mkdirSync(dirname(runLog), { recursive: true });
  appendFileSync(runLog, `${new Date().toISOString()} ${message}\n`, 'utf8');
}

function dateInput(isoDate) {
  return isoDate.split('-').reverse().join('/');
}

function selectedRows(bytes, observedAt, serviceDate) {
  const book = XLSX.read(bytes, { type: 'buffer' });
  const sheet = book.Sheets[book.SheetNames[0]];
  const range = XLSX.utils.decode_range(sheet?.['!ref'] ?? 'A1');
  if (!sheet || range.e.r > 60000 || range.e.c > 80) throw new Error('File Excel thiếu bảng phiên sạc hoặc có kích thước bất thường.');
  const matrix = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '', raw: false, dateNF: 'dd/mm/yyyy hh:mm:ss' });
  const rows = readSignalRows(matrix, 'charging').flatMap(row => {
    const plate = plateKey(row.plate);
    const startedAt = sourceTime(row.startedAt);
    const finishedAt = sourceTime(row.finishedAt);
    const soc = sourceSoc(row.soc);
    const status = textKey(row.status);
    const station = String(row.station ?? '').trim();
    const sessionId = String(row.sessionId ?? '').trim();
    if (!startedAt || !inChargingShift(startedAt, serviceDate) || startedAt > observedAt || !/^[A-Z0-9]{5,15}$/.test(plate)) return [];
    if (!closeShift && (!sourceChargingState(status) || !station || !sessionId || typeof soc !== 'number')) return [];
    return [{ plate, startedAt, ...(finishedAt ? { finishedAt } : {}), status, soc: soc ?? null, station, sessionId }];
  });
  return { serviceDate, observedAt, closeShift, rows };
}

async function downloadWorkbook(interactive, serviceDate) {
  const { chromium } = await import('playwright');
  const browser = await chromium.launchPersistentContext(profile, {
    channel: process.env.FUTA_CHARGING_BROWSER_CHANNEL || 'msedge',
    headless: !interactive,
    acceptDownloads: true,
  });
  try {
    const page = browser.pages()[0] ?? await browser.newPage();
    await page.goto(sourceUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
    if (interactive) {
      console.log('Đăng nhập FUTA EV trong cửa sổ rồi đóng trình duyệt khi thấy danh sách phiên sạc.');
      await page.getByRole('columnheader', { name: 'Mã phiên sạc', exact: true }).waitFor({ timeout: 0 });
      writeFileSync(loginMarker, new Date().toISOString());
      await new Promise(resolveClose => browser.once('close', resolveClose));
      return null;
    }
    await page.getByRole('columnheader', { name: 'Mã phiên sạc', exact: true }).waitFor({ timeout: 25000 }).catch(() => {
      throw new Error('Không thấy bảng phiên sạc. Kiểm tra phiên đăng nhập FUTA EV bằng --login.');
    });
    // A fresh page starts with all statuses. Filtering to active sessions drops
    // the final SOC as soon as the vehicle leaves the charging list.
    await page.getByText('Tải xuống', { exact: true }).click({ timeout: 15000 });
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('button', { name: /30 ngày gần nhất/ }).click({ timeout: 15000 });
    await dialog.getByRole('link', { name: 'Tùy chọn', exact: true }).click({ timeout: 15000 });
    const localDay = new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10);
    const dates = dialog.getByRole('textbox', { name: 'DD/MM/YYYY' });
    const requestedDates = [serviceDate, localDay].map(dateInput);
    for (const [index, target] of requestedDates.entries()) {
      const picker = dates.nth(index);
      await picker.fill(target);
      await picker.press('Tab');
    }
    const chosenDates = await dates.evaluateAll(inputs => inputs.map(input => input.value));
    if (chosenDates.some((date, index) => date !== requestedDates[index]) || chosenDates.length !== 2) {
      throw new Error('Khoảng ngày xuất Excel chưa chính xác.');
    }
    const [download] = await Promise.all([
      page.waitForEvent('download', { timeout: 420000 }),
      dialog.getByText('Tải xuống', { exact: true }).last().click({ timeout: 15000 }),
    ]);
    if (!/\.xlsx$/i.test(download.suggestedFilename())) throw new Error('FUTA EV không trả về file XLSX.');
    const filePath = await download.path();
    return { bytes: readFileSync(filePath), observedAt: statSync(filePath).mtime.toISOString() };
  } finally {
    await browser.close();
  }
}

async function main() {
  const interactive = args.includes('--login');
  const dryRun = args.includes('--dry-run');
  const token = process.env.STATION_READER_TOKEN;
  if (args.includes('--scheduled') && !existsSync(loginMarker)) return;
  if (!interactive && !dryRun && (!token || token.length < 32)) throw new Error('Thiếu STATION_READER_TOKEN trên máy đồng bộ.');
  const fileTime = fileArg ? statSync(fileArg).mtime : null;
  const getServiceDate = closeShift ? getClosingChargingServiceDate : getChargingServiceDate;
  const serviceDate = getServiceDate(fileTime?.getTime() ?? Date.now());
  if (!interactive && !serviceDate) {
    if (!args.includes('--scheduled')) logResult(closeShift ? 'Chỉ chốt ca từ 08:00 đến trước 20:00.' : 'Ngoài giờ đồng bộ sạc 20:00–08:00 (giờ Việt Nam).');
    return;
  }
  if (!closeShift && !fileTime && !interactive && args.includes('--scheduled') && chargingShiftEnd(serviceDate) - Date.now() < 4 * 60_000) return;
  const downloaded = fileTime ? { bytes: readFileSync(fileArg), observedAt: fileTime.toISOString() } : await downloadWorkbook(interactive, serviceDate);
  if (!downloaded) return;
  if (closeShift ? Date.parse(downloaded.observedAt) < chargingShiftEnd(serviceDate) : !inChargingShift(downloaded.observedAt, serviceDate)) {
    logResult('Ca sạc đã kết thúc trước khi tải xong báo cáo. Không nhập dữ liệu của lượt này.');
    return;
  }
  const payload = selectedRows(downloaded.bytes, downloaded.observedAt, serviceDate);
  logResult(JSON.stringify({ serviceDate: payload.serviceDate, observedAt: payload.observedAt, rows: payload.rows.length, closeShift, dryRun }));
  if (dryRun || (!closeShift && !payload.rows.length)) return;
  const batchSize = closeShift ? Math.max(1, payload.rows.length) : 2000;
  for (let offset = 0; offset < Math.max(1, payload.rows.length); offset += batchSize) {
    const body = JSON.stringify({ ...payload, preview, rows: payload.rows.slice(offset, offset + batchSize) });
    if (Buffer.byteLength(body) > 4_000_000 || (closeShift && payload.rows.length > 12_000)) {
      throw new Error('Báo cáo ca quá lớn để đối chiếu toàn bộ trong một lượt.');
    }
    const response = await fetch(destination, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(45000),
      headers: { 'Content-Type': 'application/json', 'x-station-reader-token': token },
      body,
    });
    const result = await response.json().catch(() => null);
    if (response.status === 404 && result?.error?.message === 'Ngày vận doanh này chưa có Bảng tài.') {
      logResult(`Chưa có Bảng tài ngày ${payload.serviceDate}. Sẽ kiểm tra lại ở lượt sau.`);
      return;
    }
    if (!response.ok || !result) throw new Error(result?.error?.message ?? `Máy chủ import báo HTTP ${response.status}.`);
    const { matched, saved, unchanged, counts, audit } = result;
    logResult(JSON.stringify({ matched, saved, unchanged, counts, audit }));
  }
}

main().catch(error => {
  const lines = error.message.split('\n');
  const waitingFor = lines.find(line => line.trim().startsWith('- waiting for '));
  logResult([lines[0], waitingFor?.trim()].filter(Boolean).join(' '));
  process.exitCode = 1;
});
