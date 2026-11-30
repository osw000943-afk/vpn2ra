# TikTunnel Control

Rootless VPN control panel: admin + up to `MAX_USERS` friends, per-user quota from **real VPN traffic**, live data/speed dashboard, Device Activity, real Network Test, and one-tap Shadowrocket import. Node/Fastify + SQLite (`node:sqlite`) + sing-box VLESS-over-WebSocket.

> **Trạng thái:** E2E 38/38, core 22/22, app API 37/37, TLS/WSS 25/25, system-fix 48/48, config-export 83/83, vpn-architecture 34/34, hardening 25/25 — tất cả PASS local. Port-mux hỗ trợ HTTPS/WSS với chứng chỉ thật (TLS 1.3, SNI verified) hoặc VLESS TCP rõ ràng khi không có chứng chỉ. Đã truyền thật 8 MiB TCP và 8 MiB VLESS-over-WSS + UDP qua tunnel local; benchmark ghi trong `reports/runtime/`. Không có domain/chứng chỉ production hay thiết bị client ngoài trong workspace này — xem `DEPLOYMENT.md` và `TLS.md`.

## Yêu cầu

- Node.js ≥ 22.5 (built-in `node:sqlite`), Linux x64, unprivileged user.
- Không sudo/root/Docker/systemd. sing-box binary được tải sẵn bởi `scripts/get-singbox.js`.
- RAM ~2 GB là đủ; toàn bộ chạy bằng `setsid/nohup` + watchdog.

## Cấu hình

Sao chép `.env.example` → `.env` (hoặc `config/env`); biến môi trường thật có độ ưu tiên cao nhất.

| Biến | Ý nghĩa |
|---|---|
| `ADMIN_USERNAME` / `ADMIN_PASSWORD` | Admin được seed vào SQLite lúc start (chỉ lưu bcrypt hash) |
| `SERVER_HOST` / `SERVER_PORT` | Public host / single public port (mux) |
| `TIKTUNNEL_PUBLIC_TRANSPORT` | `auto` (WSS khi có cert hợp lệ, ngược lại TCP), `ws`, hoặc `tcp` |
| `TIKTUNNEL_TLS_CERT` / `TIKTUNNEL_TLS_KEY` | Đường dẫn PEM cho chứng chỉ và khóa thật |
| `TIKTUNNEL_TLS_HOSTNAME` / `TIKTUNNEL_TLS_HOSTNAMES` | SNI được phép; khớp SAN, không có fallback dùng cert sai |
| `MAX_USERS` | Số friend tối đa (mặc định 3, admin không tính) |
| `TIKTUNNEL_NO_WATCHDOG` | `1` để tắt watchdog |

`config/control.json`: `app_port`, `app_internal_port`, `singbox_ws_port`, `vless_tcp_port`, `ws_path`, `public_transport`, `public_https_host`, `tls_*`, `ws_*`, `mux_*`, `quota_check_ms`, `probe_endpoints`. Xem `CONFIGURATION.md`, `TLS.md`, `WEBSOCKET.md`.

Không có màn hình setup lần đầu; đăng nhập bằng credentials trong `.env`.

## Chạy

```bash
bash scripts/start.sh      # sing-box (loopback WS), control app, watchdog
bash scripts/status.sh
bash scripts/health-check.sh
bash scripts/stop.sh
```

Startup command và port layout xem `DEPLOYMENT.md`; ghi chú cũ về Cloudcode xem `INSTALL.md`.

## Tính năng chính

