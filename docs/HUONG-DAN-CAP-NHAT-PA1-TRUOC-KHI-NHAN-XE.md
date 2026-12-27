# Sửa lộ trình sau rollback và cập nhật phiên bản PA1

Lộ trình trên bản đồ chỉ hiển thị khi task hiện tại đang di chuyển và đúng người đang nhận xe. Sự kiện nhận xe trong lịch sử không đủ để giữ lại lộ trình sau rollback. Bản sửa ứng dụng không cần migration để xóa lộ trình cũ.

Import PA tạo phiên bản mới trong thư viện. Ca đã tạo tiếp tục giữ phiên bản đã áp dụng; import không tự đổi bãi hoặc đích của ca đang vận hành. Màn hình PA hiển thị cả phiên bản trong ca và phiên bản mới nhất.

## Cài phần cập nhật bãi cho xe chưa thực hiện chuyến

1. Trong Supabase SQL Editor, chạy toàn bộ `supabase/migrations/202612270002_pending_baseline_revision.sql`.
2. Chạy `supabase/verification/202612270002_pending_baseline_revision.verify.sql`. Kết quả cần có `status = OK`.
3. Đăng nhập admin, mở Import dữ liệu → Phương án đậu đêm.
4. Chọn **PA1** và đúng **ngày vận doanh** cần cập nhật. Không import lại Bảng tài chỉ để đổi phiên bản PA.
5. Bấm **Đối chiếu trước khi áp dụng**. Kiểm tra tên bãi cũ → mới, trạm, số xe và km hai chiều.
6. Chỉ bấm **Xác nhận áp dụng** khi các thay đổi đúng với file PA. Sau đó kiểm tra lại Bảng tài và bản đồ.

Chạy migration chỉ cập nhật cách xử lý; chưa áp dụng bất kỳ PA nào vào ca.

## Giới hạn để giữ đúng vận hành và công

- Chỉ cập nhật bãi khi chuyển giữa các phiên bản của chính PA1 và tất cả xe tại đầu bến đó chưa thực hiện chuyến. Chuyến nhận nhầm đã hủy không ngăn sửa bãi.
- Nếu có xe đã bắt đầu hoặc hoàn thành chuyến tại đầu bến cần đổi bãi, hệ thống chặn thay đổi đó để giữ lịch sử và bãi trả. Cần kiểm tra từng xe thay vì tự ghi đè.
- PA1 → PA2/PA3 vẫn giữ bãi trả ban đầu; các chức năng phân xe trả bãi/chuyển trạm không thay đổi.
- Chuyến đang đi được điều chuyển giữ nguyên mã chuyến; không cộng thêm chuyến chỉ vì đổi PA. Chuyến hoàn thành và km lịch sử không bị viết lại.
- Đầu bến cũ không có xe trong Bảng tài không chặn áp dụng phiên bản mới. Các lịch sử và mã xe/lịch vẫn được giữ.

## Kiểm thử

Đã kiểm thử riêng API bản đồ, cập nhật realtime và trình duyệt với dữ liệu giả. Đã chạy PostgreSQL tách biệt bằng migration thật để kiểm tra cập nhật PA1 cho xe chưa chạy, chặn đổi bãi sau khi có chuyến, chuyển PA dự phòng, giữ lịch sử và đối chiếu Excel chấm công. Các kiểm thử không áp dụng PA vào ca thực tế.
