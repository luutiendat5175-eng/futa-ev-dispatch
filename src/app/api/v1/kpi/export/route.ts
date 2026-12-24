import * as XLSX from 'xlsx';
import { NextResponse } from 'next/server';
import { getCurrentUserContext, UnauthenticatedError } from '@/infrastructure/auth/getCurrentUserContext';
import { loadTripReport } from '@/infrastructure/operating-plans/tripReport';
import { appendTripSheets, workbookResponse } from '@/infrastructure/operating-plans/tripWorkbook';

export async function GET(request: Request) {
  try {
    const actor = await getCurrentUserContext();
    if (actor.role === 'lai_xe') return NextResponse.json({ error: { message: 'Lái xe chỉ được xem KPI của mình.' } }, { status: 403 });
    const report = await loadTripReport(actor, new URL(request.url).searchParams);
    const book = XLSX.utils.book_new();
    appendTripSheets(book, report);
    return workbookResponse(book, `san-luong-${report.plan?.service_date ?? 'khong-co-ca'}.xlsx`);
  } catch (error) {
    return NextResponse.json({ error: { message: 'Chưa xuất được dữ liệu chuyến.' } }, { status: error instanceof UnauthenticatedError ? 401 : 503 });
  }
}
