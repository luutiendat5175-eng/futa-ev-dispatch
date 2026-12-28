# Kiến trúc, mã nguồn và triển khai

## Nền tảng thực tế

| Thành phần | Lựa chọn hiện tại | Trách nhiệm |
|---|---|---|
| Web | Next.js 16.5.3 App Router, React 19.2.4, TypeScript | Giao diện điện thoại/máy tính, API Route Handler |
| DB/đăng nhập | Supabase Postgres, Auth, RLS | Trạng thái giao dịch, phân quyền, lịch sử, phiên đăng nhập |
| Cập nhật màn hình | Supabase Realtime + đọc bù có chu kỳ | Giảm reload, đối chiếu khi mất kết nối |
| Ảnh xe | Google Drive API qua server, OAuth Gmail chuyên dụng | File riêng tư, metadata ở Postgres |
| Ảnh chấm công | Supabase Storage riêng | Bằng chứng mở/đóng phiên nguyên tử |
| Excel | SheetJS 0.20.3 từ nguồn phân phối chính thức | Đọc mẫu PA/Bảng tài, xuất XLSX |
| Bản đồ | Leaflet 1.9.4 được phục vụ trong dự án, tile OSM | Điểm bãi/trạm, hành trình theo sự kiện |
| Km | openrouteservice, cache trong DB | Tính đường bộ hai chiều cho cặp thiếu |
| Báo hết ca | Google Sheets API chỉ đọc, Supabase Cron/pg_net | Đồng bộ thời gian + biển số |
| Pin | Playwright/Edge trên máy Windows, Excel | Tải báo cáo được phép, đồng bộ ca đêm |
| Triển khai | GitHub → Vercel, migration Supabase riêng | Mã ứng dụng và DB có quy trình phát hành riêng |
| Kiểm thử | PGlite, Playwright, GitHub Actions | Giao dịch/quyền/API/giao diện/tải giả lập |

Dùng `package-lock.json` và `npm ci` để tái lập. Máy chạy script TypeScript trực tiếp cần Node 22 trở lên theo hướng dẫn đồng bộ. Trước khi sửa Next, đọc tài liệu đi kèm `node_modules/next/dist/docs/`; không suy luận theo phiên bản Next cũ.

## Dữ liệu chính

| Nhóm bảng | Vai trò và điều không được phá |
|---|---|
| `profiles`, phân công trạm | Role, MSNV, đang hoạt động, phạm vi thường xuyên/theo ca |
| `depots`, `charging_stations`, `vehicles` | ID ổn định; ngừng dùng thay vì phá tham chiếu lịch sử |
| `operating_scenarios`, `overnight_plan_configs`, `overnight_plan_config_ends` | Luồng PA có số, các bản sửa, cự ly và đầu bến |
| `daily_plans`, `plan_route_ends`, `daily_vehicle_schedules` | Snapshot theo ngày ca; import ngày mới không tự chọn ca đó |
| `dispatch_tasks`, `task_events` | Trạng thái vận hành hiện tại và dấu vết thay đổi |
| `dispatch_trips` và bảng điều chỉnh liên quan | Sổ chuyến dùng tính công; điểm/km được chụp theo chuyến |
| `task_photo_operations`, `task_photo_uploads`, `task_proof_commits`, bảng evidence | Thao tác ảnh độc quyền, file đã sẵn sàng, kết quả retry |
| `work_sessions`, `attendance_requests` | Phiên chấm công và yêu cầu ảnh/ghi phiên nguyên tử |
| `vehicle_shift_reports`, `vehicle_depot_checks` | Form hỗ trợ hiển thị, đối soát sai bãi; không khóa nhận |
| `vehicle_charging_observations` | Số đo pin gần nhất có nguồn/thời điểm/phiên |
| `vehicle_shift_sheet_progress`, `vehicle_shift_feed_updates` | Con trỏ đọc Sheet và tín hiệu làm mới gọn |

Tên/cột chính xác xem migrations; bảng trên là bản đồ khái niệm, không phải DDL thay thế. Một số bảng được thêm/đổi qua nhiều migration.

