# CHANGELOG.md

## 2.3.7 — SNI có cấu trúc, đồng bộ theo nhóm, WebSocket domain và trạng thái kiểm chứng

### Added
- `control/sni-config.js`: model cấu hình dùng chung server/browser với 10 trường độc lập, nguồn giá trị (`default|user|synced`), nhóm phụ thuộc `sni → tlsServerName/wsHost/httpHost`, Basic/Advanced, Auto Sync có thể tắt, validation (ALPN, path, SNI rỗng, Shadowsocks, TLS verification luôn bắt buộc). IP được phép cho WS/HTTP Host nhưng không cho TLS SNI.
- `control/connection-state.js`: 7 trạng thái (`disconnected … connection_failed`), `verified` chỉ khi có byte thật, phân biệt `internet_unreachable`, backoff lũy thừa capped có giới hạn số lần (không reconnect vô hạn).
- `control/ws-domain-diagnostics.js`: probe DNS (server DNS tùy chọn) → TCP → TLS (xác thực chứng chỉ, ALPN) → HTTP Upgrade → Internet, với error code/stage/fix/timestamp, xử lý riêng 400/403/404/426/502, che token trong path.
- API: `GET/PUT/DELETE /api/vpn/connection-config`, `POST /api/vpn/diagnostics/ws-domain`; `connection_state` + `internet_reachable` trong `/api/vpn/status`, `/api/vpn/metrics`, `/api/friend/live` và SSE. Cấu hình user được lưu trong SQLite và áp dụng vào URI, full-tunnel profile, gaming profile, servers/profile API.
- Tab **Kết nối** (friend) với các mục Connection / Server / Protocol / SNI & TLS / WebSocket / DNS / Advanced / Diagnostics, hiển thị nguồn từng trường và tự khôi phục có backoff khi chuyển Wi-Fi/4G/5G.
- `tests/sni-config-test.js` (54 checks) và script `npm run test:sni`.

### Fixed
- Custom SNI giờ áp dụng vào engine (`vlessUri`, `tls.server_name`, `headers.Host`, DNS rule), không chỉ trên giao diện.
- Fallback TCP trên full-tunnel profile đồng bộ TLS/SNI với URI; profile dùng cùng endpoint capability-aware.
- Probe WS lúc startup bị mux chưa listen → fallback TCP nhầm; thêm re-probe sau 3s. Probe dùng `autoSelectFamily` để tránh `ECONNREFUSED` khi hostname phân giải IPv6 trong khi mux chỉ bind IPv4.
- Xóa `secureContextFor()` trong `control/tls.js` (dead code).

### Changed
- Design System: token spacing/typography/radius/elevation/state tint/chart màu cho cả dark và light; chart Chart.js đọc token thay vì hex cứng; pill có thêm trạng thái info/neutral.

### Verified
- `npm run test:all`: **447 checks PASS, 0 FAIL** (13 suite).
- TLS/WSS thật với cert TEST ONLY: custom SNI `localhost`, WS/HTTP Host `127.0.0.1`, destination `127.0.0.1` → URI `type=ws&sni=localhost&host=127.0.0.1@127.0.0.1`, `tls.server_name` và `headers.Host` đúng; upgrade trả `101`; diagnostics phân loại 400/403/404/426/502 bằng server probe cục bộ.
- Production domain/certificate và thiết bị iOS ngoài workspace vẫn chưa kiểm chứng.

## 2.3.6 — Hoàn thiện: sửa lỗi ẩn, ổn định kết nối và giao diện

