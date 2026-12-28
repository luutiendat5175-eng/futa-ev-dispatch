# Hướng dẫn sử dụng và xử lý tình huống

## Chuẩn bị ca — admin/điều độ

1. Kiểm tra danh mục xe, loại xe, bãi/trạm, tọa độ và phân công nhân viên. File danh mục là danh sách đầy đủ; xem kết quả đối soát trước khi thay thế.
2. Import PA vào đúng luồng PA1/PA2/PA3. Chọn cập nhật luồng cũ nếu thay phiên bản. Kiểm tra bãi, trạm, km hai chiều. PA1 là mặc định; chuẩn bị PA dự phòng nhưng chưa áp dụng.
3. Import Bảng tài: chọn **ngày vận doanh**, chọn nhiều file, **Kiểm tra và đối soát**, xử lý xe thiếu/biển số trùng, rồi xác nhận ghi. Không bấm lặp khi đang gửi.
4. Sau thông báo thành công, mở liên kết xem Bảng tài đã nhập hoặc chọn ngày ở Bảng tài/Cân đối xe. Ví dụ trước 08h ngày 29/12, ca đang chạy là 28/12; dữ liệu nhập cho 29/12 vẫn xem được khi chọn 29/12.
5. Ở ngày cũ hoặc ngày tới, màn hình báo **Chỉ xem ca…**. Bấm **Ca đang vận hành** để quay về ca làm việc hiện tại. Việc chọn ngày không đổi ca đang điều phối.

Nếu không thấy dữ liệu, đọc đúng thông báo: chưa có bảng ngày đã chọn → kiểm tra ngày/file; chưa phân công → admin kiểm tra trạm; không khớp bộ lọc → bỏ lọc. Không import lại chỉ vì đang xem nhầm ngày.

## Tài khoản và vào ca

Admin tạo tài khoản/phân vai trò, cấp mã kích hoạt riêng cho từng người. Mã dùng một lần, hiệu lực 24 giờ; cấp lại làm mã cũ mất hiệu lực. Nhân viên dùng mã nhân viên và mã kích hoạt để tự đặt mật khẩu theo hướng dẫn trên màn hình. Không gửi mật khẩu mới cho admin, không dùng chung mã kích hoạt.

Đổi mật khẩu không thay phân quyền. Admin quản lý bằng mã nhân viên, trạng thái tài khoản và trạm được giao. Kiểm thử tài khoản admin dự phòng trước khi thực hiện đợt tắt mật khẩu chung cũ; có script chuyển đổi nhưng không tự chạy đại trà.

Lái xe mở Chấm công, chọn/chụp ảnh vào ca và cho phép GPS đầu ca. Chỉ bắt đầu khi hệ thống xác nhận thành công. Khi ra ca, giao/trả xong xe đang đi rồi chấm công ra theo kiểm tra của hệ thống. Nếu upload ảnh lỗi, giữ ảnh và thử lại; không coi phiên đã mở/đóng khi còn lỗi.

## Lái xe nhận và giao xe

1. Ở Điều phối, chọn xe được phép nhận; hoặc mở BSX ở Bảng tài ngày hiện tại/quét QR.
2. Chụp liên tục 1–5 ảnh hoặc chọn từ thiết bị. Bấm xong để xem lại, bỏ từng ảnh không đạt. Đợi ảnh tối ưu/tải sẵn; đọc đúng nút **Xác nhận nhận xe**.
3. Chỉ di chuyển theo công việc sau khi app xác nhận trạng thái. Upload ảnh riêng chưa phải nhận xe. Nếu có thông báo chưa rõ kết quả, giữ màn hình/ảnh và kiểm tra lại; không chọn xe khác.
4. Khi đang đi, danh sách ưu tiên chỉ hiện xe đang giữ. Giao trạm sạc để kết thúc chiều đi. Sau đó có thể nhận xe khác, kể cả xe do nhân viên khác giao đến.
5. Chiều về: nhận xe tại trạm, chụp ảnh/xác nhận, trả đúng bãi gốc và hoàn tất. Không cần người chiều đi quay lại nhận cùng xe.

Không có Form hết ca vẫn có thể nhận xe nếu đủ các điều kiện nghiệp vụ khác. Hàng xám chỉ hỗ trợ nhận biết, không phải lệnh cấm. Xe bị điều phối khóa thì đọc ghi chú ngắn trên hàng và liên hệ xử lý.

## Theo dõi và cân đối — điều phối

- Điều phối: lọc trạm, xem Di dời/Đậu trạm sạc, theo dõi các cột trạng thái. Quá giờ hiện đỏ; nhận sai ưu tiên có thông báo riêng.
- Bảng tài: chọn ngày, nhiều tuyến/trạm/bãi/trạng thái; xem % pin ở Vị trí hiện tại và mốc cập nhật đầu trang. Màu báo Form chỉ áp dụng cho xe chưa nhận.
- Cân đối xe: chọn ngày và bộ lọc để xem số lượng theo vị trí/bãi gốc; mở nhóm để biết BSX, tuyến, đầu bến. Tránh đếm xe chỉ từ map.
- Khóa xe/ghi chú: mở BSX ở ca hiện tại, chọn khóa và nhập lý do ngắn. Mở khóa sau xử lý. Không khóa đại trà để thay thế phân công trạm.
- Nhận nhầm chưa đi: dùng chức năng hủy nhận nhầm có lý do, kiểm tra phiên bản hiện tại. Xe có công hoàn thành cần admin đối soát trước; không rollback để xóa công thật.

