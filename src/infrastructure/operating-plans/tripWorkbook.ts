import 'server-only';
import * as XLSX from 'xlsx';
import type { loadTripReport } from './tripReport';
import { NextResponse } from 'next/server';

export const displayTripTime = (time: string | null) => time ? new Intl.DateTimeFormat('vi-VN', {
  timeZone: 'Asia/Ho_Chi_Minh', dateStyle: 'short', timeStyle: 'short',
}).format(new Date(time)) : '';
const tripKinds = { outbound: 'Bãi → trạm', return: 'Trạm → bãi', transfer: 'Chuyển trạm' };

export function appendTripSheets(book: XLSX.WorkBook, report: Awaited<ReturnType<typeof loadTripReport>>) {
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([
    ['Ngày vận doanh', 'MSNV', 'Nhân viên', 'Chiều đi', 'Chiều về', 'Chuyển trạm', 'Tổng chuyến hoàn thành', 'Km đã đối soát', 'Chuyến thiếu định mức'],
    ...report.people.map(person => [report.plan?.service_date, person.employeeCode, person.name, person.outboundCompleted,
      person.returnCompleted, person.transferCompleted, person.completed, Math.round(person.totalKm * 100) / 100, person.missingDistance]),
  ]), 'Sản lượng');
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([
    ['Mã chuyến', 'Ngày vận doanh', 'MSNV', 'Nhân viên', 'Biển số', 'Loại chuyến', 'Điểm đi', 'Điểm đến', 'Phương án', 'Phiên bản',
      'Giờ nhận', 'Giờ giao', 'Trạng thái', 'Km định mức', 'Km phát sinh đã duyệt', 'Km ghi nhận', 'Lý do phát sinh', 'Số lần đổi đích', 'Nguồn km'],
    ...report.trips.map(trip => [trip.id, report.plan?.service_date, trip.profiles?.employee_code, trip.profiles?.full_name,
      trip.vehicles?.license_plate, tripKinds[trip.kind], trip.from_name, trip.to_name, trip.plan_name ?? 'Dữ liệu cũ',
      trip.plan_version ?? '', displayTripTime(trip.started_at), displayTripTime(trip.completed_at),
      trip.state === 'completed' ? 'Hoàn thành' : 'Đang đi', trip.distance_km ?? '', trip.adjustment_km,
      trip.state === 'completed' && trip.distance_km !== null ? Math.round((Number(trip.distance_km) + Number(trip.adjustment_km)) * 100) / 100 : '',
      trip.adjustment_note ?? '', trip.reroutes.length,
      trip.distance_source === 'openrouteservice' ? 'Tính từ tọa độ' : trip.distance_source === 'import' ? 'Định mức PA' : '']),
  ]), 'Chi tiết chuyến');
}

export function workbookResponse(book: XLSX.WorkBook, filename: string) {
  for (const name of book.SheetNames) {
    const sheet = book.Sheets[name];
    const columns = sheet['!ref'] ? XLSX.utils.decode_range(sheet['!ref']).e.c + 1 : 0;
    sheet['!cols'] = Array.from({ length: columns }, (_, c) => {
      const header = sheet[XLSX.utils.encode_cell({ r: 0, c })]?.v;
      return { wch: Math.min(38, Math.max(18, String(header ?? '').length + 2)) };
    });
    if (sheet['!ref']) sheet['!autofilter'] = { ref: sheet['!ref'] };
  }
  return new NextResponse(XLSX.write(book, { bookType: 'xlsx', type: 'buffer', compression: true }), {
    headers: { 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename="${filename}"`, 'Cache-Control': 'no-store' },
  });
}
