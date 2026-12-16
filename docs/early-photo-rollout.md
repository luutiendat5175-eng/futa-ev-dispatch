# Tải ảnh sớm và xác nhận trạng thái — 16/12/2026

## Mục tiêu và luồng mới

Tối đa 100 nhân viên, thông thường 20–30 người đồng thời. Mục tiêu cần kiểm chứng trên cloud là P95 từ bấm xác nhận tới nhận kết quả <=3 giây **khi ảnh đã tải xong**. Nếu vừa chọn ảnh rồi bấm ngay, thời gian còn gồm nén, GPS và truyền ảnh; mạng điện thoại/Drive chậm vẫn có thể vượt mục tiêu. Không báo thành công trước khi DB xác nhận.

Không thêm dịch vụ trả phí. Bản này vẫn tiêu thụ request, DB, realtime và tài nguyên Vercel/Google hiện có; không đồng nghĩa hạn mức miễn phí là vô hạn. Ảnh task đi qua Vercel tới Drive, không qua Supabase Storage. Ảnh chấm công vẫn ở Supabase như trước.

1. Chọn/chụp 1–5 ảnh. Giữ nháp gốc trong IndexedDB trên thiết bị; nén <=200000 byte, WebP hoặc JPEG thực tế.
2. Tải ngay sau khi chọn, tối đa 2 yêu cầu upload cùng lúc **trên một trình duyệt**. Thêm ảnh không tải/nén lại ảnh đã có biên nhận. 100 trình duyệt vẫn có thể phát sinh 200 upload đồng thời; đây không phải hàng đợi toàn hệ thống.
3. Máy chủ kiểm tra người dùng, ca làm, quyền trạm, trạng thái và chuyến đang chạy. DB đăng ký ảnh theo người/task/phiên bản. Lưu ID Drive trước khi gửi byte ảnh.
4. Mất phản hồi: gửi lại cùng khóa ảnh để tìm file đã lưu; nếu lease còn hiệu lực thì chỉ hỏi tiến độ. Không tạo ID mới khi chưa rõ upload trước thành công hay chưa. Google hỗ trợ retry ID tạo trước và trả 409 nếu file đã tồn tại: [tài liệu Google](https://developers.google.com/workspace/drive/api/guides/manage-uploads#use_a_pre-generated_id_to_upload_files).
5. Bấm giao/nhận chỉ gửi mã ảnh và mã xác nhận. DB khóa theo người/task; kiểm tra ảnh đã tải, đúng người/task/trạng thái/phiên bản; chuyển trạng thái, ghi sự kiện, liên kết ảnh và đánh dấu mã đã dùng trong cùng giao dịch.
6. Gửi lặp trả lại cùng sự kiện, không nhân đôi chuyến/KPI. Nếu admin đã rollback về trạng thái nguồn, biên nhận cũ bị từ chối để lần mới không báo thành công nhầm. Chỉ dọn nháp sau phản hồi thành công; cập nhật giao diện ngay từ kết quả DB.

Ảnh tải rồi nhưng bỏ chọn/hủy thao tác được giữ trong Drive và `task_photo_uploads`, chưa tính là bằng chứng hoàn tất. Admin xóa bảng tài chưa nhận vẫn giữ registry/file với `original_task_id` để đối soát. Không tự xóa ảnh; dọn dung lượng vẫn cần admin xác nhận. Nếu IndexedDB không hoạt động, app cảnh báo giữ trang mở. Xóa dữ liệu trình duyệt hoặc xóa file trực tiếp trong Drive vẫn có thể làm mất nháp/ảnh.

## Realtime

- Xe đã có đủ metadata trên màn hình được vá trực tiếp theo đợt 80ms, giữ tên trạm/tuyến/biển số; `updated_at` ngăn phản hồi cũ ghi đè.
- Xe mới hoặc đổi liên kết được gom mã và chỉ truy vấn các xe đó, tối đa 100 mã/lần, sau 1–1,7 giây có độ lệch ngẫu nhiên.
- Đổi kế hoạch/kết nối lại tải snapshot. Đối soát toàn bộ mỗi 120–150 giây; trang ẩn dừng các truy vấn này, mở lại đồng bộ.
- Lỗi truy vấn có khoảng lùi tăng dần tối đa 30 giây. API snapshot phân trang ổn định, không dừng ở 1000 task.

## Triển khai

1. Supabase SQL Editor: chạy toàn bộ `supabase/migrations/202612160002_early_photo_upload.sql`, sau migration `202612160001` đã chạy trước đây. SQL không xóa ảnh hay đổi task cũ. Web cũ vẫn hoạt động khi nâng cấp DB.
2. Kiểm tra hàm:

```sql
select to_regprocedure('public.reserve_early_photo(uuid,uuid,public.dispatch_task_status,text,numeric,numeric,numeric)'),
       to_regprocedure('public.commit_early_task_proof(uuid,uuid,uuid,public.dispatch_task_status,public.dispatch_task_status,uuid[])');
```

3. Migration thành công mới push để Vercel build/deploy. Không cần biến môi trường mới; dùng OAuth/root hiện có.
4. Admin kiểm tra Drive ở `/admin/photo-storage`. Thử xe test với 1 và 5 ảnh trên máy tính/điện thoại: chờ “Đã tải … ảnh lên Drive”, bấm giao/nhận, kiểm tra trạng thái và mở ảnh từ lịch sử.
5. Thử mất mạng sau upload, kết nối lại rồi gửi; reload trước khi gửi; bấm lặp; một người nhận hai xe; hai người nhận cùng xe. Phải đủ ảnh, một sự kiện cho mỗi thao tác hợp lệ, không chuyển trạng thái khi thiếu ảnh.
6. Rollback web bằng commit trước nếu cần. Giữ bảng/hàm mới để đối soát, không drop/xóa ảnh. Biên nhận chưa xác nhận không tự biến thành chuyến hoàn tất trên web cũ.

## Kiểm thử cục bộ

`npm run build` thành công. `test-photo-flow.cjs` chạy bản production cục bộ bằng Edge headless, API và WebSocket giả lập: JPEG dự phòng cho điện thoại, thumbnail, thêm/bỏ ảnh, giữ nháp/biên nhận sau reload, gửi lại cùng mã, confirm không upload lại. Đợt 100 thay đổi của xe đã biết qua WebSocket không tải lại danh sách đầy đủ. Đây là một trình duyệt, không phải 100 kết nối cloud.

`test-evidence-drive.cjs --drive-only` kiểm tra code Drive thật với HTTP giả lập: multipart, cache OAuth/thư mục, phục hồi cùng ID khi mất phản hồi, retry 409, chủ sở hữu và không sinh file trùng.

`test-early-proof-load.cjs` gọi HTTP route thật và SQL migration thật trên PostgreSQL trong bộ nhớ (PGlite); xác thực và Drive giả lập. Chạy 20, 30, 100 người, mỗi người 1 hoặc 5 ảnh và 2 confirm đồng thời. Kiểm tra đủ sự kiện/ảnh, chống trùng, xung đột cùng xe/cùng người, ảnh người khác, phiên bản cũ, rollback toàn bộ khi ghi bằng chứng lỗi và giữ ảnh khi admin xóa task chưa nhận.

PGlite có một kết nối thực thi: không chứng minh khóa tranh chấp trên PostgreSQL nhiều kết nối hay tốc độ/hạn mức Supabase Free, Vercel và Google thật. Chưa chạy tải 100 tài khoản cloud vì chưa có môi trường test và bộ tài khoản/task riêng. Không dùng số đo giả lập để cam kết 2–3 giây vận hành.

Kết quả lượt cuối trên máy cục bộ, **chỉ đo confirm sau upload giả lập**:

| Người đồng thời | Ảnh/người | Sự kiện / ảnh ghi nhận | Confirm P95 |
| --- | --- | --- | --- |
| 20 | 5 | 20 / 100 | 192ms |
| 30 | 5 | 30 / 150 | 254ms |
| 100 | 5 | 100 / 500 | 932ms |

Không có sự kiện/ảnh trùng trong các ca này, kể cả mỗi người gửi 2 confirm đồng thời. Các số đo không bao gồm mạng điện thoại hoặc xử lý Google thật.

```powershell
# Dependency chỉ cho test, cài ngoài repo
npm install --prefix "$env:TEMP/futa-proof-runtime" --no-save --package-lock=false @electric-sql/pglite
$env:PGLITE_MODULE = "$env:TEMP/futa-proof-runtime/node_modules/@electric-sql/pglite"
node scripts/test-early-proof-load.cjs
npm run build
# Terminal khác: npm run start -- --port 3101 --hostname 127.0.0.1
$env:PHOTO_TEST_URL = 'http://127.0.0.1:3101/dashboard'
$env:PHOTO_TEST_NO_WEBP = '1'
$env:PHOTO_TEST_RECEIVE = '1'
node scripts/test-photo-flow.cjs
node scripts/test-evidence-drive.cjs --drive-only
```

## Kiểm thử cloud

Dùng Vercel preview nối Supabase test và thư mục Drive test, đủ 100 lái xe riêng, ca mở, quyền trạm đúng và 100 task riêng. Mỗi lượt 20/30/100 cần bộ task mới để đo thao tác mới. Không chạy trên task nhân viên đang vận hành.

Tạo file **không commit** `.env.load-test.json`, access token ngắn hạn của từng người, không dùng service-role:

```json
{
  "environment": "isolated-test-only",
  "baseUrl": "https://your-test-deployment.vercel.app",
  "latitude": 10.8,
  "longitude": 106.7,
  "photos": ["odo1.jpg", "odo2.jpg", "odo3.jpg", "odo4.jpg", "odo5.jpg"],
  "users": [
    {"actorId": "UUID_NHAN_VIEN", "taskId": "UUID_TASK_TEST", "token": "ACCESS_TOKEN", "expectedStatus": "chua_sac", "nextStatus": "nhan_xe_dau_ben"}
  ]
}
```

Điền đủ 20/30/100 `users`. Ảnh JPEG/WebP thật <=200000 byte, đường dẫn tương đối với fixture. Chạy:

```powershell
$env:LOAD_TEST_FIXTURE = 'C:/duong-dan-rieng/.env.load-test.json'
$env:LOAD_TEST_USERS = '20' # Sau đó 30, 100 với bộ task mới
$env:LOAD_TEST_PHOTOS = '5'
node scripts/test-early-proof-cloud.cjs --execute
```

Script kiểm tra danh tính/trạng thái trước upload, tối đa 2 ảnh/người đồng thời; chờ ảnh rồi tạo đợt confirm đồng thời. File `.env.load-test-progress.json` cạnh fixture giữ mã ảnh/xác nhận để chạy lại. Không log token. Giữ file khi retry; dùng thư mục fixture/progress riêng cho mỗi lượt và số ảnh. Không tự tạo/xóa nhân viên, task hoặc ảnh.

Kết quả có upload P95, confirm P50/P95, tổng thời gian, số lỗi. Mục tiêu: confirm P95 <=3000ms, không lỗi/thiếu ảnh/sai trạng thái, retry trả cùng event ID. Script kiểm tra phản hồi API; admin cần đối soát DB/lịch sử và mở ảnh Drive sau mỗi lượt. 100 người x 5 ảnh có thể dùng 100MB/lượt. Script chưa đo 100 WebSocket thật hoặc CPU trình duyệt; mở dashboard trên thiết bị test song song và quan sát độ trễ, reconnect, cuộn/chuyển thẻ.

Theo dõi Vercel `Early proof confirmed`, header `Server-Timing: confirm`, lỗi 429/5xx. Nếu upload chậm nhưng confirm đạt mục tiêu, giữ tải sớm; nếu confirm chậm, đo xác thực/DB/kết nối trước khi mở rộng. Không bỏ điều kiện ảnh đã tải để đạt số giây mong muốn.

Đối soát registry chưa gắn sự kiện (chỉ đọc):

```sql
select state, count(*) as photos, coalesce(sum(bytes),0) as bytes
from public.task_photo_uploads where task_event_id is null group by state;
```
