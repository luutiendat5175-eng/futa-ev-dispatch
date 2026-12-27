# Phân luồng xe khi chuyển PA và tự tính km còn thiếu

## Đưa bản mới vào sử dụng

1. Các migration quản lý PA `202612220003` và `202612240001` phải đã chạy thành công.
2. Trong SQL Editor của đúng dự án Supabase, chạy **toàn bộ** `supabase/migrations/202612250001_charge_aware_plan_switch.sql` một lần, gồm `begin;` và `commit;`. File không đổi trạng thái xe, không chuyển PA đang dùng và không tính lại lịch sử chuyến.
3. Chạy `supabase/checks/verify_202612250001_charge_aware_switch.sql` bằng một query mới. Kết quả cần có `migration = 202612250001`, `status = OK`.
4. Đăng ký khóa Standard tại https://account.heigit.org/ nếu chưa có. Thêm **ORS_API_KEY** trong Vercel → Project → Settings → Environment Variables, chọn môi trường cần chạy. Đây là biến chỉ dùng ở server, không thêm tiền tố `NEXT_PUBLIC_`. Không gửi khóa vào chat hoặc lưu trong Git.
5. Đưa mã nguồn mới lên GitHub và đợi Vercel deploy. Thêm biến sau khi deploy thì cần redeploy để bản mới nhận biến. Chờ hoàn tất trước khi thử chuyển PA; không chuyển PA trong khoảng giữa chạy SQL và deploy giao diện mới.

Km đã nhập trong PA tiếp tục hoạt động nếu chưa cấu hình khóa tính đường. Các cặp điểm thiếu km chỉ được sử dụng sau khi tính thành công hoặc được bổ sung định mức trong PA.

### Lấy khóa và thêm vào Vercel

