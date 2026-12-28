# Bản sửa lỗi sau rà soát ngày 28/12/2026

Chỉ sửa lỗi và tối ưu các luồng đã có; không thêm các chức năng mở rộng trong báo cáo đề xuất.

## Các thay đổi

- Thu hồi quyền gọi trực tiếp các hàm DB nội bộ từ tài khoản ẩn danh và nhân viên. Giao nhận vẫn đi qua chuẩn bị ảnh → tải ảnh → xác nhận nguyên tử. Import bảng tài đơn/lô giữ đúng danh tính admin/điều độ.
- Kiểm tra trạm được phân công khi tạo/đọc task; đồng bộ giới hạn này với RLS. Ảnh cũ chỉ đọc theo người chụp, phiên hoặc phạm vi trạm; giữ nguyên file và lịch sử.
- Chấm công chuẩn bị ảnh trước rồi xác nhận phiên cùng metadata trong một giao dịch. Gửi lại dùng cùng mã yêu cầu. Lỗi ảnh không mở/đóng phiên; không ghi trùng khi mất phản hồi.
- GPS chỉ lấy khi vào ca. Giao nhận và ra ca không chờ GPS mới; không ghi tọa độ giả hoặc gắn vị trí cũ thành vị trí hiện tại.
- Các màn hình vận hành dùng cùng ngày ca: trước 8h là ngày hôm trước, từ 8h chuyển sang ca tối của ngày hiện tại. Import ngày tương lai không kích hoạt ca. Chuyến của lái xe chưa kết thúc vẫn hiện kể cả khi chưa có Bảng tài cho ca mới.
- Bảng tài/Cân đối xe dùng bãi giữ trong task khi đã có chuyến, thay vì lấy nhầm bãi của PA mới. Không cập nhật lại chuyến hoặc km đã ghi nhận.
- Danh mục xe và thứ tự QR đọc đủ trang, kiểm thử 1.505 xe. Thứ tự QR lấy trong từng trạm.
- Map lấy sự kiện cuối của từng nhân viên tại DB, không cắt 1.000 sự kiện chung. Thư viện Leaflet lưu cùng ứng dụng; popup escape nội dung nhập/import.
- Map cập nhật theo thay đổi có gộp yêu cầu; lúc không có thay đổi đối soát mỗi 60 giây. Tab ẩn dừng đọc nền. Các máy dùng chung giới hạn một lần tạo cảnh báo mỗi ca/phút tại DB. Quyền vẫn kiểm tra trên từng yêu cầu.
- Gộp yêu cầu GET trùng; cache hồ sơ ngắn theo token, xóa khi đăng xuất/đổi người hoặc thao tác ghi. Giảm chi phí tìm kiếm trong cập nhật realtime và vẽ thẻ ngoài vùng nhìn.
- Lịch sử lọc tại DB theo thời gian, tìm kiếm và phạm vi trạm lịch sử; xuất toàn bộ theo cursor, tránh đọc lại toàn bộ rồi lọc trên server web.
- Vô hiệu các trang chẩn đoán và API dùng schema cũ không có nơi gọi trong ứng dụng. Đổi nhãn “Xóa task ngày” thành “Lưu trữ task ca” để phản ánh đúng hành động.
- Cập nhật Next.js, Zod, SheetJS và thư viện phụ thuộc; giới hạn file, sheet, dòng/cột và payload import. Không đổi thuật toán LCT hoặc quy trình Form/SOC.

## Cập nhật cơ sở dữ liệu

Chạy **một trong hai cách**, không chạy cả hai:

1. SQL Editor: dùng `supabase/releases/20261228_audit_fixes.sql`. File gộp năm migration trong một giao dịch; đối chiếu dấu vân tay toàn bộ task/chuyến trước và sau. Nếu có thay đổi trong lúc chạy, toàn bộ bản cập nhật rollback để kiểm tra lại.
2. Công cụ migration: chạy lần lượt `202612280001` đến `202612280005`.

Sau đó chạy `supabase/verification/20261228_audit_fixes.verify.sql`. Kết quả mong đợi: `status = OK`. Triển khai mã web sau khi DB cập nhật xong. Các tab cũ cần tải lại, đặc biệt màn hình chấm công.

Không cần import lại PA/Bảng tài, không áp dụng PA lên ca thật, không xóa ảnh và không thay km chấm công.

## Kiểm thử

- Build và TypeScript; kiểm tra mã các phần thay đổi.
- `npm run test:audit`: quyền DB với cả grant mặc định giống Supabase; tài khoản ngừng hoạt động/ẩn danh; trạm khác; bằng chứng, chấm công nguyên tử, idempotency; ngày ca 8h; bãi thực tế; 1.505 xe; lịch sử trên 1.000 sự kiện; cache tách tài khoản; import/export PA và Excel.
- `npm run test:audit:load`: 20/30/100 người × 1/5 ảnh, Drive mô phỏng, mất phản hồi, retry, tranh xe, khóa xe, Form chỉ đổi màu.
- Kiểm thử trình duyệt cục bộ với API giả lập: chụp liên tục, xem/xóa ảnh, nhận xe trên điện thoại, chấm công lỗi rồi gửi lại, GPS đầu ca, map sau rollback và đối chiếu PA1/PA2.
- Kiểm thử sổ chuyến PA1 → PA2 → PA1 → PA3: đổi đích một chuyến, bãi trả ban đầu, phân luồng theo pin, km hai chiều và Excel.
- `npm audit`: 0 cảnh báo thư viện đã biết tại lần kiểm tra phát hành.

Kiểm thử tải cục bộ không thay thế phép đo điện thoại–Vercel–Supabase–Drive. Không cam kết 2–3 giây trên mọi mạng từ số đo mô phỏng; cần đo khi nhân viên dùng thực tế. Không chạy tải 100 người hoặc tạo chuyến thử trên ca thật.

## Test nhanh sau triển khai

1. Tải lại trang trên điện thoại. Chọn ảnh cho một xe thử đã được điều phối xác định; ảnh xem trước phải giữ nguyên khi gửi lỗi, chỉ đổi trạng thái khi xác nhận thành công.
2. Kiểm tra chuyến đang đi chỉ hiện cho đúng lái xe; giao/trả xong mới hiện danh sách chọn tiếp. Đối chiếu bãi trong Bảng tài/Cân đối xe với bãi của chuyến.
3. Kiểm tra chấm công: GPS chỉ đầu ca; gửi lại không tăng số phiên/ảnh. Ra ca không yêu cầu lấy lại GPS.
4. Kiểm tra PA bằng chức năng đối chiếu trước; chưa bấm áp dụng nếu chỉ kiểm tra. Số chuyến và km hoàn thành không thay đổi do bản vá này.

Các phần mở rộng về giám sát, quản lý vòng đời Drive, cảnh báo mới, thuật toán LCT mới, AI và thay đổi nền tảng không thuộc bản sửa này.