```mermaid
flowchart LR
  U[Điện thoại / web] -->|Token Supabase| A[Next API]
  A -->|Kiểm tra role / phạm vi| P[Postgres RPC giao dịch]
  A -->|Ảnh nén tải sớm| D[Drive riêng tư]
  P --> E[Task + event + trip + metadata]
  E --> R[Realtime / đọc bù]
  R --> U
  S[Sheet chỉ đọc] --> A
  W[Máy Windows tải Excel FUTA EV] --> A
```

## Điểm bắt đầu khi đọc mã

| Nhu cầu | File/nhóm file nguồn |
|---|---|
| Quyền | `src/shared/permissions/permissionMatrix.ts`, `getCurrentUserContext.ts`, `stationAccess.ts`, migration bảo vệ RPC/RLS 20261228 |
| Ngày ca/ngày xem | `src/domain/operating-plans/routing.ts`, `viewContext.ts`, `currentPlan.ts`, API dashboard/roster |
| Giao diện giao nhận | `TaskProofAction.tsx`, `RosterVehicleDialog.tsx`, `usePhotoOperation.ts`, `useEarlyPhotoUpload.ts` |
| Ghi giao nhận | API `photo-operation`, `tasks/[taskId]/photos`, `confirm`; SQL 202612160003, 202612220003, 202612250001 và các bản sửa sau |
| PA và chuyển trạm | `PlanManagement.tsx`, API `operating-plans`, `operating-plans/dispatch`, SQL numbered/charge-aware/baseline |
| Đường bộ/km | `src/infrastructure/operating-plans/roadDistance.ts`, API trips/distance và RPC sổ chuyến |
| Ảnh | `src/infrastructure/google-drive/server.ts`, `src/features/evidence/` |
| Bảng tài/Cân đối | `DutyRosterBoard.tsx`, API dashboard/roster, `viewContext.ts` |
| Form/pin | `observations.ts`, `data.ts`, `googleSheets.ts`, API vehicle-signals, `scripts/sync-futa-charging.mjs` |
| Chấm công/KPI/Excel | API attendance, attendance/export, kpi/export; `src/infrastructure/operating-plans/tripWorkbook.ts`, `src/shared/spreadsheets/downloadWorkbook.ts` |
| Lỗi dễ hiểu | `readApiJson.ts`, `operationError.ts`, `earlyProofErrors.ts` |
| Map | API map/yard, map/tiles; component Leaflet trong features; SQL projection map mới nhất |

Không gọi API `claim`, `state`, `transition` đời cũ để né ảnh. Bản bảo vệ hiện hành trả lỗi/không hỗ trợ các đường ghi cũ. Với hàm `SECURITY DEFINER`, phải xem ACL sau migration cuối; tên hàm có tồn tại không có nghĩa trình duyệt được quyền gọi.

## Cấu hình môi trường — chỉ tên, không có giá trị bí mật

