# Đặc tả nghiệp vụ FUTA EV Dispatch

## Mục tiêu

Điều phối xe buýt giữa bãi đậu đêm và trạm sạc; biết xe nào có thể đi, đang di chuyển, tại trạm, đang trả hoặc đã trả; đối soát bằng ảnh và tính sản lượng đúng từng chuyến. Quy mô dự kiến khoảng 1.500 xe/ca, thường 20–30 người thao tác đồng thời, tối đa 100 nhân viên. Ưu tiên thao tác rõ ràng, ít bước, phản hồi nhanh và tiết kiệm chi phí. Mục tiêu 2–3 giây cần đo trên hệ thống thật; không coi đây là cam kết đã đạt trong mọi điều kiện.

## Vai trò và phạm vi

Tên `dieu_do` và `dieu_phoi` là hai role riêng, không được gộp khi dựng lại.

| Hành động | Admin | Điều độ `dieu_do` | Điều phối `dieu_phoi` | Lái xe `lai_xe` |
|---|---|---|---|---|
| Quản lý tài khoản, quyền, ngưỡng pin, tham số LCT | Có | Không | Không | Không |
| Import danh mục, PA, Bảng tài | Có | Có | Không | Không |
| Chọn PA áp dụng giữa ca, thay PA mặc định | Có | Không | Không | Không |
| Xem phạm vi nhiều trạm | Toàn bộ | Toàn bộ | Trạm được giao | Trạm được giao |
| Giao nhận xe bằng ảnh | Không giả thao tác lái xe | Không | Không | Có, theo chuyến và phân công |
| Khóa nhận xe, ghi chú, sửa trạng thái | Có | Không | Trong trạm được giao | Không |
| Chọn xe trả bãi/chuyển trạm trong đối soát | Có | Không | Trong phạm vi được giao | Không |
| Xuất danh sách xe | Có | Có | Có theo phạm vi | Không |
| Xem KPI | Có | Có | Theo phạm vi | Cá nhân, ngày ca hiện tại |
| Xuất KPI | Có | Có | Theo phạm vi | Không |
| Chấm công hôm nay | Có | Không | Có | Có |
| Chấm công nhiều ngày/xuất Excel | Có | Không | Có theo phạm vi | Không |
| Xem lịch sử | Có | Có | Theo trạm | Theo phạm vi được phép; không xuất toàn bộ |

Phân công có danh sách trạm thường xuyên và phân công theo từng ca. Không chỉ ẩn nút ở giao diện: API kiểm tra hồ sơ đang hoạt động; SQL kiểm tra actor, trạm, trạng thái; RLS bảo vệ truy cập trực tiếp. Tài khoản thay mật khẩu không được thay role hoặc phân công của mình.

## Ngày ca, ngày xem và giờ thực tế

- Tất cả quy tắc ngày dùng `Asia/Ho_Chi_Minh`.
- Trước 08h, ca đang vận hành là ngày hôm trước. Từ 08h, chuyển sang ngày hôm nay để chuẩn bị ca tối.
- Ca sạc mang tên buổi tối D: từ 20h ngày D đến trước 08h ngày D+1. Lượt chốt 08h đối soát ca vừa kết thúc, không ghi sang ca mới.
- Bảng tài và Cân đối xe cho chọn ngày cũ/mới. Ngày khác ca đang vận hành là chế độ xem. Không tự kích hoạt PA hoặc cho nhận xe mới từ màn hình đó.
- Chuyến còn đang đi từ ca trước vẫn phải hoàn tất bằng chính chuyến đó. Không xóa hoặc đổi ngày để giải phóng lái xe.
- Import thành công phải trả ngày đã lưu và đường dẫn xem ngày đó. Chưa có Bảng tài, chưa phân công trạm và không khớp bộ lọc là ba tình huống khác nhau.
- Giờ xuất bến trong file được giữ theo quy ước nhập đang dùng; không tự cộng thêm ngày chỉ vì dữ liệu sạc qua nửa đêm. `service_date`, thời điểm xuất bến, thời điểm báo Form và thời điểm đo pin là các trường riêng.

## Xe, trạng thái và chuyến

