# API.md

Base URL: single public mux endpoint, `https://<host>:<port>` when TLS is enabled or `http://<host>:<port>` otherwise. `control/port-mux.js` forwards API/web to Fastify on `127.0.0.1:23950` and VLESS to sing-box on loopback. See `TLS.md`, `WEBSOCKET.md` and `DEPLOYMENT.md`.

> App iOS dùng hợp đồng riêng tại `APP_API.md`: Bearer token (`POST /api/tikfl/login`, `POST /api/auth/refresh`) và `GET /api/vpn/config|status|metrics`. Cookie bên dưới vẫn tương thích.

Auth: session cookie `tiktunnel_session` (HttpOnly) hoặc `Authorization: Bearer <token>` (Bearer không cần CSRF). All mutating admin requests also require header `x-csrf-token` with the value returned by login. Friend endpoints require a friend session.

## Transport & TLS

| Endpoint | Auth | Purpose |
|---|---|---|
| `GET /health` | none | `ok`, `mode`, `transport`, `tls`, `ws_enabled`, `db_ok`, `sing_box` |
| `GET /api` | none | discovery: `transport`, `tls`, `public_endpoint`, `ws_path`, `api_version` |
| `GET /api/transport` | none | public transport/TLS config (no secrets), certificate validity and SNI |
| `GET /api/admin/connections` | admin | active WS pairs, traffic and close reasons |
| `GET /api/admin/tls` | admin | certificate subject/issuer/SAN, validity, fingerprint, reload errors |
| `GET /api/admin/health` | admin | DB integrity, WS limits, TLS state |
| `GET /api/admin/metrics` | admin | live traffic, WebSocket and host metrics |

## Authentication

| Method | Path | Auth | Purpose |
|---|---|---|---|
| POST | `/api/auth/login` | none | `{username,password}` → `{role,csrf}` (web) |
| POST | `/api/tikfl/login` | none | `{username,password}` → `{token,refresh_token,expires_in,role,user}` (app) |
| POST | `/api/auth/refresh` | none | `{refresh_token}` → rotate tokens |
| POST | `/api/auth/logout` | session/Bearer | end session / revoke token |
| GET | `/api/auth/me` | session/Bearer | `{role,csrf,username,expires_in,user}` |
| GET | `/api/notifications?limit&offset` | session | `{items,unread}` — real events (quota, password, device, account) |
| POST | `/api/notifications/read` | session + CSRF | `{id?}` marks one or all read |

