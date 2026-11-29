# API24 Research Report — TikTunnl v2.3.0

Ngày đo: 2026-11-29 (UTC). Đối tượng: `api24-normal-alisg.tiktokv.com` — hostname được cấu hình trong cơ chế Research Lab, **không phải** outbound VPN và **không phải** node client.

Dữ liệu thô:
- `reports/runtime/api24-benchmark.json` — 10 lần đo lặp (`POST /api/admin/api24/bench` dùng cùng `api24.benchTarget()`).
- `reports/runtime/api24-research.json` — probe đơn lẻ DNS/TCP/TLS/HTTP/1.1/HTTP/2/WS.

## 1. Phạm vi và giới hạn đạo đức (đã tuân thủ)

- Chỉ đo các giá trị hostname này thể hiện **trên dây**: DNS, TCP connect, TLS/ALPN, HTTP HEAD, WebSocket upgrade.
- `server_address`, `HTTP Host`, `TLS SNI`, `WebSocket path` được giữ **riêng biệt**, không ghép để giả dạng ứng dụng khác.
- User-Agent trung thực: `tiktunnel-api24-research/1.0`. Không giả VLESS/VMess, không giả TikTok app, không vượt xác thực, không né cước.
- Không thay đổi cấu hình VPN production; `api24_enabled` vẫn là `false` theo mặc định. Benchmark được chạy trực tiếp qua module nghiên cứu, không bật tính năng và không đưa API24 vào outbound.

## 2. Những gì đã xác minh

| Hạng mục | Kết quả |
|---|---|
| DNS A | `162.159.141.236`, `172.66.1.232` |
| DNS AAAA | `2a06:98c1:58::1e4`, `2606:4700:7::1e4` |
| CNAME | `api24-normal-alisg.tiktokv.com.cdn.cloudflare.net` |
| ASN | `13335` (Cloudflare), prefix `162.159.128.0/19`, `172.66.0.0/22` |
| TCP :80 / :443 | thành công, ~3.6 ms (probe đơn) |
| TLS | `TLSv1.3`, ALPN `h2`, `authorized: true`; chứng chỉ `CN=*.tiktokv.com`, DigiCert RapidSSL TLS RSA CA G1, SAN `*.tiktokv.com, tiktokv.com`, hết hạn 2026-12-04 |
| HTTP/1.1 `HEAD /` | `404`, `server: cloudflare`, `cf-ray …-SIN`, `alt-svc: h3` |
| HTTP/2 `HEAD /` | `404` |
| WebSocket `GET /` và `GET /vpn` | `404`, **không** upgraded |
| Phân loại | `cloudflare_cdn_edge`, verdict `CDN_EDGE_NO_WEBSOCKET_RELAY` |

## 3. Benchmark 10 lần đo lặp (từ máy chủ này)

| Tầng | Thành công | Min | Median | Avg | p90 | Max |
|---|---|---|---|---|---|---|
| DNS resolve | 100% | 1.13 ms | 1.21 ms | 1.40 ms | 1.33 ms | 3.18 ms |
| TCP connect :443 | 100% | 2.48 ms | 2.87 ms | 3.42 ms | 3.16 ms | 9.43 ms |
| TCP+TLS handshake | 100% | 10.18 ms | 12.94 ms | 13.64 ms | 17.77 ms | 20.75 ms |
| HTTP/1.1 `HEAD /` | 100% | 25.70 ms | 36.51 ms | 36.41 ms | 42.55 ms | 54.14 ms |

- Mã HTTP trả về: `404` trong 10/10 lần (nhất quán).
- Tổng thời gian 10 trial: ~0.54 s. Không có lần nào timeout, không có lỗi DNS/TCP/TLS/HTTP.
- `p90` có thể nhỏ hơn `max` vì với 10 mẫu phần tử cuối cùng nằm ngoài p90; đây là hành vi thống kê bình thường, không phải lỗi đo.

So sánh với probe đơn lẻ trước đó (`api24-research.json`, 2026-11-29T14:55Z): TCP 3.58 ms, TLS 17.73 ms, HTTP/1.1 37.43 ms, HTTP/2 52.07 ms — **không có khác biệt vật chất** giữa đo đơn và đo lặp; biến động nằm trong ngưỡng jitter mạng.

## 4. Xử lý lỗi (kịch bản DNS failure / timeout)

Đã kiểm tra với hostname không tồn tại (`*.invalid`, timeout 1000 ms, 2 trial):

