# Quản lý nhiều phương án và công theo chuyến

## Cập nhật hệ thống

Thực hiện khi tạm ngưng thao tác nhận/giao xe vì migration cần cập nhật cấu trúc và chuyển lịch sử vào sổ chuyến.

1. Vào đúng dự án Supabase đang dùng → **SQL Editor → New query**.
2. Mở `supabase/migrations/202612220003_multiple_operating_plans.sql`, sao chép **toàn bộ file**, gồm `begin;` đầu file và `commit;` cuối file. Dán vào query rồi bấm **Run**. Chạy một lần; không chọn chạy riêng từng đoạn. File chạy trong một giao dịch. Migration mã kích hoạt trước đó đã được chạy thì không cần chạy lại.
3. Khi nhận **Success**, mở query mới và chạy toàn bộ `supabase/checks/verify_202612220003_operating_plans.sql`. File này chỉ đọc dữ liệu. Kết quả phải có `migration = 202612220003`, `status = OK`. Cột `legacy_trips_without_distance` có thể lớn hơn 0 vì dữ liệu cũ chưa có định mức.
4. Nếu có lỗi, giữ nguyên thông báo lỗi và dừng tại bước đó, chưa đưa mã nguồn lên GitHub. Không chạy lại file migration khi đã có kết quả thành công; dùng file kiểm tra để xác minh.
5. Gửi kết quả `OK` để tiếp tục kiểm tra và push mã nguồn lên GitHub cho Vercel triển khai. Không cần thêm biến môi trường cho tính năng này.
6. Sau deploy, mở **Import dữ liệu → Phương án đậu đêm**, tải mẫu Excel mới.

PA cũ, Bảng tài, ảnh và lịch sử được giữ lại. Các chuyến cũ được chuyển vào sổ chuyến với cự ly để trống nếu không có định mức lịch sử. Cần bổ sung cự ly trong PA mới để áp dụng hoặc đặt làm mặc định. Trong khoảng giữa chạy SQL và deploy, tiếp tục giữ PA đang hoạt động và chờ bản mới trước khi thử chuyển PA.

## Chuẩn bị phương án

- Sheet **PA đậu đêm** giữ các cột cũ và thêm hai cột cuối **Cự ly bãi → trạm (km)**, **Cự ly trạm → bãi (km)**. Nhập số km thực tế đã được duyệt, có thể khác nhau theo chiều.
- Sheet **Điều chuyển trạm** nằm trong cùng file, nhập **Trạm đi, Trạm đến, Cự ly (km), Thời gian di chuyển (phút)**. Mỗi chiều là một dòng riêng. Cần có định mức cho cặp trạm khi PA làm thay đổi trạm của xe đã đến trạm cũ hoặc đang chuyển trạm.
- Giữ mã tuyến và đầu bến tương ứng giữa các PA. Bãi đậu đêm và bãi trả xe phải giống PA ban đầu.
- Tuyến vòng có hai đầu bến cùng tên được tách A/B theo thứ tự dòng. Khi thêm thủ công, chọn A/B để giữ đúng đầu bến.

Admin hoặc điều độ có thể import nhiều file với tên riêng, ví dụ PA1 bình thường và PA2 An Phú Đông mất điện. Mỗi lần lưu tạo phiên bản riêng trong thư viện. Việc lưu file chưa thay đổi ca đang chạy.

## Chuyển phương án

Chỉ admin được thực hiện.

1. Chọn phương án và **Ngày vận doanh**.
2. Bấm **Đối chiếu trước khi áp dụng** để xem các đầu bến, trạm thay đổi và số xe liên quan.
3. Bấm **Xác nhận áp dụng**. Nếu có xe vừa thao tác sau lúc đối chiếu, hệ thống yêu cầu đối chiếu lại.
4. Khi cần quay lại PA1, chọn PA1 và thực hiện lại hai bước trên.

**Đặt mặc định cho ca mới** chỉ chọn PA dùng khi tạo ngày vận doanh mới. Ca đã có Bảng tài được chuyển bằng thao tác đối chiếu và áp dụng riêng.

