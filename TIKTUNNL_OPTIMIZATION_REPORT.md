# TikTunnl Optimization & Hardening Report

Generated: 2026-11-29 (UTC)
Project: `/workspaces/vpn2ra` — TikTunnel Control v2.3.0
Runtime: Node v24.22.2, npm 11.19.1, sing-box 1.14.5, Linux codespace

## 1. Scope and constraints honoured

- The product remains **TikTunnl**. No new VPN app was created and no working feature was removed.
- No hardcoded UUID, password, token, private key or certificate was added to the repository. The local `.env` is gitignored and mode `600`; the generated admin password was random and is not reproduced here.
- A pre-change backup exists at `backups/tiktunnel-20261129T105001Z.tar.gz` with SHA-256 at `backups/tiktunnel-20261129T105001Z.tar.gz.sha256`.
- The no-TLS direction was preserved: public transport is still plain TCP/WS, no certificate/SNI/ALPN requirement was introduced, and the residual HTTP/WS risks are documented below.
- The API24 work is **research-only**. It is off by default, is never selected as the VPN outbound, never rewrites client routing, does not spoof another application's identity, and does not claim carrier-billing evasion.
- All measurements in this report were run locally. Nothing is inferred from client devices or carrier equipment that were not available.

## 2. What was changed

### 2.1 TCP Fast Open (TFO), capability-gated

New module: `control/tfo.js:1`.
- Reads `/proc/sys/net/ipv4/tcp_fastopen` and decodes bit 0 (client TFO) and bit 1 (server TFO).
- `resolve(mode)` supports `auto`, `on`, `off`; `auto`/`on` only return `true` when the matching kernel bit exists, and `off` disables both directions. `fallback`/`reason` make an unsupported request visible instead of silently ignoring it.
- This environment reports `sysctl_value=1`, i.e. **client bit enabled, server bit disabled**. Therefore server-side TFO is not enabled here; no root/sysctl change was attempted.

Integration:
- `config/runtime.js:126` and `config/control.json:35` add `tfo_mode`, `client_tfo_mode`; env overrides are `TIKTUNNEL_TFO` and `TIKTUNNEL_CLIENT_TFO`.
- `server/render-control-config.js:17` sets `tcp_fast_open: true` on inbound listeners **only** when the kernel server bit is present. If unsupported, the key is omitted entirely (verified by `test:optimization`).
- `control/server.js:300` builds client profiles with `tcp_fast_open: true` only when explicitly requested via `?tfo=1` or when `client_tfo_mode=on`. `auto` deliberately does not assume a remote client OS capability. Profile metadata states that the client kernel must support TFO, otherwise sing-box makes a normal TCP connect.
- Health, discovery, admin metrics and the live report expose the TFO decision (`control/server.js:473`, `control/server.js:488`, `control/server.js:1820`, `control/server.js:1862`).

### 2.2 API24 Research Profile

New module: `control/api24.js:1`.

It independently measures DNS (`A`, `AAAA`, `CNAME`), TCP 80/443 reachability, Cymru ASN, TLS version/cipher/ALPN/certificate, HTTP/1.1, HTTP/2 and raw WebSocket upgrade responses. It keeps these fields distinct in its output:

- `server_address` — the host the TCP connection is made to
- `http_host_header` — the Host header after connection
- `tls_sni` — the name in the TLS ClientHello
- `websocket_path_probed` — the HTTP path used for the upgrade
- `dns_destination` — whatever the resolver returned for `server_address`

Persistence/config:
- `config/runtime.js:128` and `config/control.json:37` add `api24_enabled: false`, `api24_host`, `api24_port`, `api24_timeout_ms`.
- `getConfig()/setConfig()` (`control/api24.js:68`, `control/api24.js:77`) validate hostname, port and timeout, back up the previous config to `backups/api24-config.last.json`, and audit the change.
- Admin endpoints (`control/server.js:923`): `GET /api/admin/api24`, `POST /api/admin/api24`, `POST /api/admin/api24/run`. Friend endpoint: `GET /api/friend/api24` (read-only).
- `POST /api/admin/api24/run` returns `api24_disabled` until the profile is enabled, rate-limits probe runs, persists results into `research_runs`, and stores raw JSON at `reports/runtime/api24-research.json` (mode `600`).
- A regression test asserts that `api24-normal-alisg.tiktokv.com` never appears in the generated VPN config.

### 2.3 Correctness and stability fixes

