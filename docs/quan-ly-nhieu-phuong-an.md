# Quản lý nhiều phương án và công theo chuyến

## Cập nhật hệ thống

Thực hiện khi tạm ngưng thao tác nhận/giao xe vì migration cần cập nhật cấu trúc và nhóm các phiên bản PA.

1. Vào đúng dự án Supabase đang dùng → **SQL Editor → New query**.
2. Bản đầu dùng migration `202612220003_multiple_operating_plans.sql`. Nếu đã chạy thành công thì **không chạy lại**. Bản gom PA theo số dùng **`supabase/migrations/202612240001_numbered_operating_scenarios.sql`** sau migration đó. Sao chép toàn bộ file mới, gồm `begin;` và `commit;`, rồi bấm **Run một lần**.
3. Khi nhận **Success**, mở query mới và chạy `supabase/checks/verify_202612240001_numbered_scenarios.sql`. File này chỉ đọc dữ liệu. Kết quả phải có `migration = 202612240001`, `status = OK`. Các bản PA dạng tên file cũ được gom vào lịch sử PA1; PA2/PA3 có số trong tên được giữ riêng. Không xóa cấu hình, chuyến, ảnh hoặc sửa ngày đang chạy.
   Nếu PA1 đủ cự ly nhưng còn nháp từ lần import trước khi gom số, chạy `supabase/migrations/202612240002_activate_imported_pa1.sql` hoặc chọn PA1 hiện hành và đặt làm mặc định qua chức năng quản trị. Kiểm tra lại để bảo đảm ca mới lấy đúng PA1 mới nhất đã có hiệu lực. Bản sửa này không đổi PA của các ngày đã có Bảng tài.
4. Nếu có lỗi, giữ nguyên thông báo lỗi và dừng tại bước đó, chưa đưa mã nguồn lên GitHub. Không chạy lại file migration khi đã có kết quả thành công; dùng file kiểm tra để xác minh.
5. Gửi kết quả `OK` để tiếp tục kiểm tra và push mã nguồn lên GitHub cho Vercel triển khai. Không cần thêm biến môi trường cho tính năng này.
6. Sau deploy, mở **Import dữ liệu → Phương án đậu đêm**, tải mẫu Excel mới.

PA cũ, Bảng tài, ảnh và lịch sử được giữ lại. Chuyến cũ không có định mức lịch sử vẫn để trống cự ly. Cần bổ sung cự ly trong PA mới trước khi áp dụng hoặc dùng cho ca mới. Trong khoảng giữa chạy SQL và deploy, tạm ngưng import PA bằng giao diện cũ; chờ bản mới trước khi thử chuyển PA. Các thao tác nhận/giao xe vẫn dùng luồng hiện tại.

## Chuẩn bị phương án

- Sheet **PA đậu đêm** giữ các cột cũ và thêm hai cột cuối **Cự ly bãi → trạm (km)**, **Cự ly trạm → bãi (km)**. Nhập số km thực tế đã được duyệt, có thể khác nhau theo chiều.
- Sheet **Điều chuyển trạm** nằm trong cùng file, nhập **Trạm đi, Trạm đến, Cự ly (km), Thời gian di chuyển (phút)**. Mỗi chiều là một dòng riêng. Cần có định mức cho cặp trạm khi PA làm thay đổi trạm của xe đã đến trạm cũ hoặc đang chuyển trạm.
- Giữ mã tuyến và đầu bến tương ứng giữa các PA. Bãi đậu đêm và bãi trả xe phải giống PA ban đầu.
- Tuyến vòng có hai đầu bến cùng tên được tách A/B theo thứ tự dòng. Khi thêm thủ công, chọn A/B để giữ đúng đầu bến.

PA được đánh số cố định: **PA1 mặc định**, **PA2, PA3… thay thế**. Danh sách chỉ hiện một dòng mỗi PA, kèm phiên bản hiện tại của riêng PA đó; bản cũ vẫn giữ để đối soát lịch sử.

Km của một chuyến bãi → trạm hoặc trạm → bãi lấy trực tiếp từ hai cột km của phiên bản PA đang áp dụng cho chuyến đó. Khi đổi đích một chuyến đang đi sang PA2, hệ thống dùng km trong PA2 và giữ nguyên mã chuyến, không cộng thành hai chuyến. Km không được lấy chéo từ PA1 sang PA2/PA3. Nếu xe đã giao tại trạm cũ rồi mới được nhận chuyển sang trạm mới, đây là cặp điểm đi/đến khác; định mức chuyển trạm lấy ở sheet “Điều chuyển trạm” trong chính file PA đó. Không suy ra km giữa hai trạm bằng cách trừ hai cự ly bãi → trạm.

Khi import, chọn **Cập nhật PA hiện có** hoặc **Thêm PA mới**. Bấm **Kiểm tra file**, xem số đầu bến thêm/sửa/bỏ và các định mức chuyển trạm thay đổi, rồi xác nhận. Cập nhật PA2 chỉ tăng phiên bản PA2, không tạo một PA độc lập khác. File không thay đổi giữ nguyên phiên bản. Nếu người khác vừa cập nhật cùng PA, hệ thống yêu cầu kiểm tra lại.

Để tải dữ liệu, chọn PA trong ô **Phương án**, bấm **Tải dữ liệu PA đã chọn**. File luôn lấy bản hiện tại của PA được chọn, có cự ly và sheet điều chuyển trạm. Các đầu bến vòng A/B được xuất theo thứ tự khóa để import lại đúng.

## Chuyển phương án

Chỉ admin được thực hiện.

1. Chọn phương án và **Ngày vận doanh**.
2. Bấm **Đối chiếu trước khi áp dụng** để xem các đầu bến, trạm thay đổi và số xe liên quan.
3. Bấm **Xác nhận áp dụng**. Nếu có xe vừa thao tác sau lúc đối chiếu, hệ thống yêu cầu đối chiếu lại.
4. Khi cần quay lại PA1, chọn PA1 và thực hiện lại hai bước trên.

PA1 luôn là phương án mặc định cho ca mới. Khi cập nhật PA1 có đủ định mức, ca mới dùng bản PA1 mới nhất đã có hiệu lực; nếu bản mới hiệu lực trong tương lai, ngày trước đó vẫn dùng bản phù hợp. PA thiếu cự ly được lưu nháp và chưa được áp dụng. Ca đã có Bảng tài chỉ chuyển khi admin đối chiếu và xác nhận, kể cả khi vừa cập nhật PA1.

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
