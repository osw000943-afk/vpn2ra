# Benchmark Results

Command: `npm run bench:transport` (`node tests/transport-benchmark.js`).
Raw data: `reports/runtime/transport-benchmark.json`.

## Method

- One local `ws` echo `WebSocketServer` shared by both runs (same host, port, TLS off, binary frames).
- **Current transport**: raw `ws` client using `socket.send(buffer, { binary: true })` — the same send path used by the existing relay (`control/server.js:3036`).
- **Engine**: `WebSocketTransportEngine` with the same binary payloads and endpoint.
- Warm-up: none beyond 6 connect samples. RTT: 100 × 1000-byte frames. Throughput: 24 × 256 KiB chunks.
- CPU/RSS are not used to claim parity; only measured timing and byte counts are reported.
- Real measurements on loopback only. No synthetic values. This is a transport microbenchmark, **not** an end-to-end VPN or carrier-network benchmark.

## Results (measured 2026-11-30)

| Metric | Current raw `ws` | Engine | Ratio (engine/current) |
|---|---|---|---|
| Connect median | 2.812 ms | 2.374 ms | 0.844 |
| Round-trip median | 0.346 ms | 0.444 ms | 1.283 |
| Throughput median | 843 Mbps | 1558 Mbps | 1.848 |
| WS frame overhead / frame | 14 bytes | 14 bytes | equal |

Ratios vary between runs because both share one event loop and the machine load changes; the JSON report contains the exact measured values of the final run. Frame overhead equality is the stable result: the engine adds **zero bytes** to the wire.

## Interpretation

- The engine does not impose a measurable wire-cost: frame overhead is identical, confirming there is no extra framing layer.
- Small-frame RTT can be slightly higher because the engine adds queue/pump scheduling; throughput can be higher because the bounded pump batches sends without blocking on each callback.
- Neither result justifies enabling Mux, TLS-offload tricks or TCP tuning by default. Those remain opt-in pending a real-network A/B benchmark with the same server and carrier conditions (Phase 5 requirement).

## Recommended follow-up

1. Run `bash scripts/benchmark.sh` and `node tests/tls-ws-test.js` on the target VPS with TLS/WSS active.
2. Compare `type=ws` vs `type=tcp` under identical traffic, measuring app CPU (`/proc/<pid>/stat`), RSS and live speed from `GET /api/net/*`.
3. Only then consider changing buffer sizes or enabling any multiplexing.
