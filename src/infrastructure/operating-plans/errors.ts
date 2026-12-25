import { NextResponse } from 'next/server';

export function planErrorResponse(error: unknown) {
  const { message = '', code } = (error ?? {}) as { message?: string; code?: string };
  const known = [
    ['SCENARIO_VERSION_CHANGED', 'PA vừa có phiên bản mới. Hãy tải lại danh sách và kiểm tra file trước khi xác nhận.', 409],
    ['SCENARIO_SELECTION_REQUIRED', 'Hãy tải lại trang và chọn PA cần cập nhật hoặc thêm PA mới.', 409],
    ['SCENARIO_BASELINE_ONLY', 'PA1 là phương án mặc định; PA2, PA3 dùng để thay thế trong ca.', 409],
    ['PLAN_FORBIDDEN', 'Chỉ admin được chuyển phương án.', 403],
    ['PLAN_NOT_FOUND', 'Không tìm thấy phương án.', 404],
    ['PLAN_NOT_EFFECTIVE', 'Phương án chưa có hiệu lực trong ngày vận doanh này.', 409],
    ['PLAN_SHIFT_CLOSED', 'Ca này đã kết thúc, hãy chọn ngày vận doanh đang hoạt động.', 409],
    ['PLAN_PREVIEW_CHANGED', 'Dữ liệu ca vừa thay đổi. Hãy đối chiếu lại trước khi áp dụng.', 409],
    ['PLAN_MISSING_ENDS', 'Phương án thiếu tuyến hoặc đầu bến của ca hiện tại.', 422],
    ['PLAN_DEPOT_CHANGED', 'Bãi trả xe phải trùng bãi đậu đêm ban đầu.', 422],
    ['PLAN_DISTANCE_REQUIRED', 'Cần nhập đủ cự ly chiều đi và chiều về trong phương án.', 422],
    ['PLAN_TRANSFER_DISTANCE_REQUIRED', 'File PA cần định mức trong sheet “Điều chuyển trạm” cho các xe đang ở trạm hoặc đang chuyển trạm.', 422],
    ['PLAN_INACTIVE_LOCATION', 'Phương án sử dụng địa điểm đang ngừng hoạt động.', 422],
    ['TRIP_NOT_ADJUSTABLE', 'Chuyến chưa hoàn thành hoặc chưa có cự ly định mức.', 409],
    ['TRIP_ADJUSTMENT_INVALID', 'Nhập cự ly phát sinh hợp lệ và lý do điều chỉnh.', 422],
  ] as const;
  const match = known.find(([key]) => message.includes(key));
  if (match) return NextResponse.json({ error: { message: match[1], details: message.includes(':') ? [message.split(':').slice(1).join(':').trim()] : [] } }, { status: match[2] });
  if (['PGRST202', '42703', '42P01', 'PGRST204', 'PGRST205'].includes(code ?? '')) return NextResponse.json({ error: { message: 'Cần chạy migration quản lý nhiều phương án trước khi sử dụng.' } }, { status: 503 });
  console.error('Operating plan operation failed', { code });
  return NextResponse.json({ error: { message: 'Chưa lưu được phương án. Hãy kiểm tra dữ liệu trùng và thử lại.' } }, { status: 400 });
}