| Trạng thái lưu | Ý nghĩa vận hành |
|---|---|
| `chua_sac` | Chưa nhận xe từ bãi |
| `nhan_xe_dau_ben` | Đang đưa xe về trạm; cũng dùng khi thực hiện chuyến chuyển trạm |
| `giao_tram_sac` / `doi_sac` | Đã giao tại trạm; lái xe chuyến đi đã được giải phóng |
| `nhan_tram_sac` | Đang trả xe về bãi gốc |
| `giao_dau_ben` / `hoan_thanh` | Đã trả/kết thúc luồng; giao diện hiện tại có thể hoàn tất trực tiếp khi trả |
| `qua_han` | Bản task đã được thay thế trong một số luồng nhập/sửa; loại khỏi danh sách vận hành hiện tại |

Một chuyến là một lần di chuyển vật lý có người nhận, điểm đi, điểm đến, thời điểm nhận/giao và định mức km được chụp lại. Bãi → trạm là một chuyến; trạm → bãi là một chuyến khác. Giao tại trạm kết thúc chuyến đi và ghi KPI, không đợi trả cùng xe mới tính.

Một lái xe chỉ có một chuyến đang di chuyển, xét cả các ca. Sau khi giao tại trạm, họ được nhận xe khác ở bãi hoặc xe tại trạm do người khác đưa đến. Khi đang đi, giao diện ưu tiên chỉ hiện xe của họ. Chỉ lái xe đang giữ chuyến mới được giao/trả chuyến đó; không bắt buộc lái xe chiều đi phải thực hiện chiều về.

Trạng thái xe, sự kiện giao nhận, ảnh bằng chứng, chuyến và kết quả xác nhận phải được ghi cùng giao dịch DB. Không đếm sự kiện hoặc ảnh để suy ra số chuyến. Retry không tạo thêm chuyến; rollback/hủy nhận nhầm phải có kiểm soát phiên bản và lý do, không xóa lịch sử công đã hoàn thành.

## Ảnh, chấm công và tính toàn vẹn

Mỗi xác nhận cần 1–5 ảnh, nén trên thiết bị tối đa 200.000 byte/ảnh; hỗ trợ camera chụp liên tục, xem lại và bỏ từng ảnh. Hiển thị thumbnail để nhân viên biết ảnh nào đã chọn. Có dấu thời gian/thông tin đối soát theo bộ xử lý ảnh hiện hành. Không yêu cầu GPS mới mỗi lần chụp.

Luồng ảnh xe: mở một thao tác độc quyền → chọn/nén ảnh → tải sớm lên Google Drive riêng tư → xác nhận bằng các upload ID đã sẵn sàng → DB ghi đồng thời giao nhận và bằng chứng. **Ảnh tải xong chưa đồng nghĩa xe đã nhận/giao.** Khi mất kết nối lúc xác nhận, giữ thao tác và ảnh; kiểm tra lại kết quả bằng cùng ID trước khi gửi mới. Nhân viên không được mở nhiều xe khi một thao tác còn chưa rõ kết quả. Khôi phục bản nháp sau reload bằng IndexedDB; nếu người dùng xóa dữ liệu trình duyệt thì khả năng khôi phục ảnh chưa tải cũng mất.

Ảnh giao nhận xe dùng Google Drive; Supabase giữ file ID/metadata và quyền mở qua server. Ảnh chấm công vẫn dùng Supabase Storage theo luồng riêng. Chấm công chỉ mở/đóng phiên sau khi ảnh đã tồn tại và giao dịch DB thành công. GPS lấy lúc vào ca; ra ca và giao nhận không đợi GPS mới. Không dùng tọa độ cũ để giả vị trí hiện tại.

Chính sách người dùng mong muốn: giữ ảnh 7 ngày, có thể xóa sớm nếu đầy nhưng cần admin xác nhận. Đây là yêu cầu vận hành; cơ chế tự dọn Drive trọn vẹn chưa được xác nhận là đã triển khai. Không để AI tự viết cron xóa ảnh khi chưa được yêu cầu.

## Nhiều phương án và cự ly

PA là một luồng có số ổn định: PA1 mặc định, PA2/PA3 dự phòng. Mỗi luồng có nhiều phiên bản; import phải chọn cập nhật đúng luồng hoặc thêm PA, không biến tên file thành một PA mới vô hạn. Chọn PA thì dùng phiên bản mới nhất của đúng PA; tải dữ liệu cũng phải chọn PA cần tải. Import phiên bản mới không tự thay ca đang chạy.

Admin chọn PA, ngày ca, đối chiếu trước rồi áp dụng. Nếu dữ liệu thay đổi sau đối chiếu phải đối chiếu lại. PA1 xác định bãi trả gốc. PA2 thay trạm sạc, giữ bãi trả theo PA1 của ca; không thay bãi chỉ vì PA2 chứa dữ liệu cũ. Cập nhật bãi gốc chỉ được sửa phần chưa phát sinh hành trình theo quy tắc migration; các chuyến đã đi giữ snapshot.

