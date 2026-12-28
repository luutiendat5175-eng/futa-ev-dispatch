# Kiểm thử, lỗi đã sửa và giới hạn bàn giao

## Nguyên nhân và sửa đổi 29/12

- Đã xác nhận DB có 202 lịch xe/task ngày 29/12. Trước 08h ngày 29/12, ca mặc định vẫn là 28/12 và ngày đó chưa có Bảng tài. Không phải import mất dữ liệu.
- Bảng tài/Cân đối cho chọn ngày; có ngữ cảnh đang xem/ca đang chạy. Import mặc định theo ngày ca và trả liên kết đúng ngày đã nhập. Ngày khác ca chỉ xem; DB chặn nhận mới nhầm ca, vẫn cho chủ chuyến cũ giao/trả xong.
- Phân biệt chưa có bảng, chưa phân công và lọc không có kết quả. Nút quay về ca hiện tại hoạt động cả khi bấm lại cùng ngày.
- Lỗi proxy trả text/HTML không còn bị hiển thị thành `Unexpected token`. Bổ sung thông báo quyền, trạng thái đã đổi, cấu trúc DB chưa cập nhật và kết quả mạng chưa rõ; không đưa lỗi SQL thô cho nhân viên.
- Sửa nút rollback: chỉ báo thành công khi server xác nhận; có bắt lỗi mạng.
- Chặn lái xe tải danh sách xe qua API phụ và xuất toàn bộ lịch sử bằng `all=1`; không chỉ ẩn nút trên màn hình. KPI cá nhân giữ giới hạn hiện hành.
- Đồng bộ Sheet và nhập Form thủ công thống nhất ca mang tên buổi tối; không dùng lại ngày sáng hôm sau. Migration cập nhật hàm, không chuyển/xóa dữ liệu báo cáo lịch sử.

## Các kiểm tra chạy trên máy

| Bộ kiểm thử | Phạm vi |
|---|---|
| `npm run test:audit` | Quyền RPC/RLS/Storage, import, API theo ngày/trạm, dữ liệu vượt 1.000, token cache, workbook và PA có số |
| `npm run test:audit:load` | HTTP + PGlite + Drive giả lập, 20/30/100 người × 1/5 ảnh; mất phản hồi, tranh chấp xe, thao tác treo, retry, hủy/xác nhận đồng thời |
| `node scripts/test-operating-plans.cjs --numbered --charge-dispatch` | PA1→PA2→PA1→PA3, một chuyến khi đổi đích, chuyển trạm vật lý, bãi gốc, km đóng băng, Excel đúng tổng |
| `node scripts/test-employee-password-activation.cjs` | Mã hết hạn/dùng một lần/cấp lại, role, hồ sơ ngừng, hai lượt đổi đồng thời, chuyển đổi mật khẩu cũ có kiểm soát |
| `node scripts/test-mistaken-receiving-api.cjs` | Quyền hủy nhận nhầm, lý do/phiên bản, không xóa công đã hoàn thành, thông báo trạng thái đổi |
| `node scripts/test-roster-date-ui.cjs` | Điện thoại: chọn ngày mới chỉ xem, đổi ngày không giữ hàng cũ, bấm quay về ca nhiều lần, Cân đối cùng ngày |
| `node scripts/test-roster-receive.cjs` | Camera liên tục, xem/bỏ ảnh, chỉ gửi ảnh giữ lại, điều phối khóa/ghi chú, lái xe không sửa quản lý |
| `node scripts/test-photo-flow.cjs` | Điện thoại nhận xe: upload không đổi trạng thái, chưa rõ kết quả giữ khóa/bản nháp, reload/retry dùng cùng ID |
| `node scripts/test-attendance-atomic-ui.cjs` | Ảnh lỗi không mở phiên, retry giữ yêu cầu, GPS một lần lúc vào ca, không đợi GPS khi ra |
| `node scripts/test-map-rollback-ui.cjs` | Rollback xóa đường đang đi, PA mới nhất/bãi gốc, đối chiếu không tự áp dụng |
| `npm run build`, `npx tsc --noEmit` | Kiểu dữ liệu và production build |

Các bài giao diện trỏ server local ở `127.0.0.1:3141` và chặn API bằng dữ liệu giả. Với photo-flow đặt `PHOTO_TEST_RECEIVE=1`, `PHOTO_TEST_MOBILE=1`, `PHOTO_TEST_URL=http://127.0.0.1:3141/dashboard`; roster-receive đặt `ROSTER_TEST_URL=http://127.0.0.1:3141/roster`. Một số bài cũ dùng runtime artifact; muốn tái lập ngoài máy gốc cần cài phụ thuộc trong package-lock và cấu hình `PGLITE_MODULE` tương ứng, không sao chép node_modules.

Kết quả tải giả lập hiện có: số xác nhận = số người, sự kiện ghi nhận = số người, ảnh bằng chứng = số người × số ảnh. Đây là bằng chứng kiểm tra tính toàn vẹn trong điều kiện mô phỏng, không phải số đo Drive/Vercel/Supabase trên Internet. Không lấy P95 local để cam kết 100 người thật đều hoàn tất trong 2–3 giây.

## Kiểm tra trên hệ thống đã triển khai

Release SQL có so fingerprint task/trip trước và sau để tránh thay dữ liệu vận hành. File verify kiểm tra hàm mới, ACL và số lịch xe theo ngày. Sau deploy cần mở Bảng tài ngày đã import, xem mốc bản build và xác nhận dữ liệu hiển thị. Không nhận/giao xe thật chỉ để chứng minh nút hoạt động.

Kết quả chạy release trên DB thật trong đợt này: `OK`, giữ nguyên fingerprint toàn bộ **2.885 task và 76 chuyến**. Xác minh sau migration vẫn có **202 lịch xe ngày 29/12** và 27 lịch xe ngày 27/12. Không chuyển PA hoặc tạo giao nhận trên xe thật để kiểm thử.

## Những giới hạn cần giữ rõ

1. Chưa có kiểm thử xâm nhập độc lập hay phép đo tải 100 người trên cloud thật. Các kiểm tra hiện tại không bảo đảm “không còn mọi lỗ hổng”.
2. Drive OAuth, mạng điện thoại, tốc độ nguồn FUTA EV, quota các nền tảng và máy đồng bộ vẫn có thể làm chậm/gián đoạn. Không có SLA từ tile miễn phí.
3. Chính sách tự dọn ảnh Drive 7 ngày/xóa sớm có admin duyệt chưa được xác nhận triển khai đầy đủ; không mô tả là đã hoàn thiện. Ảnh chấm công còn dùng Supabase Storage.
4. Số đo pin cuối không chứng minh xe vẫn đang sạc hoặc đủ pin; dữ liệu Form không chứng minh xe đúng bãi. Không biến các tín hiệu này thành hành động tự động ngoài quy tắc được duyệt.
5. Lịch sử cũ thiếu km không được tự backfill từ PA mới. Mã kích hoạt mới không có nghĩa mọi mật khẩu chung cũ đã bị tắt; chuyển đổi cần kiểm tra admin trước.
6. Không có AI điều phối hoặc bộ tối ưu công bằng tuyến trong phạm vi bản sửa. LCT là tính toán theo cấu hình hiện tại.

Không bổ sung các chức năng ngoài phạm vi chỉ vì tài liệu này nêu giới hạn. Khi cần cải tiến tiếp, xác định đúng yêu cầu và môi trường kiểm thử trước.
