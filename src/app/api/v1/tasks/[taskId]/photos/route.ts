import { NextResponse } from 'next/server';
import { createServiceRoleClient } from '@/infrastructure/supabase/server';
import { getCurrentUserContext, UnauthenticatedError } from '@/infrastructure/auth/getCurrentUserContext';
import { generateDriveFileId, uploadReservedPhoto, driveErrorMessage } from '@/infrastructure/google-drive/server';
import { earlyProofError } from '@/features/evidence/earlyProofErrors';
export const maxDuration = 60;
export async function GET(request: Request, context: { params: Promise<{ taskId: string }> }) {
  try {
    const actor = await getCurrentUserContext(), { taskId } = await context.params;
    const id = new URL(request.url).searchParams.get('uploadId');
    if (!id || !/^[a-f0-9-]{36}$/i.test(id)) return NextResponse.json({ error: { message: 'Thiếu mã ảnh.' } }, { status: 400 });
    const result = await createServiceRoleClient().from('task_photo_uploads').select('id,state,lease_until').eq('id', id).eq('task_id', taskId).eq('actor_id', actor.userId).maybeSingle();
    if (result.error || !result.data) return NextResponse.json({ error: { message: 'Không tìm thấy ảnh đã gửi.' } }, { status: 404 });
    const row = result.data, ready = ['uploaded','committed'].includes(row.state);
    return NextResponse.json({ uploadId: row.id, ready, retry: !ready && (!row.lease_until || Date.parse(row.lease_until) <= Date.now()) }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) { return NextResponse.json({ error: { message: 'Không kiểm tra được tiến độ ảnh.' } }, { status: error instanceof UnauthenticatedError ? 401 : 503 }); }
}
export async function POST(request: Request, context: { params: Promise<{ taskId: string }> }) {
  let lease: { id: string; token: string } | undefined;
  const db = createServiceRoleClient();
  try {
    const actor = await getCurrentUserContext();
    if (actor.role !== 'lai_xe') return NextResponse.json({ error: { message: 'Chỉ lái xe được gửi ảnh.' } }, { status: 403 });
    const form = await request.formData(), photo = form.get('photo'), status = form.get('expectedStatus'), key = form.get('photoKey'), operationId = form.get('operationId');
    if (typeof operationId !== 'string' || !/^[a-f0-9-]{36}$/i.test(operationId)) return NextResponse.json({ error: { code: 'RELOAD_REQUIRED', message: 'Hãy tải lại trang và mở bước chuẩn bị của xe trước khi gửi ảnh.' } }, { status: 409 });
    const lat = form.has('latitude') ? Number(form.get('latitude')) : null, lng = form.has('longitude') ? Number(form.get('longitude')) : null, accuracy = form.has('accuracy') ? Number(form.get('accuracy')) : null;
    if (!(photo instanceof File) || !photo.size || photo.size > 200000 || !['image/jpeg', 'image/webp'].includes(photo.type) || typeof status !== 'string' || typeof key !== 'string' || !/^[a-f0-9]{64}$/.test(key) || (lat === null) !== (lng === null) || (lat !== null && (!Number.isFinite(lat) || Math.abs(lat) > 90)) || (lng !== null && (!Number.isFinite(lng) || Math.abs(lng) > 180)))
      return NextResponse.json({ error: { code: 'INVALID_PHOTO', message: 'Ảnh chưa được chuẩn bị đúng định dạng.' } }, { status: 400 });
    const { taskId } = await context.params;
    const reserved = await db.rpc('reserve_operation_photo', { p_actor_id: actor.userId, p_task_id: taskId, p_operation_id: operationId, p_expected_status: status, p_photo_key: key, p_latitude: lat, p_longitude: lng, p_accuracy_m: Number.isFinite(accuracy) ? accuracy : null });
    if (reserved.error) { const detail = earlyProofError(reserved.error.message, reserved.error.code); return NextResponse.json({ error: detail }, { status: detail.status }); }
    const row = reserved.data.upload;
    if (row.state === 'uploaded' || row.state === 'committed') return NextResponse.json({ uploadId: row.id, ready: true });
    if (!reserved.data.acquired) return NextResponse.json({ uploadId: row.id, ready: false }, { status: 202, headers: { 'Retry-After': '2' } });
    lease = { id: row.id, token: row.lease_token };
    const fileId = row.drive_file_id ?? await generateDriveFileId();
    if (!row.drive_file_id) {
      const saved = await db.from('task_photo_uploads').update({ drive_file_id: fileId }).eq('id', row.id).eq('lease_token', row.lease_token).select('id').maybeSingle();
      if (saved.error || !saved.data) throw new Error('GOOGLE_DRIVE_INDEX_FAILED');
    }
    const uploaded = await uploadReservedPhoto({ fileId, uploadId: row.id, actorId: actor.userId, taskId, plate: reserved.data.plate ?? 'khong-ro', status, photo, recover: Boolean(row.drive_file_id) });
    const completed = await db.from('task_photo_uploads').update({ state: 'uploaded', uploaded_at: new Date().toISOString(), folder_path: uploaded.folderPath, mime_type: uploaded.mimeType, bytes: Number(uploaded.size), lease_until: null, lease_token: null }).eq('id', row.id).eq('lease_token', row.lease_token).select('id').maybeSingle();
    if (completed.error || !completed.data) throw new Error('GOOGLE_DRIVE_INDEX_FAILED');
    lease = undefined;
    return NextResponse.json({ uploadId: row.id, ready: true });
  } catch (error) {
    if (lease) await db.from('task_photo_uploads').update({ state: 'pending', lease_until: null, lease_token: null }).eq('id', lease.id).eq('lease_token', lease.token);
    if (error instanceof UnauthenticatedError) return NextResponse.json({ error: { message: 'Vui lòng đăng nhập lại.' } }, { status: 401 });
    console.error('Early photo upload failed', { reason: error instanceof Error ? error.message : 'unknown' });
    return NextResponse.json({ error: driveErrorMessage(error) }, { status: 502 });
  }
}
