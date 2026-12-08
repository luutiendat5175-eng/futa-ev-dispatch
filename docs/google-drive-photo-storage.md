# Lưu ảnh Google Drive bằng Gmail OAuth

Ảnh vẫn được chỉ mục trong Supabase. Drive chỉ lưu tệp; không lưu URL công khai trong database.

## Chuẩn bị một lần

1. Tạo một tài khoản Gmail chuyên dụng, không dùng Gmail cá nhân của nhân viên.
2. Tạo Google Cloud project, bật **Google Drive API**, tạo OAuth client loại Web application.
3. Thêm redirect URI của công cụ tạo refresh token và chỉ cấp scope `https://www.googleapis.com/auth/drive.file`.
4. Tạo thư mục gốc `DieuPhoiXe`, chia sẻ thư mục này cho đúng Gmail chuyên dụng và lấy ID thư mục.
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
