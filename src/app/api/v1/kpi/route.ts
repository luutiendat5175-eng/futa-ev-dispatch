import { NextResponse } from 'next/server';
import { getCurrentUserContext, UnauthenticatedError } from '@/infrastructure/auth/getCurrentUserContext';
import { loadTripReport } from '@/infrastructure/operating-plans/tripReport';

export async function GET(request: Request) {
  try {
    const actor = await getCurrentUserContext();
    const params = new URL(request.url).searchParams;
    const report = await loadTripReport(actor, params);
    const detailUser = actor.role === 'lai_xe' ? actor.userId : params.get('detailUser');
    return NextResponse.json({ ...report, trips: detailUser ? report.trips.filter(trip => trip.driver_id === detailUser) : [] });
  } catch (error) {
    return NextResponse.json({ error: { message: error instanceof UnauthenticatedError ? 'Bạn cần đăng nhập.' : 'Chưa tải được sản lượng chuyến. Hãy kiểm tra cập nhật cơ sở dữ liệu.' } }, { status: error instanceof UnauthenticatedError ? 401 : 503 });
  }
}
