import * as XLSX from 'xlsx';
import { NextResponse } from 'next/server';
import { getCurrentUserContext, UnauthenticatedError } from '@/infrastructure/auth/getCurrentUserContext';
import { loadAttendanceReport } from '@/infrastructure/operating-plans/attendanceReport';
import { loadTripReport } from '@/infrastructure/operating-plans/tripReport';
import { appendTripSheets, displayTripTime, workbookResponse } from '@/infrastructure/operating-plans/tripWorkbook';
import { canPerform } from '@/shared/permissions/permissionMatrix';

export async function GET(request: Request) {
  try {
    const actor = await getCurrentUserContext();
    if (!canPerform(actor.role, 'cham_cong_nhieu_ngay_export')) return NextResponse.json({ error: { message: 'Bạn không có quyền xuất chấm công.' } }, { status: 403 });
    const params = new URL(request.url).searchParams;
    const attendance = await loadAttendanceReport(actor, params);
    if (attendance.plan) params.set('serviceDate', attendance.plan.service_date);
    const trips = await loadTripReport(actor, params);
    const needle = params.get('q')?.trim().toLowerCase();
    const visibleIds = new Set(attendance.sessions.map(session => session.profile_id));
    if (needle) {
      trips.people = trips.people.filter(person => visibleIds.has(person.profileId) || `${person.name} ${person.employeeCode}`.toLowerCase().includes(needle));
      const ids = new Set(trips.people.map(person => person.profileId));
      trips.trips = trips.trips.filter(trip => ids.has(trip.driver_id));
    }
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([
      ['Ngày vận doanh', 'MSNV', 'Nhân viên', 'Vào ca', 'Ra ca', 'Giờ có mặt', 'Ghi chú'],
      ...attendance.sessions.map(session => [
        attendance.plan?.service_date, session.profiles?.employee_code, session.profiles?.full_name,
        displayTripTime(session.checked_in_at), displayTripTime(session.checked_out_at),
        session.checked_out_at ? Math.round((Date.parse(session.checked_out_at) - Date.parse(session.checked_in_at)) / 36000) / 100 : '',
        session.note ?? '',
      ]),
    ]), 'Vào ra ca');
    appendTripSheets(book, trips);
    return workbookResponse(book, `cham-cong-${attendance.plan?.service_date ?? 'khong-co-ca'}.xlsx`);
  } catch (error) {
    return NextResponse.json({ error: { message: 'Chưa xuất được file chấm công.' } }, { status: error instanceof UnauthenticatedError ? 401 : 503 });
  }
}
