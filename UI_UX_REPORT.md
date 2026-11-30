# UI_UX_REPORT.md

## Định hướng

Dreamy Soft 3D Cloud Control Center: light-first, có dark/night mode, dùng pastel pink, lavender, sky, mint và warm accents trên nền trung tính. Bề mặt có chiều sâu nhẹ; text/action giữ contrast độc lập với background art. Chuyển động được giới hạn, tắt theo `prefers-reduced-motion`. Dữ liệu thật, server-side observation và dữ liệu chưa xác minh có nhãn riêng.

## 1. Cấu trúc

**Admin:** Overview · Live Users · Users · Quota · Devices · Monitoring · Network · Network Map · Traffic Analytics · Security · Settings.
**Friend:** Overview · Data Usage · Network Test · Devices · Shadowrocket · Settings · Network Map.

Mỗi tab là một builder async; khi chuyển tab: chạy cleanup (clear interval/abort test) → skeleton → fetch → render → bind event → error state nếu lỗi. Không render toàn bộ page lại khi chỉ đổi tab.

## 2. Thành phần thiết kế lại

- Header: brand mark, role pill, username, notification bell (badge chưa đọc + dropdown + mark-all-read), Light/Dark toggle, Reload, Logout.
- Chống treo loading: timeout API 9s (boot 8s), timeout builder 12s, nút Thử lại ở error state và boot, boot-guard thay spinner sau 10s nếu script lỗi.
- Tab bar: ngang, cuộn được trên iPhone, active state rõ.
- Card/stat: border + shadow nhẹ, spacing nhất quán; `tabular-nums` cho số liệu.
- Meter quota dạng vòng tròn: màu theo phần còn lại (>50% mint, 30–50% sky, 10–30% orange, <10% red); unknown không vẽ thành số 0. Quota logic và bộ đếm backend không thay đổi.
- Tám background SVG riêng: Pure White, Dreamy Pink, Lavender Sky, Sunrise, Sunset, Starry Night, Sunny Sky, Rainy Sky. Manual, Auto theo giờ địa phương, System theo color scheme; thời tiết chỉ khi người dùng bật và cấp vị trí, có cache/fallback.
- Live speed cập nhật qua SSE mỗi 1s với biểu đồ tín hiệu, fallback poll 2s; speed test độc lập và không dùng thay realtime throughput.
- **Gauge tốc độ**: SVG dual arc 240°, Download và Upload có màu riêng, số Mbps trung tâm, cập nhật theo từng chunk; peak/average không trộn với realtime.
- Network Test: mode toggle (VPN mặc định), 6 ô chỉ số, biểu đồ đường down/up, START/STOP/TEST AGAIN, modal cảnh báo ~5 MB.
- Devices: bảng trạng thái Active/Idle/Offline/Unknown, rename qua modal, empty state giải thích nguồn dữ liệu.
- Live Users: admin-only API, phân trang/tìm kiếm/lọc, polling 15s; privileged identity là nhãn ẩn danh. Online dựa trên traffic/heartbeat, Idle trên session đang mở.
- Network Path: server-side traceroute trên target allowlist; sơ đồ/danh sách dùng hop thật, không dựng topology nếu thiếu telemetry. Friend không thấy gateway hoặc IP hop riêng; hop không trả TTL không bị gọi là packet loss.
- Shadowrocket: badge "Sẵn sàng/Chưa sẵn sàng", nút one-tap + node + fallback copy/URL/file, details chứa URI thật.
- Loading skeleton, empty state, error state, toast, modal xác nhận, disabled button state, transition ngắn.

## 3. Trạng thái & dữ liệu

| Hiện thị | Ý nghĩa |
|---|---|
| `Active` | Có traffic VPN trong 60s gần nhất (có bằng chứng) |
| `Idle` | Còn session nhưng không traffic gần |
| `Offline` | Không session/traffic gần |
| `chưa xác minh` | Kết quả speed test ở chế độ VPN do người dùng khai báo, server không chứng minh được tunnel |
| `—` | Chưa có dữ liệu, không hiển thị số 0 giả |

Không có mock data, không có demo chart: mọi biểu đồ/đếm đều từ API thật.

Network Path dùng điểm đo ở cloud server, không đại diện cho tuyến mạng client. Latency/loss đích là TCP connect probes; packet loss theo từng hop không được cung cấp. Trạng thái no-response không bị kết luận là nghẽn.

## 4. Responsive / iOS Safari

- `@media(max-width:560px)`: live grid 1 cột, six-grid 2 cột, tabs cuộn ngang, padding giảm, nút đủ lớn để chạm.
- Deep link mở bằng `<a>` ẩn + `click()` **đồng bộ** trong user gesture (Safari chặn custom scheme sau `await`).
- `viewport-fit=cover`, `theme-color`, `-webkit-text-size-adjust:100%`.
- Không dùng `position:fixed` cho nội dung chính; toast/modal là layer riêng.

## 5. Performance UI

- Poll live 5s (giảm từ 2s), cleanup interval khi rời tab.
- Chart.js chỉ tạo khi có dữ liệu; giới hạn 40 điểm cho biểu đồ tốc độ.
- Không giữ lịch sử lớn trong RAM; API phân trang.
- Static assets `Cache-Control: no-store` + version query; nút Reload cache-bust.

## 6. Hạn chế UI

- Chart.js vẫn tải từ CDN (`cdn.jsdelivr.net`); nếu môi trường chặn CDN, biểu đồ không hiển thị nhưng số liệu vẫn hiển thị.
- Chưa có Chromium trong container nên chưa chạy được screenshot/performance gate đa viewport; chưa kiểm thử trên iPhone Safari hoặc cloud server thật.
- Chưa có automated contrast audit. Không xác nhận remote multi-server orchestration; production lifecycle API bị khóa với public endpoint.
