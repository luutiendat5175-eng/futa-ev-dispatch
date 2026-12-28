import { NextResponse } from 'next/server';
import { getCurrentUserContext, UnauthenticatedError } from '@/infrastructure/auth/getCurrentUserContext';
import { createServiceRoleClient } from '@/infrastructure/supabase/server';
import { earlyProofError } from '@/features/evidence/earlyProofErrors';
export async function POST(request: Request, context: { params: Promise<{ taskId: string }> }) {
  try {
    const started = performance.now(), actor = await getCurrentUserContext();
    if (actor.role !== 'lai_xe') return NextResponse.json({ error: { message: 'Chỉ lái xe được xác nhận.' } }, { status: 403 });
    const body = await request.json().catch(() => null), uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
    if (!body || typeof body !== 'object' || Array.isArray(body)) return NextResponse.json({ error: { code: 'INVALID_REQUEST', message: 'Thông tin xác nhận không hợp lệ. Hãy mở lại bước chuẩn bị của xe.' } }, { status: 400 });
    if (!uuid.test(body.operationId ?? '')) return NextResponse.json({ error: { code: 'RELOAD_REQUIRED', message: 'Hãy tải lại trang và mở bước chuẩn bị của xe trước khi xác nhận.' } }, { status: 409 });
    if (!uuid.test(body.requestId ?? '') || typeof body.expectedStatus !== 'string' || typeof body.nextStatus !== 'string' || !Array.isArray(body.uploadIds) || !body.uploadIds.length || body.uploadIds.length > 5 || body.uploadIds.some((id: unknown) => typeof id !== 'string' || !uuid.test(id)) || new Set(body.uploadIds).size !== body.uploadIds.length)
      return NextResponse.json({ error: { message: 'Thiếu mã ảnh hoặc mã xác nhận hợp lệ.' } }, { status: 400 });
    const { taskId } = await context.params;
    const result = await createServiceRoleClient().rpc('commit_operation_task_proof', { p_actor_id: actor.userId, p_task_id: taskId, p_operation_id: body.operationId, p_request_id: body.requestId, p_expected_status: body.expectedStatus, p_next_status: body.nextStatus, p_upload_ids: body.uploadIds });
    if (result.error) { const detail = earlyProofError(result.error.message, result.error.code); return NextResponse.json({ error: detail }, { status: detail.status }); }
    const duration = performance.now() - started;
    console.info('Early proof confirmed', { ms: duration, replayed: Boolean(result.data.replayed), photoCount: result.data.photoCount });
    return NextResponse.json(result.data, { headers: { 'Server-Timing': `confirm;dur=${duration.toFixed(1)}`, 'Cache-Control': 'no-store' } });
  } catch (error) {
    return NextResponse.json({ error: { message: error instanceof UnauthenticatedError ? 'Vui lòng đăng nhập lại.' : 'Chưa nhận được xác nhận. Ảnh và mã thao tác vẫn được giữ để thử lại.' } }, { status: error instanceof UnauthenticatedError ? 401 : 503 });
  }
}