Cơ bản: `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`. Chỉ hai biến `NEXT_PUBLIC_…` cơ bản được đưa vào client. Service role chỉ dùng server và bỏ qua RLS, vì vậy mỗi API dùng nó phải tự kiểm tra quyền/phạm vi. [Supabase RLS](https://supabase.com/docs/guides/database/postgres/row-level-security)

Drive: `GOOGLE_DRIVE_CLIENT_ID`, `GOOGLE_DRIVE_CLIENT_SECRET`, `GOOGLE_DRIVE_REFRESH_TOKEN`, `GOOGLE_DRIVE_ROOT_FOLDER_ID`. Dùng OAuth của Gmail chuyên dụng; thư mục thuộc đúng tài khoản và có quyền ứng dụng. Không phát access token/refresh token cho điện thoại. Ưu tiên scope `drive.file` theo luồng hiện tại; quyền này không mặc nhiên cho ứng dụng đọc mọi file tồn tại sẵn. Token ở chế độ Testing có thể cần cấp lại theo chính sách OAuth; kiểm tra trạng thái publish/cấu hình trước khi quy lỗi upload cho DB. [Drive scopes](https://developers.google.com/workspace/drive/api/guides/api-specific-auth), [OAuth](https://developers.google.com/identity/protocols/oauth2)

Km: `ORS_API_KEY` ở Vercel/server. Không nhúng vào JavaScript gửi về máy người dùng.

Sheet: `SHIFT_SHEET_ID`, `SHIFT_SHEET_TAB`, `SHIFT_SHEET_TIME_COLUMN`, `SHIFT_SHEET_PLATE_COLUMN`, `SHIFT_SHEET_SYNC_TOKEN`; chọn một cách cấp quyền: `SHIFT_SHEET_SERVICE_ACCOUNT_EMAIL` + `SHIFT_SHEET_SERVICE_ACCOUNT_KEY`, hoặc `SHIFT_SHEET_CLIENT_ID` + `SHIFT_SHEET_CLIENT_SECRET` + `SHIFT_SHEET_REFRESH_TOKEN`. Chủ Sheet cấp Viewer; không yêu cầu Editor chỉ để đọc.

Đồng bộ pin: `STATION_READER_TOKEN` riêng, dài tối thiểu 32 ký tự, cùng giá trị ở Vercel và `.env.futa-charging.local` trên máy được giao. Có thể cấu hình `FUTA_CHARGING_BROWSER_PROFILE`, `FUTA_CHARGING_BROWSER_CHANNEL`, `FUTA_CHARGING_LOG` trên máy đó. Không commit hồ sơ trình duyệt hoặc file cấu hình.

## Hiệu năng và an toàn thao tác

Tải ảnh sớm để nút xác nhận chủ yếu chờ DB; nén và xem lại trên thiết bị. Tái sử dụng token/kết quả đọc ngắn hạn, xóa cache đúng lúc logout/đổi quyền; không cache kết quả ghi nhạy cảm như một GET thông thường. Realtime gộp cập nhật, đọc bù khi tab hoạt động trở lại, tránh 100 máy cùng tải toàn bộ ảnh/tasks mỗi giây. Map dùng projection sự kiện cuối thay vì lịch sử toàn bộ. Danh sách dài đọc đủ trang; lịch sử dùng bộ lọc DB và keyset để không bỏ/trùng dòng.

Khi request timeout, không biết server đã ghi hay chưa: giữ ID yêu cầu, tra kết quả, gửi lại cùng nội dung/ID. Chỉ sau khi xác nhận thành công mới đóng bản nháp và giải phóng thao tác. Phải phân biệt lỗi trước khi gửi, lỗi upload, lỗi xác nhận và kết quả chưa rõ.

OSM là nguồn có chính sách sử dụng và khả năng phục vụ giới hạn; giữ attribution, cache phù hợp và không tải hàng loạt để làm offline. Không cam kết SLA cho tile miễn phí; nếu lỗi tile, danh sách thao tác vẫn cần dùng được. [OSM tile policy](https://operations.osmfoundation.org/policies/tiles/)

## Phát hành và khôi phục

1. Tạo nhánh/bản sao kiểm thử; `npm ci`, kiểm tra TypeScript, audit/SQL/API/giao diện có liên quan và build.
2. Kiểm tra migration trên DB thử, nhất là quyền RPC, một chuyến duy nhất, bãi gốc, km snapshot. Gói bàn giao chứa migration, không chứa dữ liệu thật để seed.
3. Với bản hiện tại, chạy release `supabase/releases/20261229_roster_dates_and_errors.sql` sau các migration 20261228 đã áp dụng. Release kiểm tra dữ liệu task/trip không thay đổi. Không chạy lại migration cũ một cách tùy tiện.
4. Chạy file xác minh `supabase/verification/20261229_roster_dates_and_errors.verify.sql`. Sau đó commit/push và theo dõi Vercel/GitHub Actions đến khi build thành công.
5. Kiểm tra ngày đã nhập, ngày đang vận hành, thông báo rỗng, quyền lái xe, một luồng ảnh trên dữ liệu thử. Ghi commit/migration/thời gian kiểm tra.

Vercel deploy chỉ cập nhật mã, không tự chạy migration SQL. Chọn lại deployment cũ cũng không khôi phục DB. Khi khôi phục cần so độ tương thích schema/API; không xóa chuyến hoặc chạy import lùi để giả rollback phần mềm.

Supabase free/Drive/Vercel đều có quota; tận dụng hiện tại nhưng không bảo đảm miễn phí vô hạn. Theo giả thiết 1.500 xe × 5 ảnh × 200 KB là khoảng 1,5 GB mỗi ca cho một lượt ảnh/xe; nếu mỗi xe chụp nhiều công đoạn thì phải nhân thêm. Ảnh chấm công còn dùng Storage riêng. Chủ động xem dung lượng thực tế trước khi tăng tải hoặc đổi chính sách giữ ảnh.
