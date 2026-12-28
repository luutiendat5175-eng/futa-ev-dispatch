import { NextResponse } from 'next/server';
import { createServiceRoleClient } from '@/infrastructure/supabase/server';
import { getCurrentUserContext, UnauthenticatedError } from '@/infrastructure/auth/getCurrentUserContext';

const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
function dateBound(value: string | null, exclusiveEnd = false) {
  if (!value) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new Error('Ngày lọc không hợp lệ.');
  const date = new Date(`${value}T00:00:00+07:00`);
  if (!Number.isFinite(+date)) throw new Error('Ngày lọc không hợp lệ.');
  return new Date(+date + (exclusiveEnd ? 86_400_000 : 0)).toISOString();
}
export async function GET(request: Request) {
  try {
    const actor = await getCurrentUserContext(), params = new URL(request.url).searchParams;
    const station = params.get('stationId'), all = params.get('all') === '1';
    if (all && actor.role === 'lai_xe') return NextResponse.json({ error: { code: 'EXPORT_FORBIDDEN', message: 'Lái xe được xem lịch sử trong phạm vi công việc, không được xuất file.' } }, { status: 403 });
    if (station && !uuid.test(station)) throw new Error('Trạm lọc không hợp lệ.');
    const db = createServiceRoleClient(), events: { id: string; occurred_at: string }[] = [];
    let before: { id: string; occurred_at: string } | undefined, truncated = false;
    do {
      const page = await db.rpc('read_task_history_page', { p_actor: actor.userId, p_search: params.get('search')?.trim().slice(0, 200) ?? null,
        p_station: station, p_from: dateBound(params.get('from')), p_to: dateBound(params.get('to'), true),
        p_before_time: before?.occurred_at ?? null, p_before_id: before?.id ?? null, p_limit: 1000 });
      if (page.error) throw page.error;
      const rows = (page.data ?? []).map((row: { record: { id: string; occurred_at: string } }) => row.record);
      events.push(...rows); before = rows.at(-1);
      if (rows.length < 1000) break;
      if (!all) { truncated = true; break; }
    } while (before);
    return NextResponse.json({ events, canExport: actor.role !== 'lai_xe', canRollback: ['admin', 'dieu_phoi'].includes(actor.role), truncated });
  } catch (error) {
    return NextResponse.json({ error: { message: error instanceof UnauthenticatedError ? 'Bạn cần đăng nhập.' : error instanceof Error ? error.message : 'Không tải được lịch sử.' } }, { status: error instanceof UnauthenticatedError ? 401 : 400 });
  }
}