### Fixed (critical)
- **Probe WS không bao giờ nhận ra 101**: Node phát sự kiện `upgrade`, không phải `response` → probe luôn timeout, ép mọi client sang TCP dù WS chạy tốt. Đã tách `control/ws-probe.js`, bắt `'upgrade'`, có behavioral test (server trả 101 → `ok:true`, trả 200 → `ok:false`).
- **Crash khi bật WS + TLS**: `http.request()` nhận URL `https://` → `ERR_INVALID_PROTOCOL`, `main()` thoát trước khi listen. Giờ chọn module `https` theo scheme, wrap try/catch, và probe chạy **sau** `app.listen()` (trước đó mux forward tới app chưa listen → âm tính giả).
- **Fallback TCP phá TLS**: giữ lại `tls/sni` khi chuyển sang TCP và `vlessUri` phát `security=tls&sni=…`; mux TLS-only không còn từ chối client.
- **Token probe sai**: dùng `cdb.activeVpnUsers()` (kiểm tra hạn/quota) thay vì lọc thủ công → không còn gán lỗi forwarder cho account hết hạn.
- **Heartbeat đóng nhầm tunnel**: `!alive || !upAlive` + 1 counter chung → đóng sau ~60s dù đang tải xuống. Giờ đếm riêng từng chiều, byte thật trên **bất kỳ** chiều nào cũng reset liveness, và một pong không che được chiều còn lại. TCP keepalive chỉ áp dụng socket public (không phải loopback).
- Host public rỗng/IPv6 gây crash hoặc URI vô dụng: bracket IPv6 trong `publicOrigin()`, `vlessUri()` trả `null` khi thiếu host.

### Fixed (other)
- `changeQuota(reset)` không còn giữ `exhausted=1`; `reduce` quá mức không còn biến quota thành unlimited.
- Mux: cap header 512→1024 và vẫn gán `userId` khi header quá dài (không còn traffic miễn phí); IPv6 log được pad đúng; Mux/Rvs trừ đủ 2 byte port.
- `TIKTUNNEL_WS_PATH` custom không còn làm hỏng WS upgrade (chấp nhận cả `/vpn/` và path cấu hình); `cookie_secure:false` trong JSON được tôn trọng (`??` thay `||`).
- Cache endpoint check theo UUID; rate limiter evict oldest; dọn `mfaPending` hết hạn; chặn 2 lệnh stop/restart đồng thời; audit đúng actor/IP.
- Export SNI: gộp `sni` trùng lặp (case-insensitive), đọc `SNI=` viết hoa; giữ fragment.
- UI: retry boot-guard bị CSP chặn (`onclick` inline) → dùng listener; `copy()` có fallback `execCommand` trên HTTP; race đổi tab → generation counter + clear timeout; Health 503 hiển thị đủ `checks/output` thay vì "HTTP 503"; pill trạng thái VPN làm mới sau lệnh; chip RETRY/STALE không bị ghi đè/flicker.

### Added
- `tests/final-hardening-test.js` (25 checks), `npm run test:hardening`. `control/ws-probe.js`.

### Verified
- `npm run test:all`: **393 checks PASS, 0 FAIL** (12 suite). Probe 101 được kiểm tra bằng local HTTP server thật.

## 2.3.5 — Sửa iOS → VPS: tự fallback VLESS TCP khi forwarder chặn WS Upgrade

### Root cause
- `vn-hn.cldcode.host:23952` trả `200` cho HTTP thường nhưng **ECONNRESET** cho mọi request có `Upgrade: websocket` (đã đo trực tiếp bằng WS handshake với token thật: local `101`, remote `ECONNRESET`).
- Dịch vụ trên VPS lại quảng bá `transport: ws` → "Khớp cài đặt" xuất `vless://...type=ws...` → Shadowrocket/V2BOX trên iPhone không bao giờ kết nối được.

### Fixed
- Thêm probe WS Upgrade có thời hạn (4s), dùng **token subscription đang hoạt động** và path `/vpn/<token>` thật (probe `/vpn` trần bị chính upgrade handler từ chối → false negative). Chạy lúc startup + mỗi 60s.
- `vlessUri()` giờ dùng `clientEndpoint()`: nếu WS upgrade không dùng được, tự sinh **VLESS TCP** (`security=none`) thay vì WS — không đổi cấu hình server, không đổi port/API. `/api` và `/api/friend/servers` trả `client_endpoint` + `ws_upgrade` để UI biết.
- UI "Khớp cài đặt" hiển thị cảnh báo "WS upgrade không dùng được — cấu hình client chuyển sang TCP".
- **Bỏ giới hạn host của SNI** (localhost/IP/host research đều được phép) — SNI chỉ là tên trong TLS, không phải endpoint. Vẫn giữ validate định dạng, bỏ credential trong URL và encode an toàn. Shadowsocks vẫn báo `sni_unsupported`.