- `control/server.js:403`: the `/api/` rate-limit hook now `return reply.code(429)...`, preventing the request from continuing after rejection.
- `control/server.js:424`: API compression threshold lowered from 2048 to 1024 bytes; the previously failing core test now passes with real gzip (`encoding=gzip bytes≈558`).
- `control/server.js:445`: the global error handler no longer converts every error to 400; it preserves 4xx status codes and reports 5xx as `internal_error` with a stderr log, without leaking details to the client.
- `control/server.js:454`: static HTML rendering no longer reads `package.json` on every request; the version is cached at startup, so missing package metadata cannot crash page delivery.
- `api/server.js:111`: `applyConfig()` now clears a rejected predecessor (`applyChain.catch(() => {})`), so one failed render cannot poison all later config applies.
- `control/server.js:1989` / `control/server.js:1999`: WS `queueSend` no longer closes a connection as soon as `bufferedAmount` is high. It now uses a bounded enqueue plus a 1 ms pump that drains when the socket can accept more; only a hard byte/item cap still closes the pair. This preserves message order because queued items are not overtaken by direct sends.
- `control/server.js:1936`: WS handshake success/failure counters and last/average handshake duration are exposed in `/api/admin/metrics`, `/api/admin/health` and the live report.
- `tests/control-stability.js:38` / `:52`: the stability harness re-reads `sing-box.pid` after restart, fixing the bogus `rss_end_kb=0` measurement.
- `server/render-control-config.js:40`: experimental inbound rendering now honours `protocol` (`vless`/`vmess`) and `network` (`ws`/tcp), and shared/per-user UUID mode matches the URI logic instead of always rendering VLESS TCP with a mismatched UUID set.

### 2.4 Monitoring and live report

- `GET /api/admin/report` (`control/server.js:1862`) returns a JSON report (`schema: tiktunnel.optimization-report.v1`) containing process/host/DB/WS/TLS state, TFO state, API24 config/latest result, health checks, traffic totals, account counts and research history. It is written to `reports/runtime/control-report.json` with mode `600`.
- `package.json` adds `test:optimization` and includes it in `test:all`.

## 3. API24 research findings (measured from this server)

All values below are from `POST /api/admin/api24/run` and `reports/runtime/api24-research.json`.

| Item | Measured value |
|---|---|
| Host | `api24-normal-alisg.tiktokv.com` |
| DNS A | `162.159.141.236`, `172.66.1.232` |
| DNS AAAA | `2606:4700:7::1e4`, `2a06:98c1:58::1e4` |
| CNAME | `api24-normal-alisg.tiktokv.com.cdn.cloudflare.net` |
| ASN (IPv4) | `13335` (Cloudflare); prefixes `162.159.128.0/19`, `172.66.0.0/22` |
| TCP 80 | OK, ~21 ms |
| TCP 443 | OK, ~5 ms |
| TLS | TLS 1.3, `TLS_AES_256_GCM_SHA384`, ALPN `h2`, verified chain |
| Certificate | `CN=*.tiktokv.com`, issuer DigiCert RapidSSL TLS RSA CA G1, valid 2026-05-20 to 2026-12-04, SAN `*.tiktokv.com`, `tiktokv.com` |
| HTTP/2 `HEAD /` | 404, `server: cloudflare`, `cf-ray ...-SIN`, `alt-svc: h3` |
| HTTP/1.1 `HEAD /` | 404 |
| HTTP on port 80 | 404 |
| WS upgrade `GET /` over TLS | 404, no `101` |
| WS upgrade `GET /vpn` over TLS | 404, no `101` |
| WS upgrade on port 80 | 404, no `101` |

Classification: `cloudflare_cdn_edge`, verdict `CDN_EDGE_NO_WEBSOCKET_RELAY`.

Interpretation:
- This hostname is a Cloudflare fronting a TikTok API, **not** a generic VPN relay. A VMess/VLESS profile that merely sets this hostname as `server_address` would terminate at a Cloudflare edge; it would not by itself forward arbitrary traffic or make traffic look like the TikTok app.
- The Host header and TLS SNI used in the probe were the target hostname itself; no other application identity was spoofed.
- No WebSocket relay was demonstrated. If a future run ever returns `101`, the result would be marked `testing`, not `evidence`, and the upgrade alone would still not prove that arbitrary VPN frames are forwarded or permitted.
- Server-side measurements cannot determine carrier classification or billing behaviour. No such claim is made.

## 4. Before/after measurements

### 4.1 Local network benchmark (`node tests/network-benchmark.js`)

| Sample | api median ms | download median Mbps | 1.1.1.1:443 ms | 8.8.8.8:443 ms | host CPU % | RAM used kB |
|---|---:|---:|---:|---:|---:|---:|
| Baseline | 1.07 | 1095.16 | 1.60 | 1.93 | 44.70 | 3,522,772 |
| After (first) | 1.05 | 1170.22 | 1.71 | 1.76 | 14.31 | 3,854,940 |
| After (final) | 2.11 | 571.43 | 1.89 | 2.04 | 33.58 | 4,553,004 |

Interpretation: the samples vary by roughly 2x in throughput and 2x in API latency on the same host. **No reliable speed improvement is claimed.** The first after-sample was marginally higher than baseline; the final sample was lower. The changes are correctness/stability oriented, not a proven throughput win.

### 4.2 Control-plane performance (`node tests/control-performance.js`)

