# Global WebSocket Wrapping

Một lớp transport duy nhất cho **mọi server node** của TikTunnl. Bật tại đây thì tất cả client config (main, gaming, personal và node mới) đều dùng chung cấu hình WebSocket; không wrapping riêng từng server.

## 1. Scope

| Server type | Trạng thái | Được wrap? |
|---|---|---|
| `main` / `uset` (Tài khoản chính) | virtual node trong `SERVER_META` | có |
| `gaming` (Gaming · UDP-first) | virtual node trong `SERVER_META` | có |
| `personal` | chưa có registry/material trong repo; reserved type | có khi được thêm (`WRAPPER_SCOPE=personal` / flag) |
| Node mới trong tương lai | tự động đi qua `clientEndpoint()` + `effectiveConnectionConfig()` | có, không cần sửa từng node |
| Experimental (VMess base64) | nhánh thử nghiệm | VLESS được wrap; VMess base64 giữ nguyên (xem Limitations) |

Không có bảng `vpn_server` trong repo — server là node ảo được tạo từ `SERVER_META` (`control/server.js:50-53`) và danh sách tại `:1630-1643`. Đây là lý do lớp global được đặt ở **bộ lọc transport chung**, không phải ở từng server.

## 2. Cấu hình `.env` (đọc lúc khởi động)

Biến được đọc trực tiếp từ tiến trình → `.env` → `config/env` ( precedence giống `config/runtime.js`). Admin có thể override runtime qua API mà không sửa `.env`.

| Biến | Mặc định | Ý nghĩa |
|---|---|---|
| `WRAPPER_ENABLED` | `0` | Bật/tắt toàn hệ thống. `0` = giữ nguyên hành vi cũ. |
| `WRAPPER_TYPE` | `ws` | `ws` hoặc `wss`. `wss` tự ép `WRAPPER_TLS_ENABLED=1`. |
| `WRAPPER_WS_PATH` | `/vpn` | WebSocket path dùng cho mọi node. |
| `WRAPPER_HOST` | `''` | HTTP Host header. Để trống = giữ host hiện tại của endpoint. |
| `WRAPPER_TLS_ENABLED` | `0` | Bật TLS trong client config. |
| `WRAPPER_CONNECT_TIMEOUT` | `10000` | 1000–120000 ms. |
| `WRAPPER_KEEPALIVE_INTERVAL` | `20000` | 1000–300000 ms. |
| `WRAPPER_BINARY_MODE` | `1` | Luôn phải `1`; tắt bị từ chối (`binary_mode_required`) vì không dùng Base64. |
| `WRAPPER_MAX_FRAME_SIZE` | `1048576` | 1024–67108864 bytes. |
| `WRAPPER_SCOPE` | `all` | `all` / `main` / `gaming` / `personal`. |
| `WRAPPER_GAMING_ENABLED` | `1` | Tắt để loại riêng node gaming. |
| `WRAPPER_PERSONAL_ENABLED` | `1` | Tắt để loại riêng node personal. |

Validation trả mã cụ thể: `invalid_wrapper_path`, `invalid_wrapper_type`, `invalid_wrapper_host`, `wss_requires_tls`, `binary_mode_required`, `invalid_connect_timeout`, `invalid_keepalive_interval`, `invalid_max_frame_size`, `invalid_wrapper_scope`. Cấu hình sai bị từ chối, không âm thầm fallback.

## 3. Architecture

```
.env / config/env  ──▶ control/global-wrapper.js ──▶ DB override (admin)
                              │
        ┌─────────────────────┼──────────────────────┐
        ▼                     ▼                      ▼
  clientEndpoint()   effectiveConnectionConfig()   applyUri/applyProfile
        │                     │                      │
        └──▶ vlessUri() / buildFullTunnelProfile() / buildGamingProfile()
                              │
                              ▼
             /api/friend/servers, /api/friend/*/profile,
             /api/vpn/config, subscriptions, Shadowrocket/V2BOX links
```

Điểm tích hợp (đã sửa trong `control/server.js`):
- `clientEndpoint()` — force `transport=ws`, path/host/TLS của wrapper; bỏ fallback TCP khi wrapper bật.
- `effectiveConnectionConfig()` — apply sau `sniConfig.resolve()`, giữ nguyên `destinationDomain`, SNI/Host người dùng.
- `vlessUri()`, `buildFullTunnelProfile()`, `buildGamingProfile()` — nhận `serverType` để scope hoạt động.
- `experimentalUri()` — wrap VLESS experimental.
- Admin API + UI — xem mục 4.

Module độc lập: `control/global-wrapper.js`. Không sửa logic nội bộ của từng server, không đổi UUID/tên/ID.

## 4. Admin control

- `GET  /api/admin/wrapper` — config + defaults + trạng thái bật theo từng server type.
- `POST /api/admin/wrapper` — cập nhật; `guard(admin)` + `csrfOk`; backup `backups/wrapper-config.last.json` (0600); audit `wrapper_config_updated`; lỗi `400 <invalid_*>`.
- `POST /api/admin/wrapper/reset` — về mặc định `.env`.
- UI: tab **Wrapper** trong Admin (`web/app.js`).

