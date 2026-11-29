# ARCHITECTURE.md

## Port layout

| Component | Bind | Public? |
|---|---|---|
| Port mux (TLS/HTTP/WS/VLESS classification) | `0.0.0.0:23952` | có — port public duy nhất |
| Control app (Fastify: web + API + speed endpoints) | `127.0.0.1:23950` | không |
| sing-box VLESS-WS inbound (local/test) | `127.0.0.1:23954`, path `/vpn` | không |
| sing-box VLESS-TCP inbound (public) | `127.0.0.1:23955` | không |
| Admin API | cùng Fastify, `/api/admin/*` (session + CSRF) | qua mux |

Port public duy nhất là 23952. Với TLS, mux terminate TLS, validate SNI, chuyển HTTPS/WS tới Fastify và VLESS đã giải mã tới sing-box. Không có TLS thì mux phân loại plaintext HTTP và VLESS; chế độ này được ghi rõ là không mã hoá. Xem `TLS.md`.

## Request flow

- `/`, `/admin`, `/friend` → SPA tĩnh (`web/index.html`, `app.js`, `style.css`), cache `no-store`.
- `/api/*` → REST: session cookie `HttpOnly`/`SameSite=Strict`, CSRF cho mọi write, RBAC admin/friend, rate limit.
- `/api/net/*` → endpoint đo tốc độ thật (xem `NETWORK_TEST.md`).
- VLESS TCP (không TLS) → mux gom header đến đủ 18+ byte, đọc UUID ở byte 1–17, trừ khung VLESS khỏi byte tính quota, chuyển tới `127.0.0.1:23955`.
- TLS → `tls.TLSSocket` kiểm tra SNI, sau đó luồng đã giải mã đi theo cùng bộ phân loại; TLS handshake metric ghi vào `logs/mux-status.json`.
- `/vpn/<token>[.<device-id>]` → WSS upgrade public, Fastify xác thực token/quota rồi mở WS nội bộ tới `ws://127.0.0.1:23954/vpn`, đếm byte hai chiều và flush DB định kỳ. Oversized frame, idle, heartbeat và giới hạn kết nối được áp dụng.

## Shadowrocket flow

1. Friend mở tab Shadowrocket → web gọi `/api/friend/import?device=<id>` (backend kiểm tra session, quota, expiry, sing-box).
2. Backend trả `uri`, `subscription_url`, `links.node`, `links.subscription`.
3. Web lưu payload và **mở deep link đồng bộ trong user gesture** (`a.click()`), không `fetch` trước khi click.
4. Người dùng xác nhận trong Shadowrocket; UI chỉ báo "đang mở/chờ xác nhận", không báo "đã thêm".

## VPN transport

- Public với chứng chỉ hợp lệ: `vless://...@<host>:<port>?type=ws&security=tls&sni=<host>&path=%2Fvpn%2F<token>&host=<sni>`.
- Không có chứng chỉ: `type=tcp&security=none`, được nhãn rõ là không mã hoá.
- `vpn_mode: ws` giữ inbound nội bộ; `public_transport` điều khiển URI công khai.
- Device id nằm trong WS path; VLESS TCP không mang device id.
- `CONNECTIVITY_AUDIT.md` chỉ là lịch sử của hạ tầng cũ, không còn mô tả trạng thái hiện tại.

## Full Tunnel client profile

`buildFullTunnelProfile()` in `control/server.js` generates a sing-box client config
validated with the bundled `sing-box check`:

- `tun` inbound with IPv4 `172.19.0.1/30` and IPv6 `fdfe:dcba:9876::1/126`.
- `route.final = proxy` + `auto_detect_interface` (default route through VPN).
- DNS over HTTPS with `detour: proxy` and `default_domain_resolver` for bootstrap.
- UDP via VLESS `xudp`; TCP via VLESS.
- Exported by `GET /api/friend/profile` and `GET /api/sub/:token/profile`.

This is a client profile, not an iOS system VPN. A true iOS tunnel requires a
NetworkExtension target with the Packet Tunnel entitlement (not in this repo).

## Research & accounting

- `control/research.js` performs real DNS/TCP/TLS/HTTP probes and stores results in
  `research_runs`; T15KN hypotheses carry explicit evidence states.
- `carrier_reports` stores manually entered Viettel usage and the server-observed
  bytes over the same window, with delta and >10 % mismatch detection.
- `traffic_usage.overhead_bytes` separates VLESS request-header overhead from payload.
- `trafficSummary()` aggregates by day/week/month and by source.

## Database (SQLite WAL, `database/control.db`)

Migration `schema_migrations`: v1–v7 như cũ, v8/v9 chỉnh khoá và dữ liệu, v10 thêm index cho traffic/session/device. WAL + `synchronous=NORMAL`, prepared-statement cache, `checkIntegrity()` dùng cho health/status. Không xoá/sửa dữ liệu cũ; quota không bị reset khi upgrade.

Bảng chính: `admins`, `users`, `vpn_clients`, `subscriptions`, `traffic_usage`, `quota_history`, `connection_sessions`, `server_metrics`, `audit_logs`, `sessions`, `devices`, `speed_tests`, `security_events`.

## Quota & device enforcement

1. WS proxy đếm byte frame; mỗi 5s ghi `last_traffic_at` và delta traffic vào `devices`; khi đóng session ghi một row `traffic_usage` + cập nhật total user. Heartbeat ping/pong 30s đóng connection chết. Đăng ký danh tính thiết bị qua `POST /api/friend/devices/register` (chỉ lưu hash UA, không lưu UA thô).
2. Quota worker mỗi 10s so sánh `used = used_upload + used_download` với `quota_bytes`.
3. Vượt quota → `exhausted=1`, `enabled=0`, đóng WS, render lại sing-box (bỏ UUID), audit + quota history.
4. Device Active khi có traffic trong 60s gần nhất; Idle khi còn session nhưng hết traffic; Offline khi không session và không traffic gần; Unknown khi thiếu dữ liệu.

## Process model

`scripts/start.sh` dùng `setsid nohup`; watchdog giám sát sing-box/control/mux, kiểm tra chứng chỉ và có restart budget/backoff. Không systemd/root.
