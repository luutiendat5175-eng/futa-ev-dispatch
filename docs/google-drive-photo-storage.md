# Lưu ảnh Google Drive bằng Gmail OAuth

Luồng tải ảnh sớm và xác nhận từ 16/12/2026 được mô tả tại [Hướng dẫn triển khai và kiểm thử](early-photo-rollout.md). Hướng dẫn đó thay thế phần gửi ảnh cùng yêu cầu chuyển trạng thái bên dưới cho giao diện mới; endpoint cũ vẫn giữ để tương thích.

Ảnh vẫn được chỉ mục trong Supabase. Drive chỉ lưu tệp; không lưu URL công khai trong database.

## Chuẩn bị một lần

1. Tạo một tài khoản Gmail chuyên dụng, không dùng Gmail cá nhân của nhân viên.
2. Tạo Google Cloud project, bật **Google Drive API**, tạo OAuth client loại Web application.
3. Thêm redirect URI của công cụ tạo refresh token và chỉ cấp scope `https://www.googleapis.com/auth/drive.file`.
4. Thư mục gốc `DieuPhoiXe` phải được chính OAuth app tạo, hoặc được người dùng cấp cho app qua Google Picker. Với `drive.file`, chỉ tạo tay rồi sao chép ID chưa bảo đảm app có quyền truy cập thư mục.
5. Thiết lập các biến môi trường bên dưới tại Vercel và `.env.local`. Không commit hoặc gửi secret vào chat.

```env
GOOGLE_DRIVE_CLIENT_ID=
GOOGLE_DRIVE_CLIENT_SECRET=
GOOGLE_DRIVE_REFRESH_TOKEN=
GOOGLE_DRIVE_ROOT_FOLDER_ID=
```

## Nguyên tắc vận hành

- Chỉ admin/quản lý được mở file Drive trực tiếp. Các vai trò khác phải qua API đã kiểm tra quyền task.
- Giữ `storage_path` cũ cho đến khi báo cáo đối soát ảnh chuyển thành công khớp 100%.
- Chỉ cập nhật `storage_provider='google_drive'` sau khi file ID, dung lượng và checksum được xác nhận.
- Không xóa bucket Supabase hoặc ảnh cũ tự động.

## Triển khai bản tối ưu 200 KB

1. Chạy `supabase/migrations/202612160001_atomic_drive_task_proof.sql` trên Supabase trước khi triển khai source mới (migration ảnh Drive ngày 08/12 phải có trước).
2. Triển khai source, tải lại trang trên thiết bị nhân viên.
3. Thử nhận/giao/trả xe với 1 ảnh và 5 ảnh. Kiểm tra Drive và `task_event_photos`: `storage_provider=google_drive`, kích thước <= 200000 byte, file ID khớp Drive.
4. Tắt mạng hoặc cấu hình OAuth lỗi khi thử trên môi trường test: giao diện phải giữ ảnh đã chọn và không xác nhận thành công.
5. Kiểm tra tranh chấp: hai thiết bị thao tác cùng xe; chỉ một lần chuyển trạng thái được chấp nhận.

Ảnh mới được nén trước trên thiết bị trong Web Worker khi được hỗ trợ. Server từ chối ảnh quá 200000 byte, mỗi thao tác 1–5 ảnh. Ảnh nhỏ hơn giới hạn được giữ nguyên dung lượng sau nén, không tăng lên đủ 200 KB.

Ảnh task đi qua server sang Drive bằng `multipart/related`, tối đa hai upload song song; không lưu qua Supabase Storage. OAuth token và thư mục được tái sử dụng trong instance server. Khi cold start, cache thư mục trong DB vẫn được dùng.

Ghi trạng thái task, lịch sử và chỉ mục ảnh trong một giao dịch DB. Khi DB từ chối sau khi upload, file Drive vẫn được giữ và ID được ghi vào log để đối soát, không tự xóa ảnh.

Ảnh chấm công cũng áp dụng nén/giới hạn 200 KB, nhưng nơi lưu hiện vẫn là bucket Supabase `attendance-proof`. Không chuyển hoặc nén lại ảnh lịch sử trong đợt này.

Kiểm thử: `node scripts/test-evidence-drive.cjs` (cần Playwright và Edge đã cài), `npx tsc --noEmit`, `npm run build`. Kiểm thử Drive sử dụng API giả lập; cần kiểm thử đầu cuối với OAuth thật sau migration và deploy.