| Sample | clients | throughput Mbit/s | latency ms | CPU % | RSS delta kB |
|---|---:|---:|---|---:|---:|
| Baseline | 1 | 894.78 | 74 | 92.31 | 1284 |
| Baseline | 2 | 1254.37 | 63, 44 | 90.00 | 236 |
| After queue fix | 1 | 972.59 | 69 | 85.71 | 1248 |
| After queue fix | 2 | 1024.56 | 74, 57 | 91.67 | 72 |
| Final | 1 | 808.54 | 82 | 92.86 | 1392 |
| Final | 2 | 844.14 | 77, 82 | 96.77 | 204 |

An intermediate run before the bounded-queue correction produced 20 s timeouts (`all_ok=false`). Replacing the aggressive half-buffer pump with a high-water bounded queue restored successful transfers. The final numbers are within the observed local noise band; **no throughput regression or improvement is asserted** beyond "transfers complete successfully in the final code".

### 4.3 Stability (`node tests/control-stability.js 60`)

| Metric | Baseline | Final (60 s smoke) |
|---|---:|---:|
| Duration s | 68 | 67 |
| Samples | 6 | 6 |
| RSS start kB | 55,380 | 54,888 |
| RSS end kB | 0 (harness bug) | 54,956 |
| CPU avg % | 22.50 | 20.11 |
| Transfers ok / fail | 11 / 1 | 11 / 1 |
| Restart recovery | PASS | PASS |
| 30-minute run completed | false | false |

Reason unchanged: the external Cloudcode TCP/WS endpoint was unavailable in this environment; this is a local-only smoke test, not a 30-minute production soak.

## 5. Security and honesty notes

- HTTP and WebSocket without TLS remain cleartext on the wire. The public TCP transport is not encrypted by this project; operators must not assume confidentiality from the VPN tunnel alone. No certificate, SNI or ALPN requirement was added.
- API24 probes send a Host header equal to the probed hostname and SNI equal to the same hostname. They do not impersonate TikTok application traffic and are not a carrier-billing workaround.
- `api24_enabled` defaults to `false`, and running a probe requires an authenticated admin session with CSRF plus an explicit enable. Friend access is read-only.
- TFO is never advertised as active unless the kernel bit exists. Client-side opt-in is explicit and its metadata discloses OS fallback.
- The live report does not contain admin credentials; `test:optimization` asserts the admin password is absent from the persisted JSON.
- Research results are labelled `evidence`/`testing` and explicitly state what server-side probing cannot prove.

## 6. Verification

Commands run after the final code state:

```
npm test              # 38 PASS, 0 FAIL
npm run test:core     # 22 PASS, 0 FAIL (was 21 PASS / 1 FAIL)
npm run test:app      # 37 PASS, 0 FAIL
npm run test:optimization  # 30 PASS, 0 FAIL
node tests/network-benchmark.js
node tests/control-performance.js
node tests/control-stability.js 60
node -c control/server.js && node -c control/api24.js && node -c control/tfo.js
node -c server/render-control-config.js && node -c config/runtime.js
bash scripts/status.sh
```

New test file: `tests/optimization-test.js`. It covers TFO gating, renderer flags, client TFO opt-in, API24 default/toggle/run/persistence/RBAC, separation of address/Host/SNI/path/DNS, no API24 leakage into VPN configs, WS handshake metrics, and secret-free live reports.

## 7. Remaining limitations

- Server TFO cannot be exercised end-to-end here: kernel `tcp_fastopen=1` lacks the server bit and the workspace is rootless. The code path is verified by capability tests and by omission of the config flag; a real server-bit test still needs a privileged kernel.
- Remote client OS TFO support cannot be detected from the server. `auto` leaves client TFO off; `?tfo=1` or `client_tfo_mode=on` is an operator/client decision.
- No production domain, certificate, physical device or carrier was available. External-client latency, mobile OS behaviour, TLS-on-WS behaviour and carrier billing cannot be verified from this workspace.
- The 30-minute/24-hour stability runs remain unexecuted; only the 60-second local smoke completed.
- Benchmark variance is large enough that this report deliberately makes no speedup claim.

## 8. Key files

- `control/tfo.js` — kernel TFO detection and safe decisions
- `control/api24.js` — API24 research probes, config, report persistence
- `control/server.js` — API24 endpoints, TFO exposure, WS backpressure/metrics, report endpoint, correctness fixes
- `server/render-control-config.js` — TFO-gated inbounds, VMess/experimental fixes
- `config/runtime.js`, `config/control.json` — new defaults/env overrides
- `api/server.js` — config-apply chain fix
- `tests/optimization-test.js` — new regression suite
- `tests/control-stability.js` — PID/rss measurement fix
- `reports/runtime/control-report.json`, `reports/runtime/api24-research.json` — live JSON evidence
- `backups/tiktunnel-20261129T105001Z.tar.gz` — pre-change backup
