import { currentOperatingDate } from './routing';

export function validServiceDate(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
}
export function operatingView(requested?: string | null, now = new Date()) {
  const operatingDate = currentOperatingDate(now), viewDate = requested || operatingDate;
  if (!validServiceDate(viewDate)) throw new Error('Ngày Bảng tài không hợp lệ. Hãy chọn lại ngày.');
  return { operatingDate, viewDate, readOnly: viewDate !== operatingDate };
}
export function displayServiceDate(value: string) { return value.split('-').reverse().join('/'); }
export function importVisibility(serviceDate: string, now = new Date()) {
  const context = operatingView(serviceDate, now);
  return { ...context, viewUrl: `/roster?serviceDate=${encodeURIComponent(serviceDate)}`,
    message: context.readOnly ? `Đã lưu Bảng tài ngày ${displayServiceDate(serviceDate)}. Ca đang vận hành là ${displayServiceDate(context.operatingDate)}; chọn ngày đã nhập để xem dữ liệu.` : `Dữ liệu đã lưu vào ca đang vận hành ${displayServiceDate(serviceDate)}.` };
}
