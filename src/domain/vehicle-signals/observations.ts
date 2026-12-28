export const plateKey = (value: unknown) => String(value ?? '').trim().toUpperCase().replace(/[\s.\-]/g, '');
export const textKey = (value: unknown) => String(value ?? '').trim().toLowerCase().normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/[^a-z0-9]+/g, ' ').trim();
export const stationKey = (value: unknown) => textKey(value).replace(/^(tram sac|tram|futa ev) /, '').replace(/ (station|tram sac)$/, '');

export const reportTimeHeadings = ['thoi gian thao tac', 'dau thoi gian', 'timestamp', 'thoi gian gui', 'thoi gian'];
export const vehiclePlateHeadings = ['bien so xe', 'bien so', 'bien', 'bsx', 'bks'];

export function sourceTime(value: unknown): string | null {
  const text = String(value ?? '').trim();
  const local = text.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})(?:\s*-\s*|[ ,]+)(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (local) {
    const [, day, month, year, hour, minute, second = '00'] = local;
    const date = `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
    const ms = Date.parse(`${date}T${hour.padStart(2, '0')}:${minute}:${second}+07:00`);
    if (!Number.isFinite(ms) || new Date(ms + 7 * 3600000).toISOString().slice(0, 10) !== date) return null;
    return new Date(ms).toISOString();
  }
  if (!/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/i.test(text)) return null;
  const ms = Date.parse(text);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

export function inOperatingNight(value: string, serviceDate: string) {
  // The roster is named for the evening, not the following morning.
  const upper = Date.parse(`${serviceDate}T12:00:00+07:00`) + 86400000;
  const time = Date.parse(value);
  return time >= upper - 86400000 && time < upper;
}

/** The charging shift is named for its evening in Vietnam. */
export function getChargingServiceDate(time: number): string | null {
  if (!Number.isFinite(time)) return null;
  const vietnamTime = new Date(time + 7 * 3_600_000);
  const hour = vietnamTime.getUTCHours();
  if (hour >= 20) return vietnamTime.toISOString().slice(0, 10);
  if (hour >= 8) return null;
  vietnamTime.setUTCDate(vietnamTime.getUTCDate() - 1);
  return vietnamTime.toISOString().slice(0, 10);
}

export function inChargingShift(value: string, serviceDate: string) {
  return getChargingServiceDate(Date.parse(value)) === serviceDate;
}

export function chargingShiftEnd(serviceDate: string) {
  return Date.parse(`${serviceDate}T08:00:00+07:00`) + 86_400_000;
}

export function getClosingChargingServiceDate(time: number) {
  const vietnamTime = new Date(time + 7 * 3_600_000);
  if (vietnamTime.getUTCHours() < 8 || vietnamTime.getUTCHours() >= 20) return null;
  vietnamTime.setUTCDate(vietnamTime.getUTCDate() - 1);
  return vietnamTime.toISOString().slice(0, 10);
}

export function sourceChargingState(status: unknown): 'charging' | 'finished' | null {
  const key = textKey(status);
  if (['dang sac', 'dang ket thuc', 'charging'].includes(key)) return 'charging';
  if (['da ket thuc', 'finished', 'completed'].includes(key)) return 'finished';
  return null;
}

export function chargingLabel(state: 'charging' | 'finished', observedAt: string, now: number) {
  if (state === 'finished') return 'Pin cuối phiên';
  return now - Date.parse(observedAt) > 20 * 60000 ? 'Dữ liệu sạc cũ' : 'Đang sạc';
}

export function sourceSoc(value: unknown): number | null | undefined {
  const text = String(value ?? '').trim().replace(/\s*%$/, '').replace(',', '.');
  if (text === '' || text === '—' || text === '-') return null;
  const number = Number(text);
  return /^\d+(?:\.\d+)?$/.test(text) && number >= 0 && number <= 100 ? number : undefined;
}

export type VehicleSignals = {
  reportAt: string | null;
  readyAtDepot: boolean;
  depotDecision: 'confirmed' | 'wrong_depot' | 'revoked' | null;
  checkedAt: string | null;
  charging: { state: 'charging' | 'finished'; soc: number | null; observedAt: string; source: string; stationName?: string } | null;
};

export function readSignalRows(matrix: unknown[][], kind: string) {
  const headingsIndex = matrix.findIndex((row, index) => index < 30 && row.some(cell => vehiclePlateHeadings.includes(textKey(cell))));
  if (headingsIndex < 0) throw new Error('Không tìm thấy cột biển số xe trong file.');

  const headings = matrix[headingsIndex].map(textKey);
  const find = (...labels: string[]) => headings.findIndex(cell => labels.includes(cell));
  const plate = find(...vehiclePlateHeadings);
  const start = kind === 'handover' ? find(...reportTimeHeadings) : find('thoi gian bat dau', 'bat dau');
  const station = find('tram sac', 'ten tram sac');
  const session = find('ma phien sac', 'ma phien');
  const status = find('trang thai', 'trang thai phien sac');
  const soc = find('soc ket thuc', 'soc hien tai', 'pin hien tai', 'phan tram pin');
  const end = find('thoi gian ket thuc', 'ket thuc');

  if (start < 0 || (kind === 'charging' && [station, session, status, soc, end].some(index => index < 0))) {
    throw new Error(kind === 'handover' ? 'Cần cột thời gian gửi Form hoặc thời gian thao tác.' : 'File cần mã phiên, trạm, trạng thái, SOC và giờ bắt đầu/kết thúc.');
  }

  return matrix.slice(headingsIndex + 1).filter(row => row.some(cell => String(cell ?? '').trim())).map(row => ({
    plate: row[plate], startedAt: row[start], station: row[station], sessionId: row[session], status: row[status], soc: row[soc], finishedAt: row[end],
  }));
}
