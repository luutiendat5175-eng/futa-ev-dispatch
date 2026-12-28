import { createHash } from 'node:crypto';
import { NextResponse } from 'next/server';
import { createServiceRoleClient } from '@/infrastructure/supabase/server';
import { getCurrentUserContext, UnauthenticatedError } from '@/infrastructure/auth/getCurrentUserContext';
import { loadAttendanceReport } from '@/infrastructure/operating-plans/attendanceReport';
import { operatingPlanQuery } from '@/infrastructure/operating-plans/currentPlan';
import { canPerform } from '@/shared/permissions/permissionMatrix';
import { operationError } from '@/shared/errors/operationError';

const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const coordinate = (value: FormDataEntryValue | null) => typeof value === 'string' && value.trim() && Number.isFinite(Number(value)) ? Number(value) : null;

export async function GET(request: Request) {
  try {
    const actor = await getCurrentUserContext();
    if (!canPerform(actor.role, 'cham_cong_hom_nay')) return NextResponse.json({ error: { message: 'Bạn không có quyền xem chấm công.' } }, { status: 403 });
    return NextResponse.json(await loadAttendanceReport(actor, new URL(request.url).searchParams));
  } catch (error) { return failure(error); }
}

export async function POST(request: Request) {
  try {
    const actor = await getCurrentUserContext();
    if (!canPerform(actor.role, 'cham_cong_hom_nay')) return NextResponse.json({ error: { message: 'Bạn không có quyền chấm công.' } }, { status: 403 });
    const form = await request.formData(), action = form.get('action'), requestId = form.get('requestId');
    if (typeof requestId !== 'string' || !uuid.test(requestId)) throw new Error('Hãy tải lại trang để cập nhật chấm công.');
    const photos = form.getAll('photos').filter((item): item is File => item instanceof File && item.size > 0);
    const latitude = coordinate(form.get('latitude')), longitude = coordinate(form.get('longitude'));
    if (action !== 'in' && action !== 'out') throw new Error('Thao tác không hợp lệ.');
    if (!photos.length || photos.length > 5 || photos.some(photo => photo.size > 200_000 || !['image/jpeg', 'image/webp'].includes(photo.type))) throw new Error('Chọn từ 1 đến 5 ảnh JPG/WebP đã nén, mỗi ảnh tối đa 200 KB.');
    if (action === 'in' && (latitude === null || longitude === null || Math.abs(latitude) > 90 || Math.abs(longitude) > 180)) throw new Error('Hãy cấp quyền GPS khi vào ca.');
    const db = createServiceRoleClient();
    const plan = await operatingPlanQuery(db, 'id').maybeSingle();
    if (plan.error) throw plan.error;
    const descriptors = await Promise.all(photos.map(async (photo, index) => ({
      path: `${actor.userId}/${requestId}/${index}-${createHash('sha256').update(Buffer.from(await photo.arrayBuffer())).digest('hex')}.${photo.type === 'image/jpeg' ? 'jpg' : 'webp'}`,
      mime_type: photo.type, bytes: photo.size,
    })));
    const fingerprint = createHash('sha256').update(JSON.stringify({ action, descriptors })).digest('hex');
    const prepared = await db.rpc('prepare_attendance_request', {
      p_id: requestId, p_actor: actor.userId, p_action: action, p_fingerprint: fingerprint, p_plan: plan.data?.id ?? null,
      p_photos: descriptors, p_latitude: latitude, p_longitude: longitude, p_expected_session: form.get('sessionId') || null,
    });
    if (prepared.error) throw prepared.error;
    if (prepared.data.result) return NextResponse.json(prepared.data.result);
    // Retry uses immutable paths; an interrupted upload cannot overwrite evidence.
    for (let offset = 0; offset < photos.length; offset += 2) {
      await Promise.all(photos.slice(offset, offset + 2).map(async (photo, index) => {
        const descriptor = descriptors[offset + index];
        const uploaded = await db.storage.from('attendance-proof').upload(descriptor.path, photo, { contentType: photo.type, upsert: false });
        if (uploaded.error && !['409', 'Duplicate'].includes(String(uploaded.error.statusCode)) && !uploaded.error.message.toLowerCase().includes('already exists')) throw uploaded.error;
      }));
    }
    const committed = await db.rpc('commit_attendance_request', { p_id: requestId, p_actor: actor.userId });
    if (committed.error) throw committed.error;
    return NextResponse.json(committed.data);
  } catch (error) { return failure(error); }
}

function failure(error: unknown) {
  const message = error instanceof Error ? error.message : String((error as { message?: string })?.message ?? '');
  const known = message.includes('GPS_REQUIRED') ? 'Hãy cấp quyền GPS khi vào ca.'
    : message.includes('ATTENDANCE_CHANGED') ? 'Phiên làm việc đã thay đổi. Hãy tải lại danh sách trước khi thao tác.'
      : message.includes('PHOTO_NOT_READY') ? 'Ảnh chưa lưu đủ. Hãy giữ ảnh đã chọn và thử lại.'
        : message.includes('IDEMPOTENCY_CONFLICT') ? 'Ảnh đã thay đổi. Hãy chọn lại ảnh và thử lại.' : null;
  console.error('Attendance request failed', { code: (error as { code?: string })?.code });
  const detail = operationError(error, 'Chưa xác nhận chấm công. Hãy giữ ảnh đã chọn và thử lại.');
  const inputMessage = error instanceof Error && /^(Hãy |Chọn |Thao tác )/.test(error.message) ? error.message : null;
  return NextResponse.json({ error: { code: detail.code, message: error instanceof UnauthenticatedError ? 'Đăng nhập lại.' : known ?? inputMessage ?? detail.message } }, { status: error instanceof UnauthenticatedError ? 401 : known || inputMessage ? 400 : detail.status });
}