User thường (`friend`) chỉ có `/api/vpn/connection-config` cho SNI/Host/path **cá nhân**, không thể ghi global config. Mọi `/api/admin/*` bị chặn bởi `guard(req, reply, 'admin')`.

## 5. Compatibility & migration

- `WRAPPER_ENABLED=0` (mặc định) → `applyUri`/`applyProfile`/`applyEndpoint` trả về object gốc; URI giữ nguyên từng byte. Không migration schema; chỉ thêm一行 setting `wrapper_config` vào bảng `settings` có sẵn.
- UUID lấy từ `vpn_clients.uuid`, tên server từ `SERVER_META`, id `uset`/`gaming` — wrapper không đụng vào các trường này (đã test).
- `clientEndpoint()` + `effectiveConnectionConfig()` là nguồn chung của mọi generator trong `control/server.js`, nên client và server cùng một transport profile.
- Subscription qua `/api/sub/:token` dùng `vlessUri()` → tự động wrap. Deep link Shadowrocket/V2BOX được tạo từ URI đã wrap.
- Không xoá cấu hình cũ; admin có rollback (`reset`) và backup file.

## 6. Security & performance

- Auth trước khi forward: WebSocket upgrade vẫn đi qua `authenticate()` trong `WebSocketTransportServer`; token/path được kiểm tra trước khi có kết nối tới VPN Core.
- Frame limit: `WRAPPER_MAX_FRAME_SIZE` → `maxPayload`; oversize → close 1009.
- Binary only, không Base64; `binary_mode=false` bị validation từ chối.
- Log: `TransportDiagnostics` chỉ ghi `scheme://host:port` và reason; không ghi token/UUID vào log wrapper.
- Không truy cập địa chỉ nội bộ tùy ý: wrapper chỉ đổi transport fields, không đổi `server_address`; endpoint public vẫn chịu `require_public_endpoint` và kiểm tra SNI/cert hiện có.
- TLS verification không bị tắt để sửa lỗi.

Benchmark thực (`reports/runtime/wrapper-benchmark.json`): transform URI ~0.76 ms/op, gaming profile ~0.46 ms/op, CPU/RAM đo bằng `process.cpuUsage()` và `process.memoryUsage()`; chi phí này chỉ phát sinh lúc **tạo cấu hình client**, không phải per-packet. Số liệu latency/throughput tunnel lấy từ `transport-benchmark.json` cùng máy. Không bật Mux hay tuning TCP mặc định.

## 7. Deployment checklist

1. Audit source — xong (`ARCHITECTURE.md`, registry map ở mục 1).
2. Điểm tích hợp — `clientEndpoint()` / `effectiveConnectionConfig()`.
3. Global Transport Interface — `control/global-wrapper.js` (`applyEndpoint`, `applyConnectionConfig`, `applyUri`, `applyProfile`, `enabledFor`).
4. WebSocket Adapter — `transport/adapters/vpn-core-adapter.js` + `WebSocketTransportEngine` (đã có, chạy dữ liệu thật).
5. Tích hợp server registry — mọi node virtual đi qua choke point chung; không sửa từng node.
6. Client compatibility — URI/profile/sub/deep link được sinh từ config đã wrap; iOS dùng URI/profiles hiện có.
7. Test Gaming & Personal — `tests/global-wrapper-test.js` (27 checks), `tests/transport-integration-test.js` (8 checks, dùng **wrapper-generated gaming profile** truyền 4 MiB qua WS).
8. Backward compatibility — `WRAPPER_ENABLED=0` no-op; reset API; backup config.
9. Tài liệu `.env` — `.env.example` + file này.

## 8. Chạy

```bash
npm run test:wrapper             # 27 checks
npm run test:wrapper-integration # sing-box thật, 4 MiB qua WS
npm run bench:wrapper            # CPU/RAM/latency transform
```

Dữ liệu thật đã xác nhận: `sing-box client → WebSocketTransportServer → VpnCoreAdapter → sing-box vless-ws-in → blob HTTP`, status 200, 4.194.304 byte khớp từng byte, chiều upload `ok`.

## 9. Limitations

- Không có registry server vật lý/personal trong repo; scope `personal` chỉ có hiệu lực khi node loại này được thêm vào `SERVER_META`.
- `experimentalUri()` nhánh VMess base64 không bị wrap (chỉ VLESS experimental). Đây là nhánh testing, không phải server type production.
- `subscriptions/render.js` và `api/server.js:buildUri()` là dịch vụ legacy độc lập, không dùng chung resolver; subscription chính của control server đã wrap. Cần thống nhất nếu vẫn dùng legacy service.
- Config-export serializer bảo toàn byte URI nguồn; nếu client tự nhập config thay vì lấy từ `/api/friend/servers`, wrapper không áp dụng.
- `.env` đọc lúc khởi động: đổi biến env cần restart process; override qua admin API có hiệu lực ngay với config được tạo sau đó.
