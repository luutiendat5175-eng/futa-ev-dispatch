import { NextResponse } from 'next/server';
import { createServiceRoleClient } from '@/infrastructure/supabase/server';
import { getCurrentUserContext, UnauthenticatedError } from '@/infrastructure/auth/getCurrentUserContext';
import { uploadTaskPhotos, driveErrorMessage } from '@/infrastructure/google-drive/server';
import { MAX_EVIDENCE_BYTES, MAX_EVIDENCE_PHOTOS } from '@/features/evidence/photoLimits';
export const maxDuration = 60;
const fail = (code: string, message: string, status: number) => NextResponse.json({ error: { code, message } }, { status });
const number = (value: FormDataEntryValue | null) => typeof value === 'string' && value.trim() && Number.isFinite(Number(value)) ? Number(value) : null;
const next: Record<string, string> = { chua_sac: 'nhan_xe_dau_ben', nhan_xe_dau_ben: 'giao_tram_sac', giao_tram_sac: 'nhan_tram_sac', nhan_tram_sac: 'hoan_thanh', giao_dau_ben: 'hoan_thanh' };
export async function POST(request: Request, context: { params: Promise<{ taskId: string }> }) {
  try {
    const started = performance.now();
    const actor = await getCurrentUserContext();
    const authenticated = performance.now();
    if (actor.role !== 'lai_xe') return fail('FORBIDDEN', 'Chỉ lái xe được thực hiện thao tác này.', 403);
    const form = await request.formData(), target = form.get('nextStatus'), photos = form.getAll('photos').filter((p): p is File => p instanceof File && p.size > 0),
      latitude = number(form.get('latitude')), longitude = number(form.get('longitude')), accuracy = number(form.get('accuracy'));
    if (!photos.length || photos.length > MAX_EVIDENCE_PHOTOS)
      return fail('PHOTO_COUNT_INVALID', 'Mỗi thao tác cần từ 1 đến 5 ảnh. Hãy chọn ảnh rồi thử lại.', 400);
    if (photos.some(p => p.size > MAX_EVIDENCE_BYTES))
      return fail('PHOTO_TOO_LARGE', 'Có ảnh chưa được nén dưới 200 KB. Hãy tải lại trang để cập nhật bộ nén; ảnh nháp được giữ trên thiết bị.', 400);
    if (photos.some(p => !['image/jpeg', 'image/webp'].includes(p.type)))
      return fail('PHOTO_FORMAT_UNSUPPORTED', 'Ảnh từ thiết bị chưa được chuyển sang JPEG/WebP. Hãy tải lại trang để cập nhật bộ nén tương thích điện thoại, rồi gửi lại.', 400);
    if (latitude === null || longitude === null || Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return fail('GPS_REQUIRED', 'Thiếu tọa độ hợp lệ.', 400);
    const { taskId } = await context.params, db = createServiceRoleClient();
    const [taskResult, attendance, readiness, moving] = await Promise.all([
      db.from('dispatch_tasks').select('status,assigned_profile_id,to_station_id,vehicles(license_plate)').eq('id', taskId).maybeSingle(),
      db.from('work_sessions').select('id').eq('profile_id', actor.userId).is('checked_out_at', null).limit(1).maybeSingle(),
      db.rpc('drive_photo_pipeline_ready'),
      db.from('dispatch_tasks').select('id').eq('assigned_profile_id', actor.userId).eq('task_type', 'di_chuyen').in('status', ['nhan_xe_dau_ben', 'nhan_tram_sac']).neq('id', taskId).limit(1).maybeSingle(),
    ]);
    if (readiness.error) return fail('MIGRATION_REQUIRED', 'Admin cần chạy migration 202612160001 trước khi sử dụng luồng ảnh mới.', 503);
    const task = taskResult.data;
    if (taskResult.error || !task) return fail('NOT_FOUND', 'Không tìm thấy xe.', 404);
    if (!attendance.data || attendance.error) return fail('ATTENDANCE_REQUIRED', 'Bạn cần chấm công vào ca.', 403);
    if (target !== next[task.status]) return fail('STATE_CHANGED', 'Trạng thái xe đã thay đổi. Hãy tải lại danh sách.', 409);
    const stationTake = task.status === 'giao_tram_sac', unclaimed = task.status === 'chua_sac' && !task.assigned_profile_id;
    if ((stationTake || task.status === 'chua_sac') && (moving.data || moving.error)) return fail('EMPLOYEE_ACTIVE_TASK', 'Bạn cần giao/trả xe đang di chuyển trước khi nhận xe khác.', 409);
    if (stationTake || unclaimed) {
      const assignment = await db.from('employee_station_base_assignments').select('id').eq('profile_id', actor.userId).eq('charging_station_id', task.to_station_id).eq('is_active', true).limit(1).maybeSingle();
      if (assignment.error || !assignment.data) return fail('FORBIDDEN', 'Xe không thuộc trạm được phân công.', 403);
    } else if (task.assigned_profile_id !== actor.userId) return fail('FORBIDDEN', 'Bạn không có quyền thao tác xe này.', 403);
    const vehicle = Array.isArray(task.vehicles) ? task.vehicles[0] : task.vehicles;
    const uploadStarted = Date.now();
    const uploadClock = performance.now();
    const uploaded = await uploadTaskPhotos({ taskId, plate: vehicle?.license_plate ?? 'khong-ro', status: String(target), photos });
    const uploadedClock = performance.now();
    const result = await db.rpc('commit_drive_task_proof', { p_actor_id: actor.userId, p_task_id: taskId, p_expected_status: task.status, p_next_status: target,
      p_latitude: latitude, p_longitude: longitude, p_accuracy_m: accuracy, p_photos: uploaded });
    if (result.error) {
      console.error('Drive proof commit failed', { code: result.error.code, fileIds: uploaded.map(p => p.id), taskId });
      return fail('COMMIT_FAILED', 'Chưa xác nhận được thao tác. Hãy kiểm tra trạng thái xe trước khi thử lại; ảnh đã tải Drive được giữ để đối soát.', 409);
    }
    const committed = performance.now();
    const timing = { authMs: authenticated - started, precheckMs: uploadClock - authenticated, driveMs: uploadedClock - uploadClock, commitMs: committed - uploadedClock };
    console.info('Drive proof timing', { photoCount: photos.length, totalBytes: photos.reduce((sum, p) => sum + p.size, 0), ...timing });
    return NextResponse.json({ event: result.data, photoCount: uploaded.length, storageProvider: 'google_drive', uploadMs: Date.now() - uploadStarted, timing },
      { headers: { 'Server-Timing': `auth;dur=${timing.authMs.toFixed(1)}, precheck;dur=${timing.precheckMs.toFixed(1)}, drive;dur=${timing.driveMs.toFixed(1)}, commit;dur=${timing.commitMs.toFixed(1)}` } });
  } catch (error) {
    if (error instanceof UnauthenticatedError) return fail('UNAUTHENTICATED', 'Vui lòng đăng nhập lại.', 401);
    console.error('Drive proof upload failed', { reason: error instanceof Error ? error.message : 'unknown' });
    const detail = driveErrorMessage(error);
    return fail(detail.code, detail.message, 502);
  }
}
