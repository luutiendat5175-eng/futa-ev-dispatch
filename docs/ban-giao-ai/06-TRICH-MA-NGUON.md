# Trích mã nguồn từ bản bàn giao

Các đoạn dưới lấy nguyên từ file trong gói `source/`. Chỉ là điểm bắt đầu đọc; cần xem toàn bộ migration và API liên quan. Không phải toàn bộ hệ thống.

## Ngày ca

Nguồn: `src/domain/operating-plans/routing.ts`

```typescript
export type TaskRouting = {
  config_id?: string;
  plan_name?: string;
  plan_version?: number;
  station_name?: string;
  previous_station_name?: string;
  changed_at?: string;
  origin_station_id?: string;
  origin_station_name?: string;
  transfer_station_id?: string;
  transfer_station_name?: string;
  transfer_distance_km?: number;
  travel_minutes?: number;
  outbound_km?: number | null;
  return_km?: number | null;
};

export function currentOperatingDate(now = new Date()) {
  const vietnam = new Date(now.valueOf() + 7 * 3600000);
  if (vietnam.getUTCHours() < 8) vietnam.setUTCDate(vietnam.getUTCDate() - 1);
  return vietnam.toISOString().slice(0, 10);
}
```

## Ngữ cảnh chọn ngày/import

Nguồn: `src/domain/operating-plans/viewContext.ts`

```typescript
import { currentOperatingDate } from './routing';

export function validServiceDate(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
}
export function operatingView(requested?: string | null, now = new Date()) {
  const operatingDate = currentOperatingDate(now), viewDate = requested || operatingDate;
  if (!validServiceDate(viewDate)) throw new Error('Ngày Bảng tài không hợp lệ. Hãy chọn lại ngày.');
  return { operatingDate, viewDate, readOnly: viewDate !== operatingDate };
}
export function displayServiceDate(value: string) { return value.split('-').reverse().join('/'); }
export function importVisibility(serviceDate: string, now = new Date()) {
  const context = operatingView(serviceDate, now);
  return { ...context, viewUrl: `/roster?serviceDate=${encodeURIComponent(serviceDate)}`,
    message: context.readOnly ? `Đã lưu Bảng tài ngày ${displayServiceDate(serviceDate)}. Ca đang vận hành là ${displayServiceDate(context.operatingDate)}; chọn ngày đã nhập để xem dữ liệu.` : `Dữ liệu đã lưu vào ca đang vận hành ${displayServiceDate(serviceDate)}.` };
}
```

## Ma trận quyền

Nguồn: `src/shared/permissions/permissionMatrix.ts`

