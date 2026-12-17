# Theo dõi bàn giao tại bãi và tình trạng sạc

Chạy lần lượt `202612170001_vehicle_readiness_and_charging.sql` và `202612170002_automatic_shift_reports.sql` sau migration `202612160003`, rồi deploy bản web tương ứng. Admin có thể bật yêu cầu báo hết ca cho kế hoạch đang mở trong Bảng tài. Sau khi thử nguồn tự động, có thể đặt `SHIFT_SHEET_REQUIRE_REPORT=true` để tự bật yêu cầu ở lần đầu đồng bộ có xe khớp của mỗi kế hoạch. Admin vẫn có thể tắt cho phần còn lại của kế hoạch đó.

## Báo hết ca và xác nhận tại bãi

1. Lái xe buýt đã đỗ xe rồi gửi Form. Phản hồi khớp biển số và ngày vận doanh, có bãi dự kiến theo PA, tự đưa xe vào bộ lọc **Sẵn sàng nhận**. Trước đó, dòng xe chưa nhận hiển thị mờ với nhãn **Chờ báo hết ca**.
2. Nếu phát hiện xe sai bãi, điều phối trong phạm vi trạm bấm **Báo sai bãi**. Một phản hồi Form lặp lại vẫn giữ dấu này. Điều phối chọn **Gỡ đánh dấu** sau khi xử lý.
3. Khi kế hoạch bật yêu cầu báo hết ca, các đường nhận xe tại bãi kiểm tra phía máy chủ cả lúc chuẩn bị và lúc xác nhận nhận xe. Trạng thái bàn giao do Form ghi nhận, bãi hiện trên app là bãi dự kiến theo PA.
4. Khi Google Sheet tạm gián đoạn, có thể dùng Excel hoặc CSV được phép tải. Trong **Bảng tài → Nhập báo hết ca hoặc trạng thái sạc**, chọn **Google Sheet báo hết ca**, đối chiếu rồi bấm **Lưu xe khớp**. File nhận cặp cột **Dấu thời gian** và **BIỂN** của nguồn hiện tại, cũng hỗ trợ **Thời gian thao tác** và **Biển số xe**.

Để chọn phản hồi thuộc một đêm vận hành, bản đầu dùng cửa sổ từ 12:00 ngày trước đến trước 12:00 ngày vận doanh, theo giờ Việt Nam. Ví dụ, báo lúc 23:45 ngày 17/12 thuộc Bảng tài ngày 18/12. Đối chiếu cửa sổ này với mẫu thực tế trong đợt thử.

## Phiên sạc và đường nhập Excel dự phòng

Xuất file từ **Lịch Sử Sạc Xe** trên FUTA EV với khoảng ngày của ca. Bảng nhập cần **Mã phiên sạc**, **Biển số xe**, **Trạm sạc**, **Trạng thái**, **Thời gian bắt đầu**, **Thời gian kết thúc** và **SOC kết thúc** hoặc **SOC hiện tại**. Trong Bảng tài, chọn nguồn **Excel phiên sạc FUTA EV**, điền giờ lấy dữ liệu, đối chiếu rồi lưu. Có thể dùng máy khác xuất file khi máy đồng bộ gặp sự cố.

App ghép biển số và trạm với Bảng tài. Nếu thấy xe đang ở trạm theo luồng điều phối và có dữ liệu đúng phiên, cột **Vị trí hiện tại** hiện % pin. Độ tươi dựa trên giờ lấy dữ liệu. Phiên đang sạc quá 6 phút sẽ hiện **Dữ liệu sạc cũ**. Nhập lại bản chụp cũ giữ nguyên mốc lấy dữ liệu. Phiên đã kết thúc hiện **Pin cuối phiên**. Số đo từ Excel không có giờ đo riêng nên giao diện ghi **Ghi nhận từ Excel** theo giờ lấy dữ liệu đã chọn.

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

## Kết nối máy đọc FUTA EV

Hiện app có điểm nhận dữ liệu của máy đồng bộ. Bộ đọc giao diện và lịch 3 phút cần được thiết lập trên máy nội bộ sau khi xác nhận quyền sử dụng định kỳ với hệ thống FUTA EV và thử cấu trúc bảng thực tế. Mỗi lần chạy gửi các xe/phiên vừa đọc, giữ mốc lấy dữ liệu lúc đọc thành công. Khi trang báo lỗi, hết phiên hoặc đọc thiếu trang, theo dõi lỗi trên máy nội bộ và dùng file nhập dự phòng nếu cần. Các xe vắng mặt trong lượt đọc giữ dữ liệu gần nhất đến khi có bản ghi mới.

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