### Verified
- `npm run test:all`: **367 checks PASS, 0 FAIL** (config-export 83, vpn-architecture 33).
- Đo trực tiếp: local WS handshake = `101`, remote = `ECONNRESET` → fallback TCP được kích hoạt đúng.

## 2.3.4 — Giữ kết nối qua NAT, chỉnh SNI thủ công, ổn định

### Fixed
- Connection bị rớt sau NAT: heartbeat WS giảm 30s → 20s, luôn gửi ping trên socket OPEN (kể cả khi thiếu pong), và **byte thật cũng tính là còn sống** — không còn đóng nhầm kết nối đang có traffic chỉ vì client không trả lời control frame. Cấp 2 chu kỳ bỏ sót trước khi đóng. Idle timeout bị clamp ≥ 3× heartbeat.
- Thêm TCP keepalive (`tcp_keepalive_ms`, default 20s) trên cả hai socket WS và trên socket mux public, thay vì hardcode 30s.
- Port-mux: đóng symmetric cả hai chiều khi target đóng (`target close` → destroy client), tránh connection nửa mở.
- Dashboard SSE: stream bị blackhole qua NAT không bao giờ bắn `onerror` → khi STALE thì đóng EventSource và fallback poll thay vì hiển thị số đông cứng.

### Added
- **Chỉnh SNI thủ công** trong “Khớp cài đặt”: dán URL (`https://host`) hoặc hostname; chỉ lấy hostname, bỏ scheme/path/port/userinfo, validate chặt (chặn private IP, host nghiên cứu API24, credential). Áp dụng cho VLESS/Trojan (thay tham số `sni`, giữ nguyên mọi tham số khác) và VMess (ghi `sni` vào JSON). Shadowsocks báo `sni_unsupported`. **Không tự bật TLS**; UI ghi rõ SNI có thể bị app bỏ qua khi TLS tắt.
- Cấu hình mới: `TIKTUNNEL_TCP_KEEPALIVE_MS`, `TIKTUNNEL_SSE_HEARTBEAT_MS`; `wsStats()` trả `tcp_keepalive_ms`.
- Test: config-export 81 checks (+14 SNI), vpn-architecture 30 checks (+7 keepalive/SSE).

### Verified
- `npm run test:all`: **362 checks PASS, 0 FAIL**.

## 2.3.3 — Tách vai trò VPS / website / client, chặn endpoint localhost

### Fixed
- Bỏ fallback `localhost` trong `publicEndpoint()` và `config/runtime.js`: endpoint client không bao giờ tự động là localhost khi thiếu `SERVER_HOST`.
- Thêm `TIKTUNNEL_REQUIRE_PUBLIC_ENDPOINT=1` (mặc định trong `.env.example`): từ chối tạo URI VLESS và "Khớp cài đặt" khi host là loopback/private.
- `config-export` từ chối mọi server `localhost`/`127.*`/LAN (`private_endpoint`) — không xuất cấu hình client không dùng được.

### Added
- API quản lý VPN Core (admin + CSRF + rate limit + audit, chỉ gọi script có sẵn): `GET /api/admin/vpn/status`, `GET /api/admin/vpn/health`, `POST /api/admin/vpn/start|stop|restart`. `stop`/`restart` trả response trước rồi chạy detached vì dừng cả tiến trình control.
- UI Admin → Monitoring → **VPN Core trên VPS**: trạng thái sing-box/port-mux/watchdog, endpoint public, cảnh báo localhost/LAN, nút Status/Health/Start/Stop/Restart.
- `/api/friend/servers` trả `vpn_server` (nguồn metadata thật từ VPN Core) cho "Khớp cài đặt".
- `scripts/vps-preflight.sh` (`npm run vps:preflight`) — kiểm tra DNS/TCP/health/discovery và quyền SSH, **read-only**, không đụng SSH/firewall/mạng.
- `tests/vpn-architecture-test.js` (23 checks).