```typescript
import type { UserRole } from '@/domain/task/taskStateMachine';

export type PermissionAction =
  | 'import_bang_tuyen_sheet' | 'tinh_lct_kiem_tra_loi' | 'xuat_danh_sach_xe'
  | 'xem_toan_bo_map' | 'tao_dieu_phoi_task' | 'cap_nhat_trang_thai_task'
  | 'rollback_trang_thai' | 'chup_anh_doi_soat' | 'xem_lich_su_task'
  | 'xem_xuat_kpi' | 'cham_cong_hom_nay' | 'cham_cong_nhieu_ngay_export'
  | 'cau_hinh_tham_so_lct' | 'quan_tri_nguoi_dung' | 'tao_ca_lam_viec';

const roles: UserRole[] = ['admin', 'dieu_phoi', 'dieu_do', 'lai_xe'];
const MATRIX: Record<PermissionAction, Record<UserRole, boolean>> = {
  import_bang_tuyen_sheet: { admin: true, dieu_phoi: false, dieu_do: true, lai_xe: false },
  tinh_lct_kiem_tra_loi: { admin: true, dieu_phoi: false, dieu_do: true, lai_xe: false },
  // "Toàn bộ" nghĩa là không bị giới hạn theo trạm. Điều phối và lái xe vẫn
  // xem bản đồ, nhưng API chỉ trả về các trạm đã được phân công.
  xuat_danh_sach_xe: { admin: true, dieu_phoi: true, dieu_do: true, lai_xe: false },
  xem_toan_bo_map: { admin: true, dieu_phoi: false, dieu_do: true, lai_xe: false },
  tao_dieu_phoi_task: { admin: true, dieu_phoi: true, dieu_do: false, lai_xe: false },
  // Chỉ lái xe tạo bằng chứng GPS/ảnh và thực hiện giao nhận. Admin có thể
  // rollback để sửa sai, nhưng không được giả thao tác vận hành thay lái xe.
  cap_nhat_trang_thai_task: { admin: false, dieu_phoi: false, dieu_do: false, lai_xe: true },
  // Điều phối được rollback nhưng RPC còn kiểm tra task phải thuộc trạm mà
  // điều phối được phân công. Admin vẫn có thể rollback mọi trạm.
  rollback_trang_thai: { admin: true, dieu_phoi: true, dieu_do: false, lai_xe: false },
  chup_anh_doi_soat: { admin: false, dieu_phoi: false, dieu_do: false, lai_xe: true },
  xem_lich_su_task: { admin: true, dieu_phoi: true, dieu_do: true, lai_xe: true },
  xem_xuat_kpi: { admin: true, dieu_phoi: true, dieu_do: true, lai_xe: true },
  cham_cong_hom_nay: { admin: true, dieu_phoi: true, dieu_do: false, lai_xe: true },
  cham_cong_nhieu_ngay_export: { admin: true, dieu_phoi: true, dieu_do: false, lai_xe: false },
  cau_hinh_tham_so_lct: { admin: true, dieu_phoi: false, dieu_do: false, lai_xe: false },
  quan_tri_nguoi_dung: { admin: true, dieu_phoi: false, dieu_do: false, lai_xe: false },
  tao_ca_lam_viec: { admin: true, dieu_phoi: true, dieu_do: false, lai_xe: false },
};

export const canPerform = (role: UserRole, action: PermissionAction) => MATRIX[action][role];
export const listAllPermissionEntries = () =>
  (Object.keys(MATRIX) as PermissionAction[]).flatMap((action) => roles.map((role) => ({ action, role })));
```

## Chặn nhận ca khác, cho hoàn tất chuyến cũ

Nguồn: `supabase/migrations/202612290001_dated_roster_receipt_guard.sql`

```sql
-- Date selection is read-only outside the operational day. No rows are rewritten.
begin;
create or replace function public.assert_early_photo_access(p_actor_id uuid,p_task_id uuid,p_expected_status public.dispatch_task_status)
returns public.dispatch_tasks language plpgsql security definer set search_path=public as $$
declare task public.dispatch_tasks;
begin
  if not exists(select 1 from profiles where id=p_actor_id and role='lai_xe' and is_active) then raise exception 'TASK_ACTION_FORBIDDEN'; end if;
  perform set_config('request.jwt.claim.sub',p_actor_id::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',p_actor_id,'role','authenticated')::text,true);
  select * into task from dispatch_tasks where id=p_task_id;
  if task.id is null then raise exception 'TASK_NOT_FOUND'; end if;
  if task.status is distinct from p_expected_status then raise exception 'TASK_INVALID_TRANSITION'; end if;
  -- A dated roster preview never authorizes a new physical receipt.
  -- A driver may still finish their own journey from an earlier shift.
  if task.status in('chua_sac','giao_tram_sac','doi_sac') and not exists(
    select 1 from daily_plans where id=task.daily_plan_id
      and service_date=((clock_timestamp() at time zone 'Asia/Ho_Chi_Minh')-interval '8 hours')::date
  ) then raise exception 'TASK_SHIFT_NOT_ACTIVE'; end if;
  if not exists(select 1 from work_sessions where profile_id=p_actor_id and checked_out_at is null) then raise exception 'ATTENDANCE_REQUIRED'; end if;
  if task.status in('giao_tram_sac','doi_sac') or (task.status='chua_sac' and task.assigned_profile_id is null) then
    if not actor_can_access_plan_station(p_actor_id,task.daily_plan_id,task.to_station_id) then raise exception 'TASK_ACTION_FORBIDDEN'; end if;
  elsif task.assigned_profile_id is distinct from p_actor_id then raise exception 'TASK_ACTION_FORBIDDEN'; end if;
  if task.status not in('chua_sac','nhan_xe_dau_ben','giao_tram_sac','doi_sac','nhan_tram_sac','giao_dau_ben') then raise exception 'TASK_INVALID_TRANSITION'; end if;
  if task.task_type='di_chuyen' and task.status in('chua_sac','giao_tram_sac','doi_sac') then
    perform assert_vehicle_receiving_unlocked(task.daily_plan_id,task.vehicle_id);
    if exists(select 1 from dispatch_tasks where id<>p_task_id and assigned_profile_id=p_actor_id
      and status in('nhan_xe_dau_ben','nhan_tram_sac') and task_type='di_chuyen') then raise exception 'EMPLOYEE_ACTIVE_TASK'; end if;
  end if;
  return task;
end $$;
revoke all on function public.assert_early_photo_access(uuid,uuid,public.dispatch_task_status) from public,anon,authenticated;
grant execute on function public.assert_early_photo_access(uuid,uuid,public.dispatch_task_status) to service_role;
notify pgrst,'reload schema';
commit;
```

