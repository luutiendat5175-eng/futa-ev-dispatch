import { NextResponse } from 'next/server';
import { createUserAccessTokenClient } from '@/infrastructure/supabase/server';
import { getCurrentUserContext, UnauthenticatedError } from '@/infrastructure/auth/getCurrentUserContext';
import { canPerform } from '@/shared/permissions/permissionMatrix';

export async function POST(request: Request, context: RouteContext<'/api/v1/tasks/[taskId]/rollback'>) {
  try {
    const actor = await getCurrentUserContext();
    if (!canPerform(actor.role, 'rollback_trang_thai')) return NextResponse.json({ error: { code: 'FORBIDDEN', message: 'Chỉ admin hoặc điều phối được rollback task.' } }, { status: 403 });
    const token = request.headers.get('authorization')?.match(/^Bearer\s+(.+)$/i)?.[1];
    if (!token) return NextResponse.json({ error: { code: 'UNAUTHENTICATED', message: 'Phiên đăng nhập không hợp lệ.' } }, { status: 401 });
    const body = await request.json();
    if (typeof body.targetStatus !== 'string') return NextResponse.json({ error: { code: 'STATUS_REQUIRED', message: 'Chọn trạng thái cần rollback.' } }, { status: 400 });
    const { taskId } = await context.params;
    const cancelMistaken = body.mode === 'cancel_mistaken';
    if (cancelMistaken && (body.targetStatus !== 'chua_sac' || typeof body.updatedAt !== 'string' || !Number.isFinite(Date.parse(body.updatedAt)) || typeof body.note !== 'string' || !body.note.trim())) return NextResponse.json({ error: { message: 'Nhập lý do và tải lại trạng thái xe trước khi hủy lượt nhận.' } }, { status: 400 });
    const writer = createUserAccessTokenClient(token);
    const { data, error } = cancelMistaken
      ? await writer.rpc('cancel_mistaken_receiving', { p_task: taskId, p_expected: body.updatedAt, p_note: body.note.trim().slice(0, 450) })
      : await writer.rpc('rollback_dispatch_task', { p_task_id: taskId, p_target_status: body.targetStatus, p_note: typeof body.note === 'string' ? body.note.slice(0, 500) : null });
    if (error) {
      const message = error.message.includes('TASK_CORRECTION_HAS_COMPLETED_WORK') ? 'Xe đã có chuyến hoàn thành. Không hủy nhận theo cách này; cần đối soát công trước.'
        : error.message.includes('TASK_CORRECTION_CHANGED') ? 'Xe vừa thay đổi. Hãy tải lại lịch sử và kiểm tra trước khi thao tác.'
        : error.code === 'PGRST202' ? 'Cần chạy migration 202612270001 để xử lý lượt nhận nhầm.'
        : error.message === 'TASK_ROLLBACK_STATION_FORBIDDEN' ? 'Điều phối chỉ được rollback task thuộc trạm mình được phân công.' : error.message;
      return NextResponse.json({ error: { code: 'ROLLBACK_FAILED', message } }, { status: 409 });
    }
    return NextResponse.json({ event: data });
  } catch (caught) { if (caught instanceof UnauthenticatedError) return NextResponse.json({ error: { code: 'UNAUTHENTICATED', message: 'Bạn cần đăng nhập.' } }, { status: 401 }); throw caught; }
}
