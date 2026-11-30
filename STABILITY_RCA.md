# TikTunnl — Root Cause Analysis: mất Internet sau một thời gian

Ngày phân tích: 2026-11-30. Phạm vi: VMess + TCP/WebSocket, port-mux, sing-box 1.14.5, control API, client web và initializer. Không dùng dữ liệu giả; mọi kết luận dưới đây có bằng chứng code hoặc tái hiện cục bộ.

## 1. Triệu chứng và điều kiện tái hiện

- Kết nối VMess thành công, `curl --socks5 ... https://www.google.com/generate_204` trả `204`.
- Sau một thời gian (hoặc sau một sự kiện quota/admin), tunnel ngừng truyền và client phải kết nối lại.
- Tái hiện cục bộ với stack thật: `node control/server.js`, `node control/port-mux.js`, `bin/sing-box run -c config/sing-box.json`, và một sing-box client VMess qua SOCKS.

## 2. Nguyên nhân gốc đã xác nhận

### P0-1 — Quota worker khoá tài khoản, nạp tiền không mở lại

`enforceQuota()` gọi `cdb.setUserState(id, {exhausted:1, enabled:0})` rồi đóng toàn bộ kết nối và apply config. `changeQuota()` chỉ cập nhật `quota_bytes`/`exhausted`, không đặt lại `enabled`; `setAllUsersUnlimited()` cũng vậy. Hệ quả: sau khi hết hạn mức (tức là "sau một thời gian"), VPN chết vĩnh viễn dù admin đã nạp quota.

Bằng chứng tái hiện: đặt quota `0.0001 GB` cho `friend1` → sau 12 s `enabled=false, exhausted=true`; nạp `5 GB` → `enabled=false, exhausted=false`; sau thêm 12 s vẫn `false`. UUID bị xoá khỏi `config/sing-box.json` nhưng tiến trình cũ vẫn chạy, nên client cũ còn chạy được một lúc rồi mới hẳn khi reconnect — đúng triệu chứng báo cáo.

Sửa: `db.changeQuota`/`setAllUsersUnlimited` tự re-enable khi quota hợp lệ và tài khoản chưa bị revoke/expired; endpoint quota gọi `applyConfig()`.

### P0-2 — Restart sing-box cho mỗi thay đổi của một user

`applyConfig()` luôn gọi script render + kill mọi `sb_pids` + start lại core, kể cả khi config rendered không đổi. Mỗi lần quota/expiry/toggle user là drop toàn bộ tunnel của mọi người.

Sửa: `apply-control-config.sh` hash config trước/sau render; nếu identical và PID đang alive thì bỏ qua restart.

### P0-3 — Health API báo core "up" khi core chết

`readPid('sing-box.pid')` nối thêm `.pid` → đọc `sing-box.pid.pid`, trả 0; `processAlive(0)` dùng `process.kill(0,0)` (signal process group) nên trả `true`. `/api/monitor/server` vì thế báo `sing_box=true`.

Bằng chứng tái hiện: PID file trỏ tới PID đã chết, `kill -0` trả ESRCH, nhưng `/api/monitor/server` vẫn `sing_box=true`, trong khi `/api/admin/vpn/status` (dùng tên đúng) trả `false`.

Sửa: normalize tên PID file, chặn pid ≤ 1 và giá trị không phải số nguyên; mọi call site dùng chung helper.

### P0-4 — Mọi client dùng chung một bucket rate-limit loopback

`clientIp()` chỉ tin `X-Tiktunnel-Client-IP` khi `trust_client_ip_header=true` (mặc định false). Mọi request đi qua port-mux đều có `req.ip = 127.0.0.1` → toàn bộ client chia sẻ 120 WS upgrades/phút và 180 API calls/phút. Sau một restart, reconnect storm làm bucket cạn và **không client nào reconnect được** trong phút đó.

Sửa: tin header chỉ khi request thực sự đến từ loopback (port-mux) và giá trị là IP hợp lệ; external client không tự chọn bucket được.

### P1-5 — Queue overflow đóng tunnel thay vì áp backpressure

`queueSend()` trả false khi queue vượt 1 MiB/64 frame; caller đóng pair với code `1013`. Một đợt download nhanh trên đường mobile chậm có thể đóng tunnel.

Sửa: `holdFrame()` giữ frame, `pause()` socket nguồn, replay theo thứ tự khi queue drain; chỉ đóng khi vượt ngưỡng bộ nhớ an toàn (8× high watermark).

### P1-6 — Watchdog tự phá khi config lỗi và chặn cảnh báo khác

`restart_singbox_only()` kill tiến trình **trước** khi `sing-box check`; backoff `sleep` nằm trong vòng lặp chính nên không check API/mux trong lúc ngủ. `.env` shipping còn đặt `TIKTUNNEL_NO_WATCHDOG=1`.

Sửa: render + validate trước khi kill; cooldown được ghi vào file thay vì sleep; log component/cause/RSS/conntrack cho mỗi restart; health check sau restart.

### P1-7 — Reconnect duplicate timer và trạng thái client không có cause/timestamp

Một lần `open()` thất bại phát cả `error` lẫn `close`; `ReconnectionController.schedule()` ghi đè timer handle mà không clear timer cũ → hai reconnect timers. Engine `confirmInternet()` không bao giờ được gọi nên trạng thái `INTERNET_REACHABLE`/`TRAFFIC_FORWARDING` không bao giờ đạt. UI chỉ có 5 lần retry, không jitter.

Sửa: clear pending timer trước khi schedule; jitter backoff; taxi reconnect 8 lần + jitter ở UI; API state bổ sung `health_state`, `cause`, `timestamp`, `signals` mà vẫn giữ `state` lowercase cũ.