## Đổi PA khi trạm mất điện — admin

1. Thông báo phương án cho nhân viên theo quy trình đơn vị.
2. Mở quản lý PA, chọn đúng ca và PA2 phiên bản mới nhất; bấm đối chiếu trước khi áp dụng.
3. Kiểm tra bãi trả vẫn là PA1 của ca, trạm đích mới, số xe bị ảnh hưởng, km còn thiếu và các chuyến đang đi.
4. Kiểm tra ngưỡng pin; phối hợp điều phối chọn trả bãi hoặc chuyển trạm. Xe thiếu/cũ số đo phải được xem xét, không tự coi là đầy.
5. Xác nhận áp dụng khi đối chiếu hợp lệ. Nếu app báo dữ liệu thay đổi, chạy đối chiếu lại. Không dùng bản xem trước cũ.
6. Kiểm tra xe đang đi giữ một trip, xe đã giao cần chuyển trạm có chuyến/km riêng, xe đang trả giữ nguyên bãi/km. Khi khôi phục điện có thể chọn lại PA1 bằng cùng quy trình.

Không dùng xe thật để thử chuyển trạng thái. Kịch bản thử nên có xe chưa nhận, đang đi, đã giao chưa đủ pin, đủ pin, đang trả và đã hoàn thành; đối soát Excel sau mỗi nhóm.

## Báo hết ca và % pin tự động

Google Sheet: tác vụ server đọc hai cột thời gian và BSX bằng quyền Viewer. Nhân viên không cần mở Sheet hoặc xác nhận lại trên app. Nếu lỗi quyền/tab/cột, admin sửa kết nối; không công khai Sheet để khắc phục tạm.

Máy đồng bộ pin cần đăng nhập Windows, mạng ổn định, không sleep và phiên FUTA EV còn hiệu lực. Từ thư mục dự án:

```powershell
# Đăng nhập bằng hồ sơ trình duyệt riêng; chỉ cần khi mới cài hoặc hết phiên
node scripts/sync-futa-charging.mjs --login

# Thử tải/đọc, chưa ghi dữ liệu
node scripts/sync-futa-charging.mjs --dry-run

# Bật lịch ban đêm, chu kỳ 10 phút và chốt ca 08h
powershell -File scripts/register-futa-charging-job.ps1 -Mode Start -IntervalMinutes 10

# Có thể thay 10 bằng 5, 15 hoặc chu kỳ được cho phép
powershell -File scripts/register-futa-charging-job.ps1 -Mode Status
powershell -File scripts/register-futa-charging-job.ps1 -Mode Stop
```

`Stop` tắt lịch; lượt đang chạy có thể hoàn tất. Không cần tắt giữa ca nếu muốn lượt chốt 08h chạy. Lịch không phải dịch vụ máy chủ; máy tắt/ngủ/đăng xuất hoặc nguồn web đổi giao diện có thể làm gián đoạn. Dự phòng: tải Excel được phép bằng máy khác, nhập ở phần dữ liệu sạc của Bảng tài, điền đúng thời điểm lấy file. Không chỉnh sửa % pin bằng cách thay trạng thái xe.

## KPI, chấm công và tải dữ liệu

Lái xe chỉ xem KPI cá nhân của ca hiện tại, không xuất file. Người có quyền chọn khoảng ngày/phạm vi rồi tải Excel chấm công/sản lượng. Kiểm tra số chuyến, BSX, điểm đi–đến, định mức hai chiều và điều chỉnh. Chuyến đổi đích giữa đường chỉ có một trip ID; các chuyến hoàn tất trước đổi PA giữ km cũ. Ô km chưa xác định cần đối soát, không tự hiểu là 0 km.

Các bản tải danh mục/Excel phải gồm toàn bộ dữ liệu trong phạm vi và bộ lọc, không dừng ở 1.000 dòng. Nếu xóa Bảng tài đã import, phải dùng chức năng xóa của hệ thống và đọc điều kiện/lịch sử liên quan; không xóa trực tiếp DB khi đã có chuyến hoặc bằng chứng.

## Đọc thông báo lỗi

| Thông báo/tình huống | Cách xử lý |
|---|---|
| Chưa có Bảng tài ngày đang chọn | Chọn đúng ngày; kiểm tra kết quả import |
| Chưa được phân công trạm | Admin kiểm tra phân công thường xuyên/theo ca |
| Xe thuộc ca khác đang vận hành | Quay về ca hiện tại; ca khác chỉ xem |
| Còn xe đang di chuyển/thao tác chờ xác nhận | Hoàn tất, đồng bộ hoặc hủy đúng thao tác đó; không nhận thêm xe |
| Xe vừa đổi trạng thái | Tải lại danh sách, xem lái xe giữ chuyến; không bấm liên tục |
| Ảnh chưa sẵn sàng/kết quả máy chủ chưa rõ | Giữ ảnh, kiểm tra kết quả trước khi thử lại |
| Google từ chối kết nối | Admin kiểm tra OAuth, refresh token và thư mục Drive; không chuyển khóa ra trình duyệt |
| Chưa cập nhật đủ cấu trúc dữ liệu | Kiểm tra migration và commit Vercel tương ứng |

Khi báo lỗi, gửi tên màn hình, ngày ca, BSX, giờ thao tác và nội dung thông báo. Không gửi mật khẩu, token hoặc khóa JSON vào nhóm hỗ trợ.
