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
  const upper = Date.parse(`${serviceDate}T12:00:00+07:00`);
  const time = Date.parse(value);
  return time >= upper - 86400000 && time < upper;
}

export function chargingLabel(state: 'charging' | 'finished', observedAt: string, now: number) {
  if (state === 'finished') return 'Pin cuối phiên';
  return now - Date.parse(observedAt) > 6 * 60000 ? 'Dữ liệu sạc cũ' : 'Đang sạc';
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
  charging: { state: 'charging' | 'finished'; soc: number | null; observedAt: string; source: string } | null;
};