1. Mở [HeiGIT Account](https://account.heigit.org/), đăng ký hoặc đăng nhập. Nếu vừa đăng ký, mở email để xác minh tài khoản.
2. Vào **Dashboard**, tìm phần thông tin **API key / Standard**. Tài khoản mới có khóa Standard; mở chi tiết khóa và sao chép đầy đủ giá trị. Nếu giao diện yêu cầu tạo khóa, chọn gói Standard và đặt tên dễ nhận biết, ví dụ `FUTA EV Dispatch`.
3. Mở Vercel → dự án **futa-ev-dispatch** → **Settings → Environment Variables → Add Environment Variable**.
4. Nhập **Name/Key = `ORS_API_KEY`**. Dán khóa vào **Value**, không thêm dấu nháy hoặc khoảng trắng. Chọn **Production**; chỉ chọn thêm **Preview** nếu cũng muốn dùng trên các bản triển khai thử. Nếu có tùy chọn Secret/Sensitive, dùng tùy chọn này.
5. Bấm **Save**. Biến được lấy vào deployment mới. Nếu lưu trước lần push tiếp theo thì bản triển khai do lần push đó tạo ra sẽ nhận biến. Nếu đã deploy rồi mới lưu, mở **Deployments → deployment mới nhất → Redeploy**.
6. Không cần thêm khóa vào Supabase. Không dùng tên `NEXT_PUBLIC_ORS_API_KEY`. Không gửi giá trị khóa vào chat, chụp màn hình lộ khóa hoặc commit khóa vào Git.

Sau deploy, admin chọn PA và ngày vận doanh → **Đối chiếu trước khi áp dụng**. Nếu có cặp điểm thiếu km, bấm **Tính km còn thiếu**, kiểm tra kết quả rồi đối chiếu lại. Thử việc tính cự ly không tự chuyển PA hoặc thay trạng thái xe. Nếu không có cặp điểm thiếu thì nút tính không xuất hiện; hệ thống tiếp tục ưu tiên định mức đã nhập.

Để kiểm tra ORS hoặc chuẩn bị trước khi xe tới trạm: chọn PA đích và ngày vận doanh, bấm **Chuẩn bị km chuyển trạm**. Hệ thống so sánh trạm hiện tại với PA đích, gom các đầu bến trùng cặp trạm thành một yêu cầu, tính phần còn thiếu và hiển thị km/phút. Trạm cũ có thể đang ngừng hoạt động; vẫn dùng được tọa độ của trạm đó làm điểm đi. Nếu xe thực tế còn ở trạm khác với PA đang dùng, cặp trạm thực tế đó cũng được xét. Bước chuẩn bị chỉ ghi bộ nhớ cự ly, không chuyển PA, đổi xe hoặc sửa lịch sử. Nếu đã có định mức PA hoặc cự ly đã tính, hệ thống hiển thị và dùng lại thay vì gọi ORS lần nữa.

Với định mức nhập bằng 0 nhưng bãi và trạm ở hai vị trí tách biệt, admin có thể bấm **Kiểm tra km 0**. Hệ thống tính riêng các chiều đang bằng 0 và hiển thị kết quả ORS; không tự sửa PA. Định mức dương và các dòng cùng vị trí được giữ nguyên. Sau khi đối soát, cập nhật file của đúng PA, bấm kiểm tra và xác nhận để lưu phiên bản mới. Không bấm áp dụng nếu chỉ muốn cập nhật thư viện PA.

Nguồn hướng dẫn: [HeiGIT API](https://api.heigit.org/), [Vercel Environment Variables](https://vercel.com/docs/environment-variables/managing-environment-variables).

## Quyền thao tác

| Vai trò | Được làm |
| --- | --- |
| Admin | Đặt ngưỡng pin và độ mới dữ liệu cho từng ngày vận doanh; chọn xe; tính cự ly thiếu; đối chiếu và xác nhận chuyển PA |
| Điều phối trạm (`dieu_phoi`) | Mở **Phân luồng xe**, chọn trả bãi / chuyển trạm / tự động cho xe tại các trạm được phân công trong ca |
| Điều độ dữ liệu (`dieu_do`) | Tiếp tục quản lý file PA và Bảng tài; không được phân luồng vận hành hoặc đổi ngưỡng pin |
| Lái xe | Tiếp tục nhận/giao xe bằng luồng ảnh hiện tại; không đặt ngưỡng hoặc đổi phân luồng |

Lưu lựa chọn không giả lập việc xe đã di chuyển. **Admin xác nhận áp dụng PA** mới thực hiện điều chỉnh hành trình. Khi cần sửa phân luồng sau khi đã áp dụng, điều phối lưu lại lựa chọn; admin chọn **chính PA đang dùng**, đối chiếu và xác nhận lại. Không cần tạo PA mới.

## Khi trạm bị mất điện

1. Admin chọn đúng **ngày vận doanh** và lưu **Ngưỡng trả bãi (%)**. Mặc định ban đầu của mỗi ca là 100%, dữ liệu pin còn mới trong 20 phút; admin có thể điều chỉnh ngay trong ca.
2. Điều phối mở **Phân luồng xe**, chọn trạm, tìm biển số hoặc chọn nhiều xe. Chọn **Trả về bãi**, **Chuyển trạm theo PA** hoặc **Tự động theo ngưỡng pin**, rồi bấm **Lưu phân luồng**.
3. Xe không được chọn riêng dùng ngưỡng pin. Có thể cho một xe pin thấp trả bãi hoặc một xe đã đủ pin chuyển trạm khi điều phối có lý do vận hành.
4. Admin vào **Import dữ liệu → Phương án đậu đêm**, chọn PA2 và ngày vận doanh, bấm **Đối chiếu trước khi áp dụng**.
5. Kiểm tra tổng xe chuyển đích, số xe tại trạm sẽ trả bãi / chuyển trạm. Mở **Chi tiết xe trả bãi / chuyển trạm** để xem từng biển số, điểm đi/đến và km.
6. Nếu có xe **Cần chọn**, điều phối phải chọn riêng. Nếu thiếu km, bấm **Tính km còn thiếu**, chờ kết quả rồi đối chiếu lại. Mỗi lần tính tối đa bốn cặp điểm để giới hạn thời gian chờ; có thể tiếp tục tính các cặp còn lại.
7. Khi hết mục cần xử lý, admin bấm **Xác nhận áp dụng**. Nếu xe, SOC, ngưỡng hoặc lựa chọn vừa đổi sau đối chiếu, phải đối chiếu lại.
8. Nhân viên kiểm tra đích mới trước khi đi. Xe đã ở trạm cũ vẫn ở đó cho đến khi có người thực sự nhận chuyển trạm.

## Quy tắc pin

- Đủ pin theo ngưỡng: SOC lớn hơn hoặc bằng ngưỡng admin đặt.
- Kết thúc phiên sạc không có nghĩa là đủ pin. Phiên kết thúc với SOC thấp vẫn được phân loại cần chuyển trạm nếu dữ liệu hợp lệ.
- Dữ liệu tự động phải khớp xe, ca, trạm thực tế và lần giao trạm hiện tại; giờ đọc phải còn mới, không nằm trong tương lai quá một phút. Cho phép phiên bắt đầu sớm hơn thao tác giao tối đa năm phút để xử lý chênh lệch thời gian nhập.
- Thiếu SOC, sai trạm, phiên cũ hoặc dữ liệu quá hạn: **Cần chọn**. Không tự coi xe đó đã đủ pin hoặc tự chuyển đi khi admin chưa đối chiếu xong.
- Kết quả đủ pin đã được áp dụng được giữ khi dữ liệu cùng phiên trở nên cũ. Ngưỡng mới cao hơn SOC, SOC mới thấp hơn ngưỡng hoặc một phiên sạc mới sẽ được đánh giá lại. Lựa chọn thủ công được ưu tiên cho đến khi nhân viên nhận xe hoặc điều phối trả lựa chọn về tự động.
- Chọn **Tự động** sẽ bỏ lựa chọn thủ công và yêu cầu đánh giá lại theo dữ liệu đang có.

## Chuyến và cự ly

| Xe | Hành trình / km |
| --- | --- |
| Chưa nhận | Trạm đích theo PA mới; km bãi → trạm theo PA mới |
| Đang đi tới trạm | Giữ mã chuyến, người lái, giờ nhận; đổi đích và km; không tạo thêm chuyến |
| Đã giao trạm, chọn chuyển trạm | Giữ trạm thực tế; chờ **Nhận xe chuyển trạm**. Chuyến bãi → trạm cũ đã hoàn thành được giữ, chuyến chuyển trạm là một chuyến mới thực tế |
| Đã giao trạm, chọn trả bãi | Giữ trạm hiện tại, bãi gốc và km chiều về cũ. Hủy đích điều chuyển còn chờ nếu có; không đổi km theo trạm mới |
| Đang trả / đã trả | Giữ hành trình và km đã ghi nhận |

Km đã nhập trong PA được ưu tiên, kể cả giá trị 0 đã được duyệt. Nếu chưa có km thì mới tra kết quả tính đường từ tọa độ. Kết quả tính không ghi đè file PA gốc hoặc bản PA lịch sử.

Tọa độ phải ở cổng ra/vào thực tế của xe. Từng chiều được tính và lưu riêng. Không dùng khoảng cách đường thẳng hoặc trừ hai cự ly bãi–trạm để suy ra km chuyển trạm. Khi sửa tọa độ, kết quả cũ của cặp đó không được dùng cho tính mới; các chuyến đã ghi nhận vẫn giữ nguyên.

Cự ly tự tính là **định mức đường bộ dự kiến**, không phải số km GPS thực chạy. Hồ sơ định tuyến dùng loại phương tiện bus; chưa bổ sung kích thước/tải trọng riêng B30/B40/B60 hoặc mọi hạn chế theo giờ tại địa phương. Cần đối chiếu lộ trình thực tế khi dùng một cặp điểm mới. Admin có thể nhập định mức đã duyệt trong PA để thay cho kết quả tự tính của các chuyến sau.

Chuyến mới lưu km, nguồn, thông tin định mức/tọa độ đã dùng. Excel chấm công có thêm cột **Nguồn km**. Chuyến cũ chưa có nguồn tiếp tục để trống, không đoán hoặc tính lại.

## Tốc độ và hạn mức

Tính đường chỉ chạy khi admin chuẩn bị cự ly; nhận/giao xe không gọi dịch vụ tính đường. Các xe cùng cặp điểm dùng chung kết quả. Khóa cho mỗi cặp điểm và ngân sách dùng chung ngăn nhiều máy chủ gọi trùng dồn dập. Bản này giới hạn tối đa 1.500 lượt tính/ngày và cách nhau tối thiểu hai giây trên toàn hệ thống. Hạn mức nhà cung cấp vẫn được áp dụng; nếu hết hạn mức hoặc dịch vụ lỗi, hệ thống giữ km đã có và chưa cho áp dụng phần thiếu cự ly.

Nguồn tài liệu: [openrouteservice Directions](https://giscience.github.io/openrouteservice/api-reference/endpoints/directions/requests-and-return-types), [tùy chọn định tuyến](https://giscience.github.io/openrouteservice/api-reference/endpoints/directions/routing-options).

## Bài test sau deploy

Trên ca thử và xe được phép kiểm thử: đặt ngưỡng 95%; chuẩn bị xe 98%, xe 40%, xe chưa có SOC. Xe 98% mặc định trả bãi, xe 40% mặc định chuyển trạm; xe chưa có SOC cần điều phối chọn. Thử chọn riêng xe 40% trả bãi và xe 98% chuyển trạm, đối chiếu rồi áp dụng PA2. Kiểm tra xe trả giữ km cũ, xe chuyển có định mức đúng cặp trạm. Với xe đang đi, đổi PA và giao tại đích mới, Excel chỉ có một chuyến hoàn thành cho hành trình đó.

Kiểm thử tự động dùng PostgreSQL PGlite, API/định tuyến giả lập và trình duyệt cục bộ; chưa phải phép đo đường thực tế với khóa openrouteservice của dự án hoặc tải Vercel production.