## Thông báo lỗi

Nguồn: `src/shared/errors/operationError.ts`

```typescript
export function operationError(error: unknown, fallback = 'Thao tác chưa được xác nhận. Hãy kiểm tra lại dữ liệu và thử lại.') {
  const { message = '', code = '' } = (error ?? {}) as { message?: string; code?: string };
  const rules = [
    ['TASK_SHIFT_NOT_ACTIVE', 'Xe thuộc ca khác ngày đang vận hành. Chỉ xem dữ liệu của ca này; quay về ca hiện tại để nhận xe.', 409],
    ['TASK_ROLLBACK_STATION_FORBIDDEN', 'Bạn chỉ được sửa trạng thái xe thuộc trạm được phân công.', 403],
    ['TASK_ROLLBACK_FORBIDDEN', 'Chỉ admin hoặc điều phối đúng trạm được sửa trạng thái xe.', 403],
    ['TASK_STATION_FORBIDDEN', 'Xe không thuộc trạm được phân công. Liên hệ admin kiểm tra phân công trạm.', 403],
    ['TASK_STATION_NOT_ASSIGNED', 'Xe không thuộc trạm được phân công. Liên hệ admin kiểm tra phân công trạm.', 403],
    ['TASK_ACTION_FORBIDDEN', 'Bạn không có quyền thao tác xe này. Kiểm tra vai trò, trạm và lái xe đang nhận.', 403],
    ['TASK_NOT_AVAILABLE', 'Xe đã được người khác nhận hoặc vừa đổi trạng thái. Hãy cập nhật danh sách.', 409],
    ['TASK_INVALID_TARGET_STATUS', 'Không thể đưa xe về trạng thái đã chọn từ bước hiện tại. Hãy kiểm tra lịch sử giao nhận.', 409],
    ['TASK_INVALID_TRANSITION', 'Xe vừa đổi trạng thái hoặc bước được chọn không phù hợp. Hãy cập nhật danh sách.', 409],
    ['TASK_CORRECTION_HAS_COMPLETED_WORK', 'Xe đã có chuyến hoàn thành. Không hủy nhận nhầm; admin cần đối soát chuyến và công trước.', 409],
    ['TASK_CORRECTION_CHANGED', 'Xe vừa thay đổi. Hãy tải lại lịch sử rồi kiểm tra trước khi hủy lượt nhận.', 409],
    ['TASK_CORRECTION_NOTE_REQUIRED', 'Nhập lý do hủy lượt nhận để lưu lịch sử đối soát.', 400],
    ['VEHICLE_USED_BY_ANOTHER_ROUTE', 'Có xe đã được dùng ở tuyến khác trong cùng ca. Kiểm tra biển số và các Bảng tài đã import.', 409],
    ['IMPORT_FORBIDDEN', 'Chỉ admin hoặc điều độ đang hoạt động được import Bảng tài. Hãy đăng nhập lại nếu vừa đổi quyền.', 403],
    ['DAILY_PLAN_LOCKED', 'Bảng tài của ngày này đã khóa. Admin cần kiểm tra ca trước khi import lại.', 409],
    ['ATTENDANCE_CHANGED', 'Phiên chấm công đã thay đổi. Cập nhật danh sách trước khi vào/ra ca.', 409],
    ['ATTENDANCE_PLAN_CHANGED', 'Ngày ca vừa thay đổi tại mốc 8h. Hãy tải lại chấm công trước khi xác nhận.', 409],
    ['ATTENDANCE_REQUEST_MISSING', 'Phiên gửi ảnh chấm công chưa sẵn sàng. Giữ ảnh đã chọn và thử lại.', 409],
    ['ATTENDANCE_FORBIDDEN', 'Tài khoản chưa có quyền chấm công hoặc đã ngừng hoạt động. Liên hệ admin.', 403],
    ['PHOTO_REQUIRED', 'Cần chọn từ 1 đến 5 ảnh trước khi xác nhận.', 400],
    ['PHOTO_NOT_READY', 'Ảnh chưa lưu đủ. Giữ ảnh đã chọn và chờ tải xong rồi thử lại.', 409],
  ] as const;
  const found = rules.find(([key]) => message.includes(key));
  if (found) return { code: found[0], message: found[1], status: found[2] };
  if (['PGRST202', 'PGRST204', 'PGRST205', '42P01', '42703', '42883'].includes(code)) return { code: 'SYSTEM_UPDATE_REQUIRED', message: 'Hệ thống chưa cập nhật đủ cấu trúc dữ liệu. Admin cần kiểm tra bản triển khai và migration.', status: 503 };
  if (code === '42501') return { code: 'FORBIDDEN', message: 'Hệ thống từ chối quyền thao tác. Đăng nhập lại; nếu vẫn lỗi, admin cần kiểm tra quyền DB.', status: 403 };
  if (code === '23505') return { code: 'CONFLICT', message: 'Dữ liệu đã tồn tại hoặc đã được ghi từ yêu cầu trước. Cập nhật danh sách trước khi gửi lại.', status: 409 };
  if (code === '23503') return { code: 'REFERENCE_CHANGED', message: 'Xe, bãi, trạm hoặc ca liên quan đã thay đổi. Hãy tải lại dữ liệu và đối soát.', status: 409 };
  return { code: 'OPERATION_FAILED', message: fallback, status: 503 };
}
```

## Xử lý proxy trả HTML/text

Nguồn: `src/shared/http/readApiJson.ts`

```typescript
/** A proxy timeout/HTML error must never surface as "Unexpected token". */
export async function readApiJson(response: Response) {
  const value = await response.json().catch(() => null);
  if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  const message = response.status === 401 ? 'Phiên đăng nhập đã hết hạn. Hãy đăng nhập lại.'
    : response.status === 403 ? 'Tài khoản chưa có quyền thực hiện thao tác này. Liên hệ admin kiểm tra vai trò và trạm.'
      : response.status === 413 ? 'Dữ liệu gửi lên quá lớn. Hãy giảm số ảnh hoặc số file trong lượt này.'
        : response.status === 429 ? 'Máy chủ đang nhận nhiều yêu cầu. Hãy giữ dữ liệu đã chọn và thử lại sau ít giây.'
          : response.status >= 500 ? 'Chưa nhận được kết quả từ máy chủ. Giữ ảnh/file đã chọn và kiểm tra trạng thái trước khi thử lại.'
            : 'Kết quả trả về chưa hợp lệ. Hãy tải lại danh sách và kiểm tra trước khi thao tác tiếp.';
  throw new Error(message);
}
```