Khi mất điện:

- Xe chưa nhận: đổi trạm dự kiến theo PA mới.
- Xe đang đi: đổi đích trên cùng trip ID; vẫn tính một chuyến.
- Xe đã giao tại trạm, chưa đủ pin: nếu cần chuyển trạm, mở chuyến chuyển trạm riêng từ vị trí thực tế, có km trạm cũ → trạm mới.
- Xe đủ pin: giữ luồng trả bãi, định mức chiều về được duyệt; không kéo theo PA mới để cộng lại công.
- Xe đang trả/đã trả hoặc chuyến hoàn tất: không viết lại lịch sử.

Admin đặt ngưỡng pin; điều phối được phân luồng từng xe khi cần. Không chọn thủ công thì dùng ngưỡng và dữ liệu đủ mới. Pin thiếu/cũ không được suy ra là đầy từ việc phiên sạc biến mất; phải nêu rõ để người có quyền quyết định.

Km định mức trong file đã duyệt được ưu tiên. Chỉ dùng ORS cho cặp còn thiếu hoặc yêu cầu tính lại rõ ràng; hai chiều tính riêng vì đường một chiều. Tọa độ là đầu vào cho đường bộ, không lấy khoảng cách đường chim bay làm km chấm công. Lưu nguồn, profile, cặp tọa độ và kết quả cache; không gọi ORS lúc lái xe bấm giao/nhận. Km chuyến đã hoàn thành giữ nguyên; điều chỉnh phát sinh có lý do và dấu vết. Km lịch sử thiếu phải để thiếu, không thay bằng 0 hoặc định mức mới.

## Đồng bộ, hiển thị và ưu tiên

Google Form báo hết ca → Google Sheet chỉ đọc → tác vụ server → ghép biển số/ngày Bảng tài. Báo Form chỉ làm màu hàng đậm/nhạt, không khóa nhận xe. Sai bãi do điều phối đánh dấu; Form không chứng minh xe đã ở đúng bãi. Cửa sổ nhận Form cho ca tối D là 12h D đến trước 12h D+1 để bao phủ báo sớm và qua đêm; ca mặc định vẫn chuyển tại 08h. Không dùng lại cửa sổ ngày trước của phiên bản đầu.

FUTA EV chưa có API được cấp: máy Windows được ủy quyền tự tải Excel phiên sạc mỗi 10 phút ban đêm, đọc các cột cần thiết rồi gửi về app; có thể đổi chu kỳ từ 5 phút trở lên. Không vượt đăng nhập, CAPTCHA hoặc quyền chỉ xem/xuất. Nhập Excel thủ công là dự phòng khi máy hoặc phiên đăng nhập lỗi. Chuẩn hóa biển số, nhận timestamp, loại bản quan sát cũ, ghép ca 20h–08h. Khi lượt sau có ít xe hơn, không tự xóa % pin của xe vắng mặt. Xe đang trả/đã trả không hiện % pin; các xe khớp khác có thể hiện dù trạng thái điều phối chưa kịp đổi. Hiển thị % ở Vị trí hiện tại, giờ đồng bộ chỉ một lần ở đầu trang.

LCT hiện dùng giờ xuất bến trừ thời gian sạc/di dời/dự phòng theo cấu hình; thứ tự ưu tiên theo trạm, khác thứ tự tài trong tuyến/đầu bến. Đây chưa phải bộ tối ưu công bằng nguồn xe giữa tuyến. Không mô tả thuật toán hiện tại là AI hoặc tự bảo đảm không hụt xe.

Cảnh báo 1: quá thời gian thao tác, tô đỏ khung/giờ. Cảnh báo 2: nhận sai khung ưu tiên, hiện dashboard; chống ghi lặp do nhiều trình duyệt. Hai cảnh báo không tự chuyển trạng thái xe.

Bản đồ dùng tọa độ danh mục và sự kiện vận hành gần nhất, không theo GPS liên tục. Đường nối trên map là biểu diễn điểm đi–đến; không phải đường xe thực chạy. Khi rollback, chỉ hiện hành trình còn hợp lệ theo trạng thái mới nhất. Danh mục bãi/trạm import là danh sách đầy đủ để thay thế danh mục hiện hành; địa điểm cũ được ngừng dùng khi cần nhưng không xóa tham chiếu lịch sử.
