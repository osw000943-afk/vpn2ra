# Performance

All numbers below are real, local loopback measurements. Raw data: `reports/runtime/network-benchmark.baseline.json` (before changes), `network-benchmark.tcp.json` (post-change TCP), `network-benchmark.tls.json` (post-change HTTPS), `tls-ws-benchmark.json` (WSS tunnel), and `control-performance.json` / `control-stability.json`.

## Before vs after (same host, loopback)

| Mode | API median | Download median | Host CPU | RAM used |
|---|---|---|---|---|
| Baseline TCP | 1.19 ms | 974.92 Mbps | 36.79% | 2,784,420 kB |
| Post-change TCP | 0.95 ms | 1201.19 Mbps | 50.00% | 2,894,332 kB |
| Post-change HTTPS | 1.26 ms | 714.32 Mbps | 20.40% | 2,848,000 kB |

CPU/RAM are process-host snapshots taken by the API and vary with concurrent test load. No synthetic throughput is reported.

## TLS / WSS (TEST certificate, 4 x 8 MiB)

| Metric | Median |
|---|---|
| HTTPS API RTT | 0.92 ms |
| TLS 1.3 handshake | 3.76 ms |
| WSS upgrade | 9.48 ms |
| VLESS-over-WSS download | 777.15 Mbps |
| App CPU during transfer (API + mux + sing-box) | 47.39% |
| RAM used | 2,858,548 kB |

App CPU excludes the `curl` and Python test harness. TLS adds handshake cost but keeps the tunnel on one encrypted public port.

## Earlier loopback proxy tests

| Scenario | CPU | RAM | Throughput | Latency |
|---|---|---|---|---|
| Idle | — | sing-box ~53 MB, API ~81 MB | — | — |
| 1 WS VLESS client, 8 MiB | 85.71% | +1.2 MB | 1001.62 Mbit/s | 67 ms |
| 2 WS VLESS clients, 16 MiB | 92.31% | +0.18 MB | 979.69 Mbit/s | 55–82 ms |
| 126 s stability, 2 clients | avg 30.33% | stable | 24/24 transfers OK | — |

## Limits

These are loopback upper bounds on a 2-vCPU host, not Internet speeds and not a substitute for an external client test. The desired `<100 ms` client latency target is not claimed: only server-side TCP probes to configured endpoints were measured. With TLS disabled, `public_transport=tcp` is explicitly unencrypted.