## Kiểm tra và sửa quyền thư mục

Admin vào **Lưu trữ ảnh** (`/admin/photo-storage`) và bấm **Kiểm tra kết nối Drive**. Kiểm tra này đọc thông tin thư mục và quyền ghi bằng OAuth thực tế, không tạo file.

Nếu thư mục tạo tay không truy cập được với scope `drive.file`, admin bấm **Tạo và sử dụng thư mục của ứng dụng** rồi xác nhận. App tạo `DieuPhoiXe-App` trong tài khoản Gmail đã cấp OAuth và lưu ID vào bảng `drive_folders` với key `app-root:<configured root ID>`. Các upload tiếp theo dùng thư mục này; không cần chỉnh env. Thư mục cũ và ảnh cũ giữ nguyên. Màn hình hiển thị link tới thư mục thực sự dùng.

Nếu báo OAuth hết hiệu lực, cần cấp lại refresh token và redeploy. Tạo thư mục mới không sửa được token hết hạn hoặc sai tài khoản.

Mã chẩn đoán OAuth: `DRIVE_TOKEN_INVALID` tương ứng `invalid_grant` (token hết hạn/thu hồi hoặc không thuộc OAuth Client); `DRIVE_CLIENT_INVALID` tương ứng Client ID/Secret bị Google từ chối. Token cấp khi app External ở Testing thường hết hạn sau 7 ngày với scope Drive. Chuyển sang In production trước, rồi cấp token mới bằng chính OAuth Client của app; trong Playground phải bật Use your own OAuth credentials để tránh dùng token của Playground bị thu hồi sau 24 giờ.

Nút Kiểm tra kết nối Drive luôn thử refresh token mới từ Google thay vì dùng access token đang cache, để phát hiện sớm quyền bị thu hồi. Upload bình thường vẫn dùng cache cho tốc độ. Các lỗi xác thực cố định được giữ tối đa 15 giây để tránh hàng loạt yêu cầu lặp lại; nút kiểm tra của admin luôn bỏ qua khoảng chờ này. Không trả token, secret hoặc nội dung phản hồi thô của Google về trình duyệt.

Ảnh chọn trên thẻ task được giữ trong IndexedDB, tách theo người dùng/task/trạng thái. Ảnh được khôi phục khi thẻ hoặc trang được tải lại và chỉ dọn sau khi backend báo thành công. Nếu trình duyệt không cho ghi IndexedDB, giao diện cảnh báo người dùng giữ trang mở. Dữ liệu trình duyệt bị xóa thì không thể khôi phục bản nháp.

Kiểm thử giao diện: chạy server production ở cổng 3100 rồi `node scripts/test-photo-flow.cjs`. Test giả lập API nghiệp vụ và lỗi Drive, kiểm tra thumbnail, realtime refresh, khôi phục sau reload và dọn bản nháp sau xác nhận.

## Tương thích điện thoại và đo tốc độ

Nếu trình duyệt trả PNG khi được yêu cầu WebP, bộ nén kiểm tra MIME thực tế và xuất lại JPEG, vẫn giới hạn cứng 200000 byte. Không chỉ đổi đuôi file. Khi Web Worker không khởi động được, dùng bộ nén canvas dự phòng.

Thêm/bỏ ảnh tái sử dụng ảnh đã nén và GPS của bản nháp hiện tại. Không nén lại toàn bộ danh sách mỗi lần thêm ảnh. ID thư mục gốc được cache trong server tối đa 30 giây; kiểm tra admin luôn đọc lại cấu hình.

Response chuyển trạng thái có `Server-Timing` và các số đo `authMs`, `precheckMs`, `driveMs`, `commitMs`. Log `Drive proof timing` ghi thời gian, số ảnh và tổng byte, không ghi ảnh, token hoặc GPS. Dùng số đo này để xác định điểm nghẽn trên Vercel thực tế; không suy ra tốc độ mạng điện thoại từ kiểm thử giả lập.

Chạy `scripts/test-photo-flow.cjs` với biến môi trường `PHOTO_TEST_NO_WEBP=1` để giả lập trình duyệt không xuất WebP. Test kiểm tra request thực sự gửi JPEG, thêm/bỏ ảnh không nén lại ảnh cũ, và vẫn khôi phục nháp sau tải lại trang.