- **Notifications:** bell trên header với badge chưa đọc, dropdown và "Đã đọc tất cả" (sự kiện quota/password/device/account).
- **Admin:** Overview, Live Users, User Management, Quota, Device Activity, Server Monitoring, Network Map, Network Performance, Security Events, Settings.
- **Friend:** Overview (GB + tốc độ live), Data Usage, Network Test (gauge + ping/jitter/loss/down/up), Network Map, Active Devices, Shadowrocket import, Account Settings.
- **Control Center UI:** có 8 background SVG với chế độ manual/auto/system; quota meter vòng tròn lấy từ quota thật; Network Path dùng destination allowlist và traceroute phía server; Live Users là admin-only, dựa trên VPN session/traffic chứ không dựa vào lần đăng nhập gần nhất.
- **Cloud lifecycle:** endpoint public chỉ đọc trạng thái core. Website không start/stop VPN core trên production; dự án chưa có adapter điều phối nhiều cloud server. Lifecycle scripts/API chỉ còn cho endpoint private trong development.
- **Shadowrocket:** VLESS-over-WSS (`type=ws`, `security=tls`) khi có cert hợp lệ, hoặc VLESS TCP rõ ràng khi TLS tắt; `GET /api/friend/import` xác thực session + quota + sing-box, trả `shadowrocket://add/<vless-uri>` và `sub://<base64(sub-url)>#remark`; copy/file/subscription làm fallback. Giữ bước xác nhận trong app.
- **Khớp cài đặt:** trong tab Servers, xuất cùng một server sang Shadowrocket hoặc V2BOX bằng module `config-export/` (serializer độc lập, dùng chung dữ liệu server, không API mới). Hỗ trợ VLESS/VMess/Trojan/Shadowsocks, TCP/WS, TLS theo nguồn; từ chối host research API24 và các trường không tương thích thay vì xuất sai. Deep link đã xác minh: `shadowrocket://add/…`, `v2box://install-config?url=…`. QR không triển khai vì dự án không có thư viện tạo QR — UI báo rõ.
- **Network Diagnostics:** 10 hạng mục thật theo transport hiện tại, không còn giả định reverse proxy của bên thứ ba; TLS được kiểm tra với xác thực chứng chỉ.
- **Port mux:** `control/port-mux.js` nhận TLS/HTTP/WS/VLESS trên một port public, validate SNI, chuyển tiếp tới Fastify hoặc sing-box và ghi lưu lượng thật theo UUID.
- **Devices:** định danh bằng `<subscription-token>.<device-id>` trong WS path; web đăng ký `platform/kind/agent_hash` (không lưu UA thô), Active/Idle/Offline/Unknown tính từ traffic thật.
- **Speed test:** 10 ping bỏ mẫu lạnh, jitter theo mẫu liên tiếp, 5 chunk đo sau chunk khởi động lấy median, đối chiếu `X-Payload-Bytes`; ≤8 MB/lần tải, ≤2 MB/lần gửi, lịch sử tối đa 100 bản ghi/user.
- **tiktokv.com:** probe thật DNS/TCP/TLS/HTTP trong Diagnostics và trang kiểm tra gói cước (`npm run test:tiktok`).
- **Full Tunnel profile:** `GET /api/friend/profile` (session) và `GET /api/sub/:token/profile` (token) trả cấu hình sing-box full-tunnel đã được kiểm tra bằng `sing-box check`: route final = proxy, tun IPv4+IPv6, DNS qua tunnel, UDP xudp. Không phải VPN hệ thống iOS — iOS cần NetworkExtension app hoặc Shadowrocket.
- **Usage summary:** `/api/friend/usage/summary` tách upload/download/overhead theo nguồn và theo ngày/tuần/tháng. Nhãn rõ "server-observed, not a carrier bill".
- **Research Lab:** `control/research.js` + `/api/admin/research/*`, giả thuyết T15KN có trạng thái bằng chứng (`unverified|testing|evidence|refuted`), đối chiếu số liệu nhà mạng nhập tay và phát hiện lệch >10%. Không giả mạo TikTok/không né cước.
- **Metadata compression:** JSON API ≥2 KB trả brotli/gzip khi client hỗ trợ; không đụng payload VPN.

## API

- **App iOS (chính thức):** xem `APP_API.md` — Bearer token (`/api/tikfl/login`, `/api/auth/refresh`), `/api/vpn/config|status|metrics`, chỉ số server-observed thật, keep-alive, và kế hoạch tắt web.
- Web/dashboard cũ & admin: xem `API.md`. Tóm tắt: `/api/auth/*`, `/api/admin/*`, `/api/friend/*`, `/api/net/*`, `/api/monitor/*`, `/api/sub/:token`.
- `GET /api` trả discovery; `GET /health` trả `api_version`, `mode`, `web_enabled`.

Web có thể tắt mà không ảnh hưởng API: `"web_enabled": false` trong `config/control.json` hoặc `TIKTUNNEL_DISABLE_WEB=1`.

## Test

```bash
npm test                              # E2E 39 checks
npm run test:core                     # 22 checks: full-tunnel profile, usage, research, compression
npm run test:app                      # 37 checks: bearer/refresh + /api/vpn/* metrics thật
npm run test:all                      # tất cả suite (393 checks)
npm run test:system                   # 48 checks: data/realtime/Gaming/API24/restart
npm run test:config-export            # 67 checks: serializer + UI Khớp cài đặt + SNI thủ công
npm run test:vpn-architecture         # 23 checks: VPS core / website / client / keepalive
npm run vps:preflight                 # kiểm tra VPS từ xa (read-only)
node tests/tls-ws-test.js             # 25 checks TLS/WSS/VLESS/UDP (cần stack TLS test)
bash scripts/benchmark.sh             # benchmark thật TCP, hoặc TLS/WSS nếu stack TLS đang chạy
npm audit --audit-level=low
```

## Tài liệu

`APP_API.md`, `API.md`, `DATABASE.md`, `ARCHITECTURE.md`, `TLS.md`, `WEBSOCKET.md`, `DEPLOYMENT.md`, `CONFIGURATION.md`, `SECURITY.md`, `PERFORMANCE.md`, `CHANGELOG.md`, `CONNECTIVITY_AUDIT.md` (lịch sử), `reports/runtime/*`.