### P1-8 — Session bị bỏ rơi sau restart

`connection_sessions` với `ts_end IS NULL` không bao giờ được đóng khi process chết; `open_connections` tăng dần, dashboard và device status sai.

Sửa: `reconcileSessions()` chạy lúc khởi động và mỗi chu kỳ quota, đóng các row cũ >10 phút không còn pair.active.

### P1-9 — Endpoint/transport không nhất quán

`.env` local có `SERVER_HOST=127.0.0.1`, `SERVER_PORT=23952`, `TIKTUNNEL_APP_PORT=80`; URI được sinh ra trỏ tới `127.0.0.1:23952` (không phải mux listener). `subscriptions/render.js` lại đọc `config/settings.json` riêng và hardcode `/vpn`. Kết quả: client nhận cấu hình không khớp transport thực tế.

Sửa: subscription dùng `runtime.control` (public transport, WS path, host, SNI, TLS) + validator; config runtime validate port conflict/TLS/path/idle timeout; ENV aliases mới có docs trong `.env.example`.

## 3. Điều tra nhưng KHÔNG khẳng định là nguyên nhân

- **Conntrack/NAT**: host có `nf_conntrack_max=262144`, `ip_forward=1`, không có công cụ `conntrack` để đọc số lượng hiện tại. Node mux dùng `setKeepAlive(true, 20000)` nhưng kernel `tcp_keepalive_time=7200s`, `intvl=75s`, `probes=9` (~11 phút mới phát hiện half-open). Đây là rủi ro thực trên VPS, nhưng không thể đo conntrack đầy trong môi trường này → không tuyên bố đã xác nhận.
- **MTU**: cấu hình gaming 1280, default 1400, không có kết quả đo PMTU từ client thật. Không đổi MTU; chỉ ghi nhận cần đo trên thiết bị nếu có triệu chứng "kết nối được nhưng web treo".
- **Memory leak/OOM**: chạy smoke 1 phút, RSS ổn định; chưa có bằng chứng leak. Cần soak 6 giờ trên VPS để khẳng định.

## 4. Thay đổi network

Không đổi iptables/routing/sysctl trên host. Mọi thay đổi nằm ở logic ứng dụng: PID liveness, backpressure, backoff, cấu hình và logging. Không thay đổi UUID, DB schema, API contract (chỉ bổ sung field), protocol VMess, hoặc Gaming/Personal server.

## 5. Kiểm thử

- `npm run test:reliability` — 22/22 PASS (health taxonomy, backoff dedupe, validation, các path P0).
- `npm run test:soak` với `TIKTUNNEL_LONG_RUN_MINUTES=1 TIKTUNNEL_APP_PORT=23952` — 6 samples, 0 fail, baseline 204.
- **Chưa chạy 6 giờ** trong môi trường này (không có VPS public, không có thiết bị iOS thật, không có công cụ conntrack). Lệnh chạy trên VPS: `TIKTUNNEL_LONG_RUN_MINUTES=360 TIKTUNNEL_APP_PORT=<public port> npm run test:soak`. Kết quả được ghi vào `reports/runtime/longrun/`.

## 6. Follow-up: 2 E2E FAIL và trạng thái ONLINE

**2 FAIL trong `npm test` không phải lỗi môi trường.** Đo bằng watcher trong lúc test chạy: ở giây thứ 5–6 proxy trả `200`, tới giây thứ 7 cả hai SOCKS client biến mất, curl trả `000`. Nguyên nhân: sau khi tôi thêm `applyConfig()` vào endpoint quota để khôi phục UUID, script restart core bị kích hoạt dù config không đổi (renderer ghi lại file mỗi lần → mtime đổi → mọi kiểm tra "unchanged" vô hiệu). Script kill cả tiến trình sing-box của test client.

Đã sửa tại gốc: `server/render-control-config.js` chỉ ghi file khi nội dung thực sự khác; `apply-control-config.sh` so sánh hash và thời điểm process start với mtime config. Kết quả: `npm test` **38/38 PASS**, VMess qua mux trả `200` với 8,388,608 byte và `delta=8,400,643B`.

**ONLINE không được suy từ traffic.** Trước đó TCP dùng `stats.active` để giả định tunnel tồn tại. Đã bổ sung tracking kết nối thật trong `control/port-mux.js` (`connections.vmess_open`, `connections.by_user`, ghi status ngay khi socket mở/đóng) và `verifiedConnectionState` chỉ dùng `ws pair` hoặc `mux socket`. Kịch bản đã xác nhận: có socket + traffic → `ONLINE`; socket đóng dù từng có traffic → `CONNECTING`/`NO_TRAFFIC`; reconnect có socket mới → `ONLINE` lại. Kết quả lưu tại `reports/runtime/scenario/scenario.json`.

## 7. Triển khai và rollback

1. Backup: `cp config/sing-box.json backups/sing-box.pre-stability.json` và copy `control/`, `scripts/`, `config/`, `.env.example`.
2. Đặt `SERVER_HOST` là hostname/IP public thật, bỏ `SERVER_PORT` trùng `TIKTUNNEL_APP_PORT`; đặt `TIKTUNNEL_REQUIRE_PUBLIC_ENDPOINT=1`, `TIKTUNNEL_NO_WATCHDOG=0`.
3. `node control/server.js` (sẽ thoát ngay nếu config sai), kiểm tra `logs/watchdog.log`, `/api/admin/vpn/status`, `/api/monitor/server`.
4. Rollback: khôi phục file đã backup rồi `bash scripts/restart.sh`; dữ liệu SQLite và UUID không bị thay đổi bởi đợt này.