### Docs
- `DEPLOYMENT.md` phân biệt rõ Website quản lý / VPN Core trên VPS / VPN Client iOS; hướng dẫn deploy cùng DB và kiểm thử client ngoài (bắt buộc trước nghiệm thu).

### Verified
- `npm run test:all`: **341 checks PASS, 0 FAIL** (trước: 316).

## 2.3.2 — Khớp cài đặt: Shadowrocket và V2BOX

### Added
- Mục **Khớp cài đặt** ngay dưới khu vực cấu hình Shadowrocket trong tab Servers: chọn server, chọn Shadowrocket hoặc V2BOX, xem thông tin giao thức/host/TLS rồi Copy, mở app hoặc tải file. Có trạng thái hover/active/loading, kết quả và thông báo; responsive trên iPhone.
- Module độc lập `config-export/` gồm `index`, `base-serializer`, `shadowrocket-serializer`, `v2box-serializer`, `config-validator`, `uri-builder`. Dùng chung nguồn `/api/friend/servers`, không đụng cấu hình gốc, không API endpoint mới (chỉ route static allow-list cho script browser).
- `tests/config-export-test.js`: 65 checks — VLESS/VMess/Trojan/Shadowsocks, TCP/WS, có/không TLS, SNI/Host/path, UUID thiếu, port sai, URI encode/decode, deep link iOS, copy/file, QR unavailable, API24 bị từ chối làm server, UI wiring.

### Compatibility
- V2BOX: share link `vless://`, `vmess://`, `trojan://`, `ss://` (đã xác minh theo tài liệu chính thức v2box.app) + `v2box://install-config?url=<encoded>#name`; fallback `v2box://install-sub?url=...&name=...`.
- Shadowrocket: `shadowrocket://add/<uri>` (scheme đã dùng trong dự án) + `shadowrocket://add/sub/<base64>?remark=...`.
- Không tự bật TLS; không xuất Mux/xudp/route qua share link mà báo rõ. Không xuất host nghiên cứu API24.

### Verified
- `npm run test:all`: **316 checks PASS, 0 FAIL** (251 + 65).

## 2.3.1 — Core system fix, data/realtime consistency, Gaming name, API24 benchmark

### Fixed
- **Đếm trùng data (root cause):** `liveStats()` cộng bộ đếm `liveTraffic` (toàn bộ byte của kết nối đang mở) vào `users.used_*` vốn đã chứa byte đã flush → "đã dùng" tăng dần rồi tụt lúc đóng kết nối; tốc độ cũng cộng `traffic_usage` + delta live của cùng một byte (~2×). Giờ `used_*` lấy từ bộ đếm quota (`users.used_*`), tốc độ lấy từ **một** sampler duy nhất (1 giây); `/api/vpn/metrics` dùng riêng cửa sổ DB 6 giây, không cộng live. Thêm `data_available`, `rate_available`, `ledger_drift_bytes`.
- **Header VLESS bị tính nhầm thành payload:** parser đọc byte command thành address-type → UDP không được trừ header, `headerBytes` sai 1 byte, `destination.log` sai. Đã xác minh layout thật bằng sing-box (`command, port(2), atype, address`), tách ra `control/vless-header.js`, chờ đủ header mới phân loại; overhead được ghi riêng và không vào quota. Thêm flush khi mux shutdown để không mất ~2s traffic.
- **SSE treo lúc shutdown:** response bị `hijack()` không nằm trong danh sách đóng của Fastify → `app.close()` chờ vô hạn khi có client streaming. Đã đăng ký `sseClients`, đóng hết trước `app.close()` và giới hạn 2s; bỏ qua backpressure, có error listener.
- **Poll chồng SSE:** `es.onerror` không đóng EventSource nên browser tự reconnect trong khi poll 2s vẫn chạy → hai vòng cập nhật cùng lúc. Giờ đóng stream trước khi fallback, dừng poll ngay khi SSE sống lại, backoff 2s→30s, thử lại SSE sau 4 poll thành công, thêm trạng thái `STALE` và timestamp "Cập nhật lúc …".
- **CPU/RAM/network steer nhau:** nhiều caller cùng gọi `cpuPct()`/`netRates()` làm mẫu delta bị cướp. Đã đưa vào một sampler 2s duy nhất; `server_metrics.active_vpn` giờ là số kết nối thật, `eligible_vpn_users` tách riêng; `server.api` không còn hardcode `true`.
- **Tên server Gaming hiện username:** URI fragment lấy `opts.label || u.display_name`. Giờ metadata tĩnh `SERVER_META` (`server_name: 'Gaming'`, `server_type: 'gaming'`, `owner_id`) được dùng cho label URI, `/api/vpn/config?server_type=gaming` và UI; account name chỉ còn là label của node chính và subscription. Không đụng owner/quyền.
- **Lệch quota vs lịch sử do test cleanup:** `tests/app-api-test.js` và `tests/core-upgrade-test.js` xoá row `traffic_usage` marker nhưng không trừ lại `users.used_*`. Đã sửa cleanup; thêm `GET /api/admin/ledger` để **báo cáo** chênh lệch (không tự sửa/reset dữ liệu cũ).
- **Tổng hợp lịch sử:** weekly dùng ISO week thay vì `%Y-W%W` (sai khi qua năm mới), weekly/monthly có `overhead_bytes`, daily lấy `buckets+1`; timestamp ghi theo thời điểm byte đi qua thay vì lúc flush.
- **API24 benchmark:** `benchTarget()` tham số `path` che khuất module `path` → không ghi được file; `dns.errors` đếm cả key `null` → báo 24 lỗi dù DNS 100%; `tcp_unavailable` phân loại sai. Đã sửa cả ba.

