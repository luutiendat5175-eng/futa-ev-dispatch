# Theo dõi bàn giao tại bãi và tình trạng sạc

Chạy lần lượt `202612170001_vehicle_readiness_and_charging.sql`, `202612170002_automatic_shift_reports.sql` và `202612180001_shift_reports_display_only.sql` sau migration `202612160003`, rồi deploy bản web tương ứng.

## Báo hết ca và xác nhận tại bãi

1. Lái xe buýt đỗ xe rồi gửi Form. Trong nhóm **Chưa nhận**, nền xám là xe chưa có báo hết ca, nền vàng đậm là xe đã có phản hồi khớp biển số và ngày vận doanh.
2. Nếu phát hiện xe sai bãi, điều phối trong phạm vi trạm bấm **Báo sai bãi**. Một phản hồi Form lặp lại vẫn giữ dấu này. Điều phối chọn **Gỡ đánh dấu** sau khi xử lý.
3. Lái xe di dời có thể nhận xe ngay cả khi thiếu phản hồi Form. Dữ liệu báo hết ca chỉ hỗ trợ đối chiếu trên Bảng tài. Bãi hiện trên app là bãi dự kiến theo PA.
4. Khi Google Sheet tạm gián đoạn, có thể dùng Excel hoặc CSV được phép tải. Trong **Bảng tài → Nhập báo hết ca hoặc trạng thái sạc**, chọn **Google Sheet báo hết ca**, đối chiếu rồi bấm **Lưu xe khớp**. File nhận cặp cột **Dấu thời gian** và **BIỂN** của nguồn hiện tại, cũng hỗ trợ **Thời gian thao tác** và **Biển số xe**.

Để chọn phản hồi thuộc một đêm vận hành, bản đầu dùng cửa sổ từ 12:00 ngày trước đến trước 12:00 ngày vận doanh, theo giờ Việt Nam. Ví dụ, báo lúc 23:45 ngày 17/12 thuộc Bảng tài ngày 18/12. Đối chiếu cửa sổ này với mẫu thực tế trong đợt thử.

## Phiên sạc và đường nhập Excel dự phòng

Xuất file từ **Lịch Sử Sạc Xe** trên FUTA EV với khoảng ngày của ca. Bảng nhập cần **Mã phiên sạc**, **Biển số xe**, **Trạm sạc**, **Trạng thái**, **Thời gian bắt đầu**, **Thời gian kết thúc** và **SOC kết thúc** hoặc **SOC hiện tại**. Trong Bảng tài, chọn nguồn **Excel phiên sạc FUTA EV**, điền giờ lấy dữ liệu, đối chiếu rồi lưu. Có thể dùng máy khác xuất file khi máy đồng bộ gặp sự cố.

App ghép biển số và trạm với Bảng tài. Nếu xe đang ở trạm theo luồng điều phối và có dữ liệu đúng phiên, cột **Vị trí hiện tại** hiện % pin và ngày giờ lấy số liệu theo giờ Việt Nam. Phiên đang sạc quá 20 phút sẽ hiện **Dữ liệu sạc cũ**. Nhập lại bản chụp cũ giữ nguyên mốc lấy dữ liệu. Phiên đã kết thúc hiện **Pin cuối phiên**. Bảng tài cũng có mốc build và mã Git của phiên bản app. Migration `202612180002_refresh_roster_on_charging_updates.sql` dùng kênh Realtime sẵn có để Bảng tài tải lại sau khi cập nhật pin.

## Đồng bộ Google Sheet chỉ đọc

