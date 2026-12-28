export function earlyProofError(message: string, code?: string) {
  if (message.includes('TASK_SHIFT_NOT_ACTIVE')) return { code: 'TASK_SHIFT_NOT_ACTIVE', message: 'Xe thuộc ca khác ngày đang vận hành. Chọn ca hiện tại để nhận xe; ca cũ hoặc ca mới chỉ dùng để xem.', status: 409 };
  if (message.includes('TASK_STATION_FORBIDDEN') || message.includes('TASK_STATION_NOT_ASSIGNED')) return { code: 'FORBIDDEN', message: 'Xe không thuộc trạm được phân công. Liên hệ admin kiểm tra phân công trạm.', status: 403 };
  if (message.includes('PHOTO_REQUIRED')) return { code: 'PHOTO_REQUIRED', message: 'Chọn từ 1 đến 5 ảnh trước khi xác nhận.', status: 400 };
  if (code === 'PGRST202' || code === '42P01' || code === '42883') return { code: 'MIGRATION_REQUIRED', message: 'Hệ thống chưa cập nhật đủ cấu trúc dữ liệu. Admin cần kiểm tra migration của bản đang triển khai.', status: 503 };
  if (message.includes('PHOTO_OPERATION_PENDING')) return { code: 'PHOTO_OPERATION_PENDING', message: 'Bạn còn một xe đang chờ xác nhận. Hãy hoàn tất hoặc hủy bước chuẩn bị của xe đó trước.', status: 409 };
  if (message.includes('PHOTO_OPERATION_CLOSED')) return { code: 'PHOTO_OPERATION_CLOSED', message: 'Bước chuẩn bị này đã đóng. Hãy đồng bộ và chọn lại xe; ảnh cũ vẫn được giữ.', status: 409 };
  if (message.includes('TASK_INVALID_TRANSITION')) return { code: 'STATE_CHANGED', message: 'Xe đã đổi trạng thái trên thiết bị khác. Ảnh được giữ để đối soát; hãy đồng bộ lại danh sách.', status: 409 };
  if (message.includes('TASK_NOT_FOUND')) return { code: 'STATE_CHANGED', message: 'Task không còn trong kế hoạch. Ảnh đã tải vẫn được giữ để đối soát; hãy đồng bộ lại danh sách.', status: 409 };
  if (message.includes('TASK_RECEIVING_LOCKED')) return { code: 'TASK_RECEIVING_LOCKED', message: 'Xe đang khóa nhận. Liên hệ điều phối để kiểm tra.', status: 409 };
  if (message.includes('TASK_TRANSFER_REQUIRED')) return { code: 'STATE_CHANGED', message: 'Xe đã được điều chuyển sang trạm khác. Hãy đồng bộ để nhận chuyến chuyển trạm.', status: 409 };
  if (message.includes('TRIP_DRIVER_MISMATCH')) return { code: 'STATE_CHANGED', message: 'Chuyến này thuộc lái xe khác. Hãy đồng bộ lại danh sách.', status: 409 };
  if (message.includes('EMPLOYEE_ACTIVE_TASK')) return { code: 'EMPLOYEE_ACTIVE_TASK', message: 'Hãy giao/trả xe đang di chuyển trước khi nhận xe khác.', status: 409 };
  if (message.includes('ATTENDANCE_REQUIRED')) return { code: 'ATTENDANCE_REQUIRED', message: 'Bạn cần chấm công vào ca.', status: 403 };
  if (message.includes('TASK_ACTION_FORBIDDEN')) return { code: 'FORBIDDEN', message: 'Bạn không có quyền thao tác xe này.', status: 403 };
  if (message.includes('PHOTO_NOT_READY')) return { code: 'PHOTO_NOT_READY', message: 'Ảnh chưa tải xong hoặc không thuộc thao tác này. Hãy kiểm tra và thử lại.', status: 409 };
  if (message.includes('IDEMPOTENCY_CONFLICT')) return { code: 'IDEMPOTENCY_CONFLICT', message: 'Mã xác nhận đã được dùng với nội dung khác. Hãy đồng bộ trạng thái trước khi thử lại.', status: 409 };
  return { code: 'PROOF_FAILED', message: 'Chưa xác nhận được thao tác. Ảnh đã chọn vẫn được giữ, hãy thử lại.', status: 503 };
}
