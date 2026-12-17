# Theo dõi bàn giao tại bãi và tình trạng sạc

Chạy `supabase/migrations/202612170001_vehicle_readiness_and_charging.sql` sau migration `202612160003`, rồi deploy bản web tương ứng. Mỗi kế hoạch mới mặc định ở chế độ theo dõi. Admin có thể bật yêu cầu xác nhận về bãi riêng cho ngày đang mở trên Bảng tài.

## Báo hết ca và xác nhận tại bãi

1. Từ Google Sheets nhận phản hồi, tải Excel hoặc CSV nếu tài khoản có quyền tải. File cần cột **Thời gian thao tác** hoặc **Dấu thời gian** và **Biển số xe**. App chỉ lưu biển số qua mã xe, thời điểm báo và người nhập.
2. Trong **Bảng tài → Nhập báo hết ca hoặc trạng thái sạc**, chọn **Google Sheet báo hết ca**, đối chiếu số xe khớp rồi bấm **Lưu xe khớp**. Kiểm tra các dòng sai thời gian hoặc không tìm thấy biển số.
3. Điều phối đối chiếu xe thực tế với bãi dự kiến được ghi trong PA. Bấm **Xác nhận đã về bãi** hoặc **Báo sai bãi**. Khi cần sửa xác nhận, chọn **Thu hồi xác nhận**. Xe được xác nhận đúng bãi xuất hiện trong bộ lọc **Sẵn sàng nhận**. Một báo cáo mới hơn cho cùng xe yêu cầu xác nhận lại.
4. Thử tại một bãi trước khi admin bật yêu cầu xác nhận. Khi bật, các đường nhận xe tại bãi kiểm tra phía máy chủ cả lúc chuẩn bị và lúc xác nhận nhận xe. Điều phối chỉ thao tác trong phạm vi trạm được phân công.

Để chọn phản hồi thuộc một đêm vận hành, bản đầu dùng cửa sổ từ 12:00 ngày trước đến trước 12:00 ngày vận doanh, theo giờ Việt Nam. Ví dụ, báo lúc 23:45 ngày 17/12 thuộc Bảng tài ngày 18/12. Đối chiếu cửa sổ này với mẫu thực tế trong đợt thử.

## Phiên sạc và đường nhập Excel dự phòng

Xuất file từ **Lịch Sử Sạc Xe** trên FUTA EV với khoảng ngày của ca. Bảng nhập cần **Mã phiên sạc**, **Biển số xe**, **Trạm sạc**, **Trạng thái**, **Thời gian bắt đầu**, **Thời gian kết thúc** và **SOC kết thúc** hoặc **SOC hiện tại**. Trong Bảng tài, chọn nguồn **Excel phiên sạc FUTA EV**, điền giờ lấy dữ liệu, đối chiếu rồi lưu. Có thể dùng máy khác xuất file khi máy đồng bộ gặp sự cố.

App ghép biển số và trạm với Bảng tài. Nếu thấy xe đang ở trạm theo luồng điều phối và có dữ liệu đúng phiên, cột **Vị trí hiện tại** hiện % pin. Độ tươi dựa trên giờ lấy dữ liệu. Phiên đang sạc quá 6 phút sẽ hiện **Dữ liệu sạc cũ**. Nhập lại bản chụp cũ giữ nguyên mốc lấy dữ liệu. Phiên đã kết thúc hiện **Pin cuối phiên**. Số đo từ Excel không có giờ đo riêng nên giao diện ghi **Ghi nhận từ Excel** theo giờ lấy dữ liệu đã chọn.

## Kết nối tự động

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

Khi có quyền đọc Google Sheets bằng tài khoản tích hợp hoặc quyền cấu hình Google Form, có thể bổ sung đồng bộ phản hồi tự động. Với quyền xem hiện tại, dùng file được phép tải. File mẫu thực tế của mỗi nguồn cần được đối chiếu trước khi bật quy tắc nhận xe trong ca.