### Added
- `control/vless-header.js` (parser thuần, có unit test), `tests/system-fix-test.js` (48 checks: concurrent traffic, refresh khi có traffic, restart, SSE reconnect, 2 tài khoản, Gaming, API24 DNS failure, backend thiếu dữ liệu, static guard frontend), `npm run test:system`.
- `POST /api/admin/api24/bench` (admin + CSRF + rate limit + gate `api24_enabled`), lưu `research_runs` kind `api24_bench`, `GET /api/admin/ledger`, các alias `*_bytes_per_sec`, `observed_total_bytes`, `ts` trên `/api/monitor/server` và `/api/friend/live`.
- `API24_RESEARCH_REPORT.md`: benchmark 10 lần đo DNS/TCP/TLS/HTTP, lỗi phát hiện, giới hạn và hướng tiếp theo.

### Verified
- `npm run test:all`: **251 checks PASS, 0 FAIL** (38+22+37+30+22+25+15+14+48).
- Restart thật với dữ liệu có sẵn: `used_upload`, `used_download` và số row `traffic_usage` không đổi.
- Benchmark API24 10 trial: DNS median 1.21 ms, TCP 2.87 ms, TLS 12.94 ms, HTTP `HEAD /` 36.51 ms, 100% thành công, `404` 10/10; DNS failure trả `null` thay vì 0 giả.

## 2.3.0 — Auto-Smart Node, Shadowrocket fallback và ổn định client

### Added
- `GET /api/friend/smart/profile`: sing-box profile với nhóm `urltest` (`auto`) đo `https://www.apple.com` mỗi 3 phút, `tolerance=50ms`, và nhóm `selector` để ép tay `auto`/`uset`/`gaming`. Tự failover khi một node chết.
- Tab **Servers** có card Smart Profile (tải/copy JSON), nút **Add bằng IP** (giữ Host gốc) và hướng dẫn cấu hình Shadowrocket: Route=Global, Remote DNS, tắt IPv6, MTU 1380.
- VLESS URI có `flow=none`; response import/servers trả `uri_ip` dự phòng cho iPhone bị lỗi DNS/IPv6.
- `tests/smart-test.js` kiểm tra cấu hình thật bằng `sing-box check` và chạy traffic thật qua nhóm `auto`.