## Admin

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/admin/overview` | server/VPN/account summary |
| GET | `/api/admin/users` | all friends incl. UUID, token, quota, usage |
| POST | `/api/admin/users` | create friend (max `MAX_USERS`, default 3): `{username,display_name,password,quota_gb,expires_at?}` |
| GET | `/api/admin/users/:id` | one friend + traffic history |
| GET | `/api/admin/users/:id/export` | download `tiktunnel-<username>.txt` (one VLESS link per line) for Shadowrocket file import |
| GET | `/api/admin/devices?limit&offset` | all devices with real VPN-session status, traffic, last seen |
| GET | `/api/admin/speedtests` | last 50 speed-test results across users |
| GET | `/api/admin/security` | security events + active policy summary |
| GET | `/api/monitor/latency` | 6 concurrent real TCP probes (1.5s): current/average/peak/jitter/packet loss |
| GET | `/api/diagnostics/run` | 10 real checks (DNS/TCP/TLS/TikTok CDN/WS/VLESS/auth/subscription/server/client) with status, duration, cause and fix; 6/min |
| PATCH | `/api/admin/users/:id` | `{display_name,enabled,expires_at,uuid}` |
| DELETE | `/api/admin/users/:id` | revoke friend and VPN access (keeps history) |
| DELETE | `/api/admin/users/:id/permanent` | permanently delete account and all related data (CSRF, irreversible) |
| POST | `/api/admin/users/quota/unlimited-all` | `{confirm:true}` — set every active account to quota 0 (unlimited) |
| POST | `/api/admin/users/:id/quota` | `{action:set|add|reduce|reset,gb}` — `set` replaces, `add`/`reduce` adjust by `gb`, `reset` sets quota to 0 (unlimited); `exhausted` is recomputed |
| POST | `/api/admin/users/:id/disable` | disable + close connections |
| POST | `/api/admin/users/:id/enable` | enable (clears exhausted) |
| POST | `/api/admin/users/:id/password` | `{password}` reset friend password |
| POST | `/api/admin/password` | `{password}` change admin password |
| GET | `/api/admin/audit` | audit log |
| GET | `/api/admin/destination-log?limit` | terminal/access log of user → destination IP:port, timestamp, transport; no URL/content/SNI |
| GET | `/api/admin/stream` | SSE: server metrics, WS active connections and friend count every 2 s |
| GET | `/api/admin/live-users?q&status&page&page_size&include_privileged` | admin only; heartbeat/session-derived Online/Idle/Offline/Unknown states, paginated; privileged row is an identity-free label only |
| GET | `/api/admin/vpn/status` | admin; read-only cloud-core/process status and whether development lifecycle controls are enabled |
| GET | `/api/admin/vpn/health` | admin; local script check only when development controls are enabled and endpoint is private; otherwise 404 |
| POST | `/api/admin/vpn/:action` (`start`, `stop`, `restart`) | admin + CSRF; development/private endpoint only, otherwise 404; not a production cloud orchestration API |

## Friend

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/friend/me` | own account only (no `uuid`/`subscription_token`) |
| GET | `/api/friend/usage` | own traffic + history |
| GET | `/api/friend/vpn` | own VLESS URI and active state |
| GET | `/api/friend/live` | live in-flight usage + current up/down speed (bytes/s) + remaining bytes; poll every 5 s (fallback) |
| GET | `/api/friend/stream` | SSE: measured live speed + quota every 1 s (`event: update`/`gone`) |
| DELETE | `/api/friend/account` | `{password,confirm:true}` permanently delete own account (CSRF, irreversible) |
| GET | `/api/friend/export?device` | download `tiktunnel-<username>.txt` (one VLESS link per line) for Shadowrocket file import |
| GET | `/api/friend/import?device` | validate session/quota/server, return VLESS URI, subscription URL and Shadowrocket deep links (`shadowrocket://add/...`, `sub://BASE64#remark`); includes `endpoint_check` with real health/subscription/UUID verification against the configured public host |
| GET | `/api/friend/servers` | two-node list (`uset` + `gaming`) with URI/profile per node |
| GET | `/api/friend/gaming/profile` | UDP-first gaming profile (xudp, IPv4-only, low MTU, LAN/DNS direct) |
| GET | `/api/friend/smart/profile` | sing-box Smart profile: `urltest` auto selector giữa `uset` và `gaming`, tự failover |
| GET | `/api/friend/game/ping?host&port&samples` | SSRF-safe TCP ping to a public game host:port |
| GET | `/api/friend/devices?limit&offset` | own devices from real VPN sessions, with status |
| PATCH | `/api/friend/devices/:id` | rename own device `{name}` (CSRF) |
| POST | `/api/friend/devices/register` | register device identity `{id,name,platform,kind,mobile\|tablet\|desktop\|unknown,agent_hash,client_version}` (CSRF); raw User-Agent is never stored, only a short hash |
| POST | `/api/friend/password` | change own login password `{password}` (CSRF) |
| POST | `/api/friend/speedtest` | save measured result `{mode,verified,ping_ms,jitter_ms,packet_loss_pct,download_mbps,upload_mbps,bytes_used,duration_s,server}` (CSRF) |
| GET | `/api/friend/speedtests?limit&offset` | own test history |
| GET | `/api/friend/subscription` | own subscription URL/token |
| GET | `/api/sub/:token?raw=1` | public-by-token subscription (base64 default, raw if `raw=1`) |

## Speed test (friend session required)

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/net/ping` | server timestamp for client-side RTT/jitter/loss sampling |
| GET | `/api/net/download?bytes=N` | real payload, 1 KiB ≤ N ≤ 8 MiB |
| POST | `/api/net/upload` | `application/octet-stream`, bodyLimit 2 MiB, returns `{received}` |

## Monitoring

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/monitor/server` | CPU, RAM, disk, process state |
| GET | `/api/monitor/network` | interface counters + TCP connect probes; explicitly not client-side latency |
| GET | `/api/monitor/performance` | stored metric history |

## Network path diagnostics

| Method | Path | Auth | Purpose |
|---|---|---|---|
| GET | `/api/network/path?target=<allowlisted-host>` | authenticated session | Server-side traceroute/tracepath plus TCP connect probes to destinations already configured by the operator; 6 requests/minute. No arbitrary target or shell command is accepted. |

Path results are observed from the cloud server, not from the client device. Hops without TTL responses are reported as `no_response`, not packet loss. Friend sessions do not receive the default gateway or private hop IPs; admin sessions may see them. Destination TCP connect failures are not equivalent to ICMP packet loss; per-hop packet loss is unavailable.

Errors use `{ok:false,error:<code>}` with 400/401/403/404/409/429. A `401 unauthorized` on a write is retried once by the web UI after refreshing the CSRF token from `/api/auth/me`. Account creation returns specific codes: `invalid_username`, `invalid_password`, `invalid_quota`, `invalid_expiry`, `username_taken`, `friend_limit_reached`. `GET /health` is public.

Static assets are served with `Cache-Control: no-store` and a version query (`?v=<package version>`); the UI also has a **Clear cache** button that reloads the current page with a cache-busting query.
