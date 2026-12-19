import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import * as XLSX from 'xlsx';
import { getChargingServiceDate, inChargingShift, plateKey, readSignalRows, sourceSoc, sourceTime, textKey } from '../src/domain/vehicle-signals/observations.ts';

const sourceUrl = 'https://admin.futaev.vn/charge-transaction';
const destination = 'https://futa-ev-dispatch.vercel.app/api/v1/vehicle-signals';
const supportedStates = new Set(['dang sac', 'charging', 'da ket thuc', 'finished', 'completed']);
const args = process.argv.slice(2);
const fileArg = args.find(arg => !arg.startsWith('--'));
const preview = args.includes('--preview');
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
    if (!supportedStates.has(status) || !startedAt || !inChargingShift(startedAt, serviceDate) || startedAt > observedAt
      || !/^[A-Z0-9]{5,15}$/.test(plate) || !station || !sessionId || typeof soc !== 'number') return [];
    return [{ plate, startedAt, ...(finishedAt ? { finishedAt } : {}), status, soc, station, sessionId }];
  });
  return { serviceDate, observedAt, rows };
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
    const chargingFilter = page.locator('.dropdown').filter({
      has: page.getByRole('link', { name: 'Đang sạc', exact: true, includeHidden: true }),
    }).filter({
      has: page.getByRole('link', { name: 'Khởi tạo', exact: true, includeHidden: true }),
    });
    await chargingFilter.getByRole('button', { name: /^(Tất cả|Đang sạc)(\s|$)/ }).click({ timeout: 15000 });
    await chargingFilter.getByRole('link', { name: 'Đang sạc', exact: true }).click({ timeout: 15000 });
    await page.getByRole('button', { name: /^Đang sạc(\s|$)/ }).waitFor({ timeout: 15000 });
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
  const serviceDate = getChargingServiceDate(fileTime?.getTime() ?? Date.now());
  if (!interactive && !serviceDate) {
    if (!args.includes('--scheduled')) logResult('Ngoài giờ đồng bộ sạc 20:00–08:00 (giờ Việt Nam).');
    return;
  }
  const downloaded = fileTime ? { bytes: readFileSync(fileArg), observedAt: fileTime.toISOString() } : await downloadWorkbook(interactive, serviceDate);
  if (!downloaded) return;
  if (!inChargingShift(downloaded.observedAt, serviceDate)) {
    logResult('Ca sạc đã kết thúc trước khi tải xong báo cáo. Không nhập dữ liệu của lượt này.');
    return;
  }
  const payload = selectedRows(downloaded.bytes, downloaded.observedAt, serviceDate);
  logResult(JSON.stringify({ serviceDate: payload.serviceDate, observedAt: payload.observedAt, rows: payload.rows.length, dryRun }));
  if (dryRun || !payload.rows.length) return;
  for (let offset = 0; offset < payload.rows.length; offset += 2000) {
    const response = await fetch(destination, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(45000),
      headers: { 'Content-Type': 'application/json', 'x-station-reader-token': token },
      body: JSON.stringify({ ...payload, preview, rows: payload.rows.slice(offset, offset + 2000) }),
    });
    const result = await response.json().catch(() => null);
    if (response.status === 404 && result?.error?.message === 'Ngày vận doanh này chưa có Bảng tài.') {
      logResult(`Chưa có Bảng tài ngày ${payload.serviceDate}. Sẽ kiểm tra lại ở lượt sau.`);
      return;
    }
    if (!response.ok || !result) throw new Error(result?.error?.message ?? `Máy chủ import báo HTTP ${response.status}.`);
    const { matched, saved, counts } = result;
    logResult(JSON.stringify({ matched, saved, counts }));
  }
}

main().catch(error => {
  const lines = error.message.split('\n');
  const waitingFor = lines.find(line => line.trim().startsWith('- waiting for '));
  logResult([lines[0], waitingFor?.trim()].filter(Boolean).join(' '));
  process.exitCode = 1;
});
