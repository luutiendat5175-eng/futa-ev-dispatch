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