- DNS `success_pct = 0`, `errors.dns` được ghi rõ; không trả về số 0 giả cho latency.
- TCP/TLS/HTTP `success_pct = 0`, `samples = 0` và `min/median/avg/p90/max = null` (unavailable, **không** tự đặt bằng 0).
- Lỗi được phân loại riêng: `dns` / `tcp` / `tls` / `http` / `other`.

Đây là hành vi mong muốn theo yêu cầu "hiển thị unavailable thay vì tự đặt bằng 0".

## 5. Lỗi phát hiện được trong quá trình nghiên cứu

| Lỗi | Nguyên nhân | Trạng thái |
|---|---|---|
| Benchmark không ghi được file `api24-benchmark.json` | Tham số `path` của `benchTarget()` che khuất module `path` của Node | Đã sửa: đổi tên thành `requestPath` |
| `dns.errors` báo 24 lỗi dù DNS thành công 100% | `dnsLookup()` trả object `{a:null, aaaa:null, cname:null}`; mã cũ đếm cả key có giá trị `null` | Đã sửa: chỉ đếm khi value truthy |
| `http1.errors` phân loại `tcp_unavailable` thành `other` | Thiếu pattern trong `errorKind()` | Đã sửa |
| Không có số liệu lặp lại cho API24 (trước nhiệm vụ này) | Chỉ có probe đơn, mỗi lần chạy ghi đè `api24-research.json` | Đã thêm `benchTarget()` + `POST /api/admin/api24/bench`, lưu `research_runs` dạng `api24_bench` |

## 6. Khả năng ứng dụng thực tế

- API24 là **CDN edge của TikTok** (AS13335), không phải relay VPN dùng chung. WS upgrade bị từ chối (`404`) ở cả `/` và `/vpn`.
- Vì vậy **không nên** dùng hostname này làm outbound VPN, làm node "thoát cước" hay làm dịch vụ thay thế tunnel hiện tại. Không có bằng chứng cho phép chuyển tiếp payload tùy ý.
- Ứng dụng hợp lý duy nhất: đo lường take-up mạng (DNS/TCP/TLS/HTTP) trong Research Lab để đối chiếu với trải nghiệm trên thiết bị thật; phục vụ các giả thuyết T15KN ở mức "quan sát từ server", không phải kết luận về nhà mạng.

## 7. Hạn chế và rủi ro

- Môi trường đo là container Codespaces (Singapore), **không phải mạng Viettel/T15KN**. Kết quả không đại diện cho điều kiện SIM/4G/5G của người dùng cuối.
- Probe từ server **không chứng minh** được zero-rating, phân loại gói cước, hay cách nhà mạng xử lý SNI/DNS trên thiết bị.
- Chứng chỉ hết hạn 2026-12-04; cần gia hạn/kiểm tra lại trước ngày đó nếu vẫn dùng làm đối tượng research.
- Các endpoint `/`, `/vpn` trả 404; không có endpoint API24 có tài liệu được phép gọi trong phạm vi nghiên cứu này.
- Không có thiết bị iOS/Viettel SIM trong workspace → phần client-side vẫn `SKIP`/`UNKNOWN`.

## 8. Chưa xác minh

- Hành vi định tuyến/zero-rating trên T15KN (5 giả thuyết trong `control/research.js` vẫn `unverified`).
- Khả năng app TikTok thật dùng hostname này cho luồng dữ liệu nào đó (không được phép giả dạng app để kiểm tra).
- Ổn định dài hạn (30 phút / 24 giờ) và hành vi dưới mạng có loss cao.
- Bất kỳ khả năng forward VPN payload qua hostname này (bị loại bởi kết quả WS = 404 + chính sách dự án).

## 9. Hướng nghiên cứu tiếp theo

1. Chạy benchmark lặp định kỳ (admin-only, tôn trọng rate limit 5/phút) và lưu thời gian theo ngày để so sánh xu hướng thay vì một điểm đo.
2. Đối chiếu `research_runs` (branch `api24`, kind `api24_bench`) với `carrier_reports` do admin nhập thủ công từ hóa đơn Viettel — chỉ để phát hiện lệch >10%, không tự động kết luận.
3. Khi có thiết bị thật: đo client-side DNS/SNI/TCP riêng biệt, ghi rõ là dữ liệu thiết bị, không trộn với số liệu server.
4. Kiểm tra lại chứng chỉ và ASN/prefix trước ngày 2026-12-04.
5. Giữ nguyên policy: không đưa API24 vào outbound, không giả danh ứng dụng, không né cước.
