# FUTA EV Dispatch — bộ bàn giao nghiệp vụ, sử dụng và mã nguồn

Cập nhật: 29/12/2026. Phạm vi: bản sửa chọn ngày Bảng tài, thông báo lỗi, quyền xuất dữ liệu, đồng bộ ngày báo hết ca và kiểm thử hồi quy. Mã commit chính xác được ghi trong `MANIFEST.json` khi tạo gói bàn giao.

Đọc theo thứ tự:

1. [Đặc tả nghiệp vụ và quyền](01-DAC-TA-NGHIEP-VU.md).
2. [Hướng dẫn sử dụng](02-HUONG-DAN-SU-DUNG.md).
3. [Kiến trúc, triển khai và nguồn chuẩn](03-KIEN-TRUC-VA-VAN-HANH.md).
4. [Prompt bàn giao cho AI](04-PROMPT-CHO-AI.md).
5. [Kiểm thử và giới hạn đã biết](05-KIEM-THU-VA-GIOI-HAN.md).
6. `06-TRICH-MA-NGUON.md` trong gói ZIP: các đoạn mã lấy trực tiếp từ phiên bản bàn giao; toàn bộ mã được chọn ở thư mục `source/`.

Gói này không chứa dữ liệu người dùng, file import thực tế, ảnh, khóa JSON, token, `.env.local`, hồ sơ trình duyệt hoặc mật khẩu. Nền tảng mới phải được cấu hình lại bằng tài khoản được chủ hệ thống cấp quyền.

**Nguồn chuẩn:** hành vi đã kiểm thử + API hiện hành + định nghĩa cuối cùng của từng hàm SQL sau toàn bộ migration. Tài liệu cũ có thể nói ngày 18h–6h, coi ngày ca là sáng hôm sau hoặc cho phép API giao nhận cũ. Không dùng các quy ước cũ để xây lại ứng dụng.

Đặc biệt: `src/domain/task/taskStateMachine.ts` còn chứa các hàm tuyến tính từ phiên bản đầu. Kiểu role/status vẫn được dùng, nhưng các hàm `advance`, `rollback`, `assertValidTransition` không đại diện đầy đủ cho luồng hiện tại. Luồng thật có bàn giao riêng từng chiều, đổi lái xe, chuyển trạm và xác nhận ảnh nguyên tử.

Không áp dụng phương án lên ca thật hoặc chạy các tập lệnh xóa/khóa tài khoản chỉ vì chúng tồn tại trong mã nguồn. Các thao tác đó cần đúng mục đích, dữ liệu thử hoặc chỉ đạo cụ thể của người vận hành.