### Changed
- Bỏ `domain_strategy` deprecated trên sing-box 1.14; dùng `domain_resolver: local-dns` + DNS `strategy: ipv4_only`.
- Full-tunnel DNS có resolver dự phòng, LAN/private IP đi direct, MTU mặc định 1380 để giảm fragmentation và giữ web nội bộ dùng được khi bật VPN.
- Phiên bản nâng lên **2.3.0** (`package.json`, `package-lock.json`, `CLIENT_VERSION`).

### Verified
- `npm run test:all`: 203 checks PASS, không có FAIL. Test tốc độ thực trên `vn-hn.cldcode.host:23952`: cả `uset` và `gaming` đều 200; 100 MB ~7–10 s tùy lần đo.

## 2.4.0 — Real TLS/WSS transport, hardened VPN core

### Added
- `control/tls.js`: certificate/key validation, expiry/not-yet-valid and key-match checks, SAN/SNI allow-list, TLS 1.2–1.3, hot reload by mtime/SIGHUP. Invalid certificates stop startup; there is no verification-disable option.
- `control/port-mux.js`: one public listener classifies TLS, plaintext HTTP/WS, or VLESS and forwards each to the right backend; SNI rejection, connection limits, timeouts, TLS handshake metrics and `logs/mux-status.json`.
- `tests/tls-ws-test.js` (25 checks) and `tests/tls-ws-benchmark.js`: strict CA verification, TLS 1.3, wrong-SNI rejection, HTTPS health/transport, WSS 101, 8 MiB VLESS-over-WSS transfer, UDP DNS through the tunnel, reconnect, oversized-frame rejection, traffic accounting and SQLite integrity.
- New docs: `TLS.md`, `WEBSOCKET.md`, `DEPLOYMENT.md`; refreshed `CONFIGURATION.md`, `SECURITY.md`, `PERFORMANCE.md`, `README.md`.
- Scripts: `gen-test-cert.sh`, `cert-check.sh`, `renew-cert.sh`, `install.sh`, `healthcheck.sh`, `benchmark.sh`; `status.sh` now reports observed mux state as well as environment-derived config.

### Changed
- `config/runtime.js` centralises every deployment value with env > `.env` > `config/env` > JSON precedence. `public_transport`/`tls_enabled` default to `auto`: WSS with TLS when a valid certificate exists, otherwise honest plaintext TCP.
- VLESS URIs and full-tunnel profiles now support `type=ws`, `security=tls`, SNI/host, ALPN and configurable port/path; TUN MTU is configurable (`TIKTUNNEL_TUN_MTU`, default 1400).
- Hardened WS proxy: max payload, global/per-user caps, handshake/idle/heartbeat timeouts, bounded queues, periodic traffic flush, connection accounting and close reasons.
- SQLite: WAL/NORMAL synchronous, prepared statement cache, migration v10 indexes, expiry/quota filtering, validated `recordTraffic` and `checkIntegrity()`.
- Diagnostics follow the active transport and no longer assume a third-party reverse proxy; TLS probes verify certificates.
- Removed hardcoded third-party domains from active config; legacy audit documents are kept only as history.

### Verified
- `npm test` 39/39, `npm run test:core` 22/22, `npm run test:app` 37/37 (TCP mode).
- `node tests/tls-ws-test.js` 25/25 with a TEST ONLY localhost certificate.
- TCP benchmark: API median 0.95 ms, download 1201.19 Mbps. HTTPS: 1.26 ms / 714.32 Mbps. WSS tunnel: 777.15 Mbps, TLS handshake 3.76 ms, WSS upgrade 9.48 ms.
- Production TLS and external client network remain NOT TESTED: no public domain/CA or device was available in this workspace.

## 2.3.0 — Đo data chuẩn hơn, định danh thiết bị, ổn định đường chuyền

### Added
- `tiktokv.com`: probe thật DNS → TCP → TLS(chứng chỉ hợp lệ) → HTTP trong `GET /api/diagnostics/run` (10 hạng mục) và trong trang "Kiểm tra gói cước"; `npm run test:tiktok` đo lặp lại và in JSON.
- `POST /api/friend/devices/register` (CSRF): đăng ký `platform/kind/agent_hash/client_version`; **không lưu User-Agent thô**, chỉ hash ngắn.
- WS proxy: heartbeat ping/pong 30s để phát hiện và đóng connection chết.
- Migration v6: cột `platform`, `kind`, `agent_hash`, `client_version` trên `devices` (không reset dữ liệu cũ).