1. Bật Google Sheets API trong dự án Google Cloud. Dùng OAuth của tài khoản đang có quyền xem Sheet với phạm vi `https://www.googleapis.com/auth/spreadsheets.readonly` và quyền truy cập ngoại tuyến. Một cách khác là dùng tài khoản dịch vụ có quyền Viewer do chủ Sheet cấp. [Google Sheets API](https://developers.google.com/workspace/sheets/api/reference/rest/v4/spreadsheets.values/batchGet)
2. Đặt các biến Production `SHIFT_SHEET_ID` (đoạn giữa `/d/` và `/edit`), `SHIFT_SHEET_TAB=T65`, `SHIFT_SHEET_TIME_COLUMN=A` (**Dấu thời gian**) và `SHIFT_SHEET_PLATE_COLUMN=B` (**BIỂN**). Với OAuth, đặt `SHIFT_SHEET_CLIENT_ID`, `SHIFT_SHEET_CLIENT_SECRET`, `SHIFT_SHEET_REFRESH_TOKEN`. Với tài khoản dịch vụ, dùng `SHIFT_SHEET_SERVICE_ACCOUNT_EMAIL` và `SHIFT_SHEET_SERVICE_ACCOUNT_KEY`. Đặt `SHIFT_SHEET_SYNC_TOKEN` bằng một chuỗi ngẫu nhiên riêng dài ít nhất 32 ký tự.
3. Sau khi deploy, thử gọi `POST /api/v1/vehicle-signals/sync-shift-sheet` với `Authorization: Bearer <SHIFT_SHEET_SYNC_TOKEN>`. Kiểm tra kết quả `matched`, `saved` và xe thực tế trong Bảng tài. App đọc riêng hai cột đã chọn. Đặt múi giờ Sheet là Việt Nam, vì đồng bộ quy đổi giờ được lưu trong Sheet theo UTC+7.
4. Tạo lịch gọi endpoint mỗi phút (`* * * * *`) bằng Supabase Cron. Lưu khóa gọi trong Vault. [Hướng dẫn Supabase Cron](https://supabase.com/docs/guides/cron/quickstart)

Ví dụ lịch SQL sau khi thêm hai secret `dispatch_shift_sync_url` (URL đầy đủ của endpoint) và `dispatch_shift_sync_token` trong Vault, và bật `pg_net`:

```sql
select cron.schedule('dispatch-shift-sheet-sync', '* * * * *', $$
  select net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name = 'dispatch_shift_sync_url'),
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'dispatch_shift_sync_token')
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 55000
  );
$$);
```
Bảng tài nhận thông báo qua Supabase Realtime khi có thay đổi, rồi tải lại dữ liệu. Khi Realtime gián đoạn, tab đang mở tự làm mới khoảng 3 phút một lần. Đồng bộ đọc theo thứ tự dòng Form được thêm vào Sheet, đọc lại 3.500 dòng gần vị trí đã xử lý để bao phủ đêm vận hành. Giữ nguyên thứ tự phản hồi trong tab nguồn.

## Tự tải Excel từ FUTA EV

Máy Windows dùng hồ sơ Edge riêng tại `%LOCALAPPDATA%\FUTA-EV-Dispatch\charging-browser`. Công cụ dùng nút **Tải xuống** có sẵn trên trang **Lịch Sử Sạc Xe**, lấy ngày hiện tại và thêm ngày hôm trước khi ca qua nửa đêm. File chỉ nằm trong thư mục tải tạm của trình duyệt. Công cụ gửi các cột cần đối chiếu về app và bỏ qua các dòng ngoài đêm vận hành. Xe vắng mặt trong lượt đọc giữ số đo gần nhất.

1. Chạy `npm ci` và dùng Node.js 22 trở lên trên máy chạy ca.
2. Chạy `node scripts/sync-futa-charging.mjs --login`. Đăng nhập bằng tài khoản FUTA EV được phép xuất dữ liệu và đóng cửa sổ Edge khi đã thấy danh sách phiên sạc.
3. Chạy `node scripts/sync-futa-charging.mjs --dry-run` để kiểm tra tải và đọc file trước khi gửi dữ liệu. Có thể truyền đường dẫn file Excel vào cùng lệnh để kiểm tra file đã tải.
4. Đặt cùng một `STATION_READER_TOKEN` ở Vercel Production và `.env.futa-charging.local` trên máy đồng bộ. Khi Vercel đã áp dụng biến, chạy `node --env-file=.env.futa-charging.local scripts/sync-futa-charging.mjs` một lần và kiểm tra số xe khớp. Sau đó chạy `powershell -File scripts/register-futa-charging-job.ps1` để đặt lịch 10 phút. Task chạy trên tài khoản Windows đã đăng nhập. Nếu phiên FUTA EV hết hạn, đăng nhập lại bằng `--login`.

Máy đồng bộ gửi `POST /api/v1/vehicle-signals` với khóa riêng trong header `x-station-reader-token`. Vercel đọc khóa qua biến `STATION_READER_TOKEN`. Dùng khóa này riêng cho luồng dữ liệu sạc. Ngày vận doanh trong yêu cầu phải khớp Bảng tài đêm đang theo dõi.

```json
{
  "serviceDate": "2026-12-18",
  "observedAt": "2026-12-17T19:06:00+07:00",
  "rows": [{
    "plate": "50E85077",
    "station": "An Phú Đông Station",
    "sessionId": "FUTA-DEMO-1",
    "status": "Đang sạc",
    "soc": 68,
    "startedAt": "2026-12-17T18:54:00+07:00"
  }]
}
```
