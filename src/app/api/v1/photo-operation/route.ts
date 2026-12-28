import { NextResponse } from 'next/server';
import { getCurrentUserContext, UnauthenticatedError } from '@/infrastructure/auth/getCurrentUserContext';
import { createServiceRoleClient } from '@/infrastructure/supabase/server';
import { earlyProofError } from '@/features/evidence/earlyProofErrors';
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
async function handle(request: Request) {
  try {
    const actor = await getCurrentUserContext();
    if (actor.role !== 'lai_xe') return NextResponse.json({ error: { message: 'Chỉ lái xe được chuẩn bị ảnh giao nhận.' } }, { status: 403 });
    const db = createServiceRoleClient();
    let name = 'get_open_photo_operation', params: Record<string, unknown> = { p_actor_id: actor.userId };
    if (request.method !== 'GET') {
      const body = await request.json().catch(() => null);
      if (!body || typeof body !== 'object' || Array.isArray(body)) return NextResponse.json({ error: { code: 'INVALID_REQUEST', message: 'Thông tin xe chưa hợp lệ. Hãy tải lại danh sách và chọn xe.' } }, { status: 400 });
      if (request.method === 'DELETE') {
        if (!uuid.test(body.operationId ?? '')) return NextResponse.json({ error: { message: 'Thiếu mã thao tác.' } }, { status: 400 });
        name = 'cancel_photo_operation'; params = { ...params, p_operation_id: body.operationId };
      } else {
        if (!uuid.test(body.taskId ?? '') || typeof body.expectedStatus !== 'string') return NextResponse.json({ error: { message: 'Thiếu thông tin xe.' } }, { status: 400 });
        name = 'open_photo_operation'; params = { ...params, p_task_id: body.taskId, p_expected_status: body.expectedStatus };
      }
    }
    const result = await db.rpc(name, params);
    if (result.error) { const detail = earlyProofError(result.error.message, result.error.code); return NextResponse.json({ error: detail }, { status: detail.status }); }
    return NextResponse.json(request.method === 'DELETE' ? result.data : { operation: result.data }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) { return NextResponse.json({ error: { message: error instanceof UnauthenticatedError ? 'Vui lòng đăng nhập lại.' : 'Chưa kiểm tra được thao tác đang chờ. Hãy thử lại.' } }, { status: error instanceof UnauthenticatedError ? 401 : 503 }); }
}
export const GET = handle;
export const POST = handle;
export const DELETE = handle;