### Changed
- Network Test: 10 ping (bỏ mẫu lạnh), **jitter = trung bình |diff| giữa các mẫu liên tiếp**, 1 chunk khởi động + 5 chunk đo cho tải/gửi, lấy **median** thay vì chunk cuối; kiểm tra `X-Payload-Bytes` đối chiếu payload tải về. Cache payload server theo kích thước.
- Port mux: gom header VLESS đến đủ 18+ byte trước khi phân loại (header chia gói vẫn nhận diện đúng UUID), **trừ độ dài header VLESS** khỏi byte tính quota, flush một lần khi đóng, giới hạn `mux_max_connections`, dùng chế độ `readable` tương thích `pauseOnConnect`.

### Verified
- `npm test`: **38/38 PASS** (thêm check Đăng ký thiết bị + probe tiktokv.com).
- `npm run test:tiktok`: DNS 9 IP, TCP 3.9–6.3 ms, TLSv1.3 cert `*.tiktokv.com` hợp lệ, HTTP 404 (CDN trả lời thật) RTT median 15.4 ms.
- `bash scripts/restart.sh`: start/stop sạch, health-check mux 200.

## 2.2.0 — Connectivity fix: VLESS TCP over port mux + real diagnostics

### Added
- `control/port-mux.js`: nhận raw TCP trên port public 23952, phân loại HTTP/VLESS, giữ dashboard và VLESS trên cùng port; ghi byte thật theo UUID vào DB.
- sing-box có thêm VLESS TCP inbound `127.0.0.1:23955` cạnh WS inbound 23954.
- `control/diagnostics.js` + `GET /api/diagnostics/run`: 9 hạng mục thật, trả status/duration/cause/fix; `UNKNOWN` cho mục không chứng minh được từ server. Tab Diagnostics trên cả admin và friend.
- `CONNECTIVITY_AUDIT.md`: bằng chứng đo được về lỗi Shadowrocket.

### Changed
- Public transport = VLESS TCP (`vn-hn.cldcode.host:23952`, `security=none`) thay vì WSS; subscription URL dùng cùng endpoint public.
- Fastify chuyển sang `127.0.0.1:23950`; scripts start/stop/watchdog/health-check quản lý thêm port-mux.
- `MAX_USERS=2`; E2E chuyển sang VLESS TCP qua mux.

### Verified
- `npm test` 36/36 PASS (gồm 8 MiB VLESS TCP thật + quota delta 8388767B).
- Diagnostics: PASS 5 / FAIL 2 (ws, subscription trên endpoint public) / WARNING 1 / UNKNOWN 1 — phản ánh đúng sự thật hạ tầng.
- Benchmark: API 1.30 ms, download 655.23 Mbps, TCP server→1.1.1.1 2.26 ms, CPU 28.17%, RAM 4.49 GB.

### Blocker không sửa được trong workspace
- `vn-hn.cldcode.host:23952` là deployment **khác DB/admin** (login 401, subscription 404) → UUID local không hợp lệ ở đó.
- Forwarder Cloudcode chặn `Upgrade: websocket`; HTTPS Cloudflare trả 404; không có TLS terminate tới app. Cần deploy code+account lên đúng host public.

## 2.1.1 — Loading hang fix + notifications

### Fixed
- Boot/skeleton có thể treo vĩnh viễn: mọi API có `AbortController` timeout (9s, boot 8s), builder tab có timeout 12s, error state và boot đều có nút **Thử lại**; `web/boot-guard.js` thay spinner bằng thông báo lỗi sau 10s nếu app.js không chạy.
- `/api/monitor/latency` đổi từ 8 probe tuần tự (tối đa 24s) sang 6 probe song song (1.5s) → admin Overview không chờ dài.
- `crypto.randomUUID()` có fallback `getRandomValues` cho iOS cũ / non-secure context.
- Route quota trả 400 do biến local `gb` che hàm `gb()`, làm mất notification; đã sửa.