## Xử lý xe khi đổi trạm

| Xe đang ở bước nào | Cách xử lý |
| --- | --- |
| Chưa nhận | Đổi trạm đích theo PA mới |
| Đang đi từ bãi về trạm | Đổi đích trên cùng mã chuyến, giữ người lái và giờ bắt đầu, tính một chuyến khi giao |
| Đã giao ở trạm cũ | Giữ vị trí trạm cũ và hiện đích điều chuyển. Lái xe bấm **Nhận xe chuyển trạm**, chụp ảnh rồi giao tại trạm mới |
| Đang chuyển giữa hai trạm | Đổi đích trên cùng chuyến chuyển trạm, tính một lần |
| Đang trả xe về bãi | Giữ chuyến đang trả, trạm xuất phát và bãi gốc |
| Đã trả xe | Giữ lịch sử và công đã ghi nhận |

Lái xe chỉ có một chuyến đang di chuyển. Sau khi giao xe, người đó có thể nhận xe khác; người nhận chiều về có thể khác người thực hiện chiều đi. Ảnh được gắn cùng sự kiện xác nhận trạng thái. Nếu PA đổi trong lúc đang chuẩn bị ảnh, bước chuẩn bị cũ hết hiệu lực; ảnh nháp được giữ để chuẩn bị lại theo PA mới.

Nhân sự thuộc trạm bị điều chuyển được bổ sung quyền tại trạm đích trong phạm vi ca đó. Bãi trả xe vẫn là bãi gốc.

## Ghi nhận và xuất công

- Mỗi lần thực sự nhận và giao kết thúc một hành trình được tính một chuyến. Đổi đích khi đang đi giữ cùng mã chuyến.
- Chuyến hoàn thành lưu riêng nhân viên, xe, điểm đi/đến, thời điểm nhận/giao, PA, phiên bản và km định mức tại thời điểm thực hiện.
- Cự ly khi đổi đích lấy định mức đến trạm mới trong PA. Nếu có quãng đường phát sinh, admin mở **KPI → Chi tiết → Duyệt phát sinh**, nhập phần km điều chỉnh và lý do. Lịch sử duyệt được lưu.
- **Chấm công → Xuất Excel** tải file `.xlsx` gồm **Vào ra ca**, **Sản lượng**, **Chi tiết chuyến**. KPI cũng xuất Excel với hai sheet sản lượng và chi tiết.
- Chuyến chưa giao chưa được cộng công hoàn thành. Km cũ không có định mức được để trống và đếm riêng.
- Lái xe chỉ xem KPI cá nhân của ngày vận doanh hiện tại, không có quyền xuất file.

## Kiểm tra sau khi triển khai

Thử bằng ngày thử nghiệm và xe được phép kiểm thử.

1. Import PA1/PA2 có cùng tuyến, đầu bến và bãi gốc; trạm và km khác nhau.
2. Nhận một xe ở PA1, chuyển PA2 khi xe đang đi, giao trạm. Kiểm tra KPI chỉ cộng một chuyến với trạm mới.
3. Với xe đã giao ở trạm cũ, chuyển PA khác. Kiểm tra xe vẫn ở trạm cũ đến khi được nhận chuyển trạm; người khác có thể nhận chuyến mới.
4. Đang trả xe thì chuyển PA. Kiểm tra bãi trả và công của chuyến đang trả được giữ nguyên.
5. Tải Excel chấm công và đối chiếu tổng chuyến với các dòng hoàn thành.

Kiểm thử cục bộ đã bao gồm chuyển PA nhiều lần, quyền admin, bảo toàn lịch sử, cự ly, đối chiếu hết hạn, nhập lại Bảng tài, ảnh và xác nhận lặp. Kiểm thử 20/30/100 người dùng dùng HTTP cục bộ, PostgreSQL PGlite và Drive giả lập; kết quả không phải phép đo tốc độ Vercel/Google Drive thực tế.
