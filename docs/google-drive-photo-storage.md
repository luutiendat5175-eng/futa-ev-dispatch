# Lưu ảnh Google Drive bằng Gmail OAuth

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
