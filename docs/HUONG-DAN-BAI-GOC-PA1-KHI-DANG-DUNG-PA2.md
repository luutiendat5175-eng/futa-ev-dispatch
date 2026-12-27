# Cập nhật bãi gốc khi ca đang dùng PA dự phòng

PA1 là nguồn bãi đậu đêm gốc. PA2, PA3 chọn trạm sạc thay thế. Ca đã tạo không tự thay đổi khi import bản PA1 mới.

## Cài đặt

Chạy `supabase/migrations/202612270003_shift_baseline_depots.sql`, sau đó chạy `supabase/verification/202612270003_shift_baseline_depots.verify.sql`. Kết quả cần có `OK`. Migration chỉ cập nhật chức năng, chưa sửa dữ liệu ca hay lịch sử chuyến.

## Thao tác của admin

1. Mở Import dữ liệu → Phương án đậu đêm và chọn đúng ngày vận doanh.
2. Bấm **Đối chiếu bãi gốc từ PA1 mới nhất**, kể cả khi ca đang dùng PA2.
3. Kiểm tra bãi cũ → mới. Trạm sạc đang áp dụng được giữ nguyên.
4. Nếu thiếu cự ly cho cặp bãi mới – trạm đang dùng, bấm **Tính km còn thiếu**, sau đó đối chiếu lại. Có thể cần bấm nhiều lượt nếu quá bốn cặp.
5. Bấm **Xác nhận áp dụng**. Các lần chuyển PA sau sẽ giữ bãi gốc này.

Đây là thao tác riêng với đổi trạm sạc. Không cần chuyển về PA1 hoặc import lại Bảng tài để cập nhật bãi.

## Cách giữ đúng km và lịch sử

- Xe đã bắt đầu hoặc hoàn thành chuyến giữ bãi và định mức đã ghi nhận; danh sách xe giữ bãi cũ được hiển thị trong đối chiếu. Các xe chưa thực hiện chuyến tại cùng đầu bến vẫn cập nhật bãi mới. Chuyến nhận nhầm đã hủy được giữ làm bằng chứng.
- Giữ nguyên task, trạng thái, đích trạm hiện tại và toàn bộ bản ghi chuyến khi cập nhật bãi gốc.
- Dùng định mức PA đang chọn khi đúng cặp bãi – trạm. Nếu bãi của PA dự phòng đã cũ, dùng định mức PA1 khi trùng cặp điểm; các cặp còn thiếu lấy kết quả ORS hai chiều theo tọa độ hiện tại.
- Không dùng km của bãi cũ cho bãi mới. Chưa có đủ hai chiều thì chặn xác nhận.
- Khi đổi trạm cho xe đang đi, giữ nguyên mã chuyến và bãi thực tế của xe đó; cự ly được tính theo đúng cặp bãi thực tế – trạm mới. Nếu trạm không đổi, chuyến đang đi giữ định mức đã nhận. Chuyến đã hoàn thành và các điều chỉnh km đã duyệt không bị viết lại.
- Lưu nguồn PA1, các thay đổi bãi và phiên bản ca trong nhật ký để đối soát.

Các bản PA trong thư viện vẫn giữ dữ liệu file gốc. Khi áp dụng vào ca đã cập nhật bãi gốc, phần trạm lấy từ PA được chọn, phần bãi trả lấy từ bãi gốc của ca.