### Added
- Notification system thật: bảng `notifications`, migration v4, bell + badge + dropdown trên header, refresh 30s, "Đã đọc tất cả".
- Sự kiện: hết/quota thay đổi, mật khẩu đổi/reset, thiết bị VPN mới, tài khoản mới (admin). Giới hạn 200/user.
- `GET /api/notifications`, `POST /api/notifications/read`.

### Verification
- `npm test`: 36/36 PASS (thêm 2 checks notifications).

## 2.1.0 — Major UX, Network & Security upgrade

### Added
- `GET /api/friend/import`: xác thực session, kiểm tra quota/expiry/sing-box, sinh VLESS URI riêng cho account + device, trả deep link Shadowrocket dạng `shadowrocket://add/<vless-uri>` (node) và `sub://<base64(sub-url)>#remark` (subscription), kèm fallback copy/file/URL.
- Device identifier trong WS path: `/vpn/<token>.<device-id>` (an toàn với bộ parse của sing-box; `?d=` bị sing-box mã hoá thành `%3F` nên không dùng).
- `devices`, `speed_tests`, `security_events` + migration DB v2/v3; `connection_sessions.device_id`, `last_traffic_at`; `devices.upload_bytes/download_bytes`.
- `/api/friend/devices`, `/api/admin/devices`, PATCH rename device (chỉ device của chính mình).
- Network Test: `/api/net/ping`, `/api/net/download` (≤8 MiB), `/api/net/upload` (≤2 MiB), `/api/friend/speedtest`, `/api/friend/speedtests`; lịch sử tối đa 100/user.
- `/api/monitor/latency` (current/average/peak/jitter/packet loss từ TCP probe thật), `/api/admin/security`.
- Đổi mật khẩu cho friend (`/api/friend/password`).
- Redesign UI: tab-based Admin (8 tab) và Friend (6 tab), gauge SVG cho tốc độ, skeleton/empty/error state, modal xác nhận, light mode, responsive mobile-first.
- `tests/network-benchmark.js`, `tests/device-activity-test.js`.

### Changed
- Session rotation sau login (cookie cũ bị vô hiệu khi đăng nhập lại), logout yêu cầu CSRF.
- Login lockout 5 lần thất bại / 15 phút theo `ip|username`, ghi `security_events`.
- `/api/friend/me` và `/api/friend/usage` không trả `uuid`/`subscription_token`.
- Subscription endpoint chặn cả trường hợp `used >= quota` trực tiếp, không chỉ cờ `exhausted`.
- Web live polling giảm từ 2s → 5s; header CSP/Permissions-Policy siết thêm.
- Quota `reduce`/`reset` được sửa từ "cộng" sang "trừ"/"về 0"; `exhausted` được tính lại theo quota mới.

### Fixed
- Deep link cũ dùng `shadowrocket://subscribe?url=...` (không có trong handbook) và `shadowrocket://add/<base64>` (sai payload). Thay bằng cơ chế có nguồn: handbook `shadowrocket://add/{url}` và `sub://BASE64#REMARK` (đã được 3x-ui xác nhận).
- UI không báo "thành công" khi mới chỉ mở app; yêu cầu xác nhận trong Shadowrocket.
- Test MAX_USERS cứng "max 2" trong khi config là 3; test giờ lấy `envcfg.maxUsers`.

### Verification
- `npm test`: 34/34 PASS.
- `node tests/device-activity-test.js`: 7/7 PASS (traffic thật 8 MiB qua sing-box).
- `npm audit`: 0 vulnerabilities.
- Benchmark trước/sau: `PERFORMANCE_REPORT.md`.

### Không làm
- Không đổi kernel/sysctl (cần root), không tune sing-box "mù"; giữ cấu hình DNS/transport như cũ vì không có bằng chứng đo được về cải thiện.
- Không tạo dữ liệu giả, không có iPhone thật / Cloudcode WS end-to-end — xem báo cáo.
