# WebSocket Transport Engine — Architecture Report

## 1. Source audit findings (Phase 1)

| Item | Finding |
|---|---|
| VPN Core | `bin/sing-box` 1.14.5, rendered by `server/render-control-config.js` into `config/sing-box.json` (loopback-only VLESS-WS `:23954` and VLESS-TCP `:23955` inbounds). |
| Protocol engine | VLESS. Request header is framed by the client; `control/vless-header.js:4-51` parses it on the server. There is **no payload length prefix** — VLESS is a stream protocol. UDP uses `xudp` inside sing-box. |
| TUN → proxy | TUN exists only in generated **client** profiles (`control/server.js:533-735`). Server has no TUN. Traffic reaches the single public listener via `control/port-mux.js:288-327`. |
| Current transport | TLS/HTTP/WS/VLESS classification in `control/port-mux.js`; WebSocket upgrade + two-leg relay in `control/server.js:2948-3398`. Public client WS → authenticated leg → internal WS `ws://127.0.0.1:23954/vpn` → sing-box. |
| Existing WS support | `ws` 8.23.0. Binary messages are relayed **verbatim** (`server.js:3036,3051,3360-3384`). Limits, heartbeat, backpressure and accounting already exist. |
| iOS Network Extension | **Absent.** No Swift/Xcode target, no Packet Tunnel provider. iOS is served through generated VLESS URIs/profiles (Shadowrocket, V2BOX) and `GET /api/vpn/config` (`APP_API.md:64-91`). |
| Extension seams | (a) `server.js:3306-3347` — replace transport construction while preserving the `pair` contract; (b) `port-mux.js:127` — route to an independent HTTP/upgrade listener; (c) additive module — preferred, zero disruption. |

Decision: implement an **additive, protocol-agnostic module** under `transport/`. The working VPN Core, mux, relay, quota and client profiles are untouched.

## 2. Framing decision (Phase 2)

WebSocket already provides message framing and sing-box already consumes the VLESS header. Therefore the engine **does not invent a second framing protocol**:

- No length prefix, no Base64, no segmentation of VLESS payloads.
- `BinaryFrameEncoder` validates and returns the same `Buffer` reference (zero-copy).
- `BinaryFrameDecoder` accepts `Buffer`, `ArrayBuffer`, views and `Buffer[]` (ws fragment delivery), rejects text frames, and never copies when unnecessary.
- Backpressure is handled with bounded FIFO queues and `bufferedAmount`, not by changing frame boundaries.

## 3. Module diagram

```mermaid
flowchart LR
  subgraph App["VPN application / control plane"]
    CORE["VPN Core (sing-box VLESS)"]
    CFG["TransportConfiguration"]
  end

  subgraph Engine["WebSocketTransportEngine"]
    CM["WebSocketConnectionManager"]
    ENC["BinaryFrameEncoder"]
    DEC["BinaryFrameDecoder"]
    BUF["TransportBufferManager + BufferPool"]
    HM["ConnectionHealthMonitor"]
    RC["ReconnectionController"]
    DG["TransportDiagnostics"]
  end

  subgraph Server["WebSocketTransportServer"]
    AUTH["authenticate() hook"]
    ADM["admission / path / caps"]
    CONN["ServerTransportConnection x N"]
  end

  CORE <-->|"opaque binary"| ADAPTER["VpnCoreAdapter"]
  ADAPTER <-->|"write / data"| Engine
  CFG --> CM
  CFG --> Server
  CM --> ENC
  CM --> DEC
  CM --> BUF
  HM --> CM
  RC --> CM
  CM --> DG
  Server --> ADM
  AUTH --> ADM
  ADM --> CONN
  CONN --> ADAPTER
```

## 4. Responsibility map

| Component | File | Role |
|---|---|---|
| `TransportConfiguration` | `transport/lib/transport-configuration.js` | All Phase 3 fields, independent setters, Basic/Advanced validation, effective clamping. |
| `BinaryFrameEncoder` / `BinaryFrameDecoder` | `transport/lib/binary-frame-codec.js` | Binary-only, order-preserving, no Base64, partial-fragment handling. |
| `TransportBufferManager` / `BufferPool` | `transport/lib/transport-buffer-manager.js` | Bounded FIFO, high-water backpressure, explicit release, small-buffer reuse. |
| `ConnectionHealthMonitor` | `transport/lib/connection-health-monitor.js` | Keepalive, ping/pong, idle/heartbeat timeout, four distinct link states. |
| `ReconnectionController` | `transport/lib/reconnection-controller.js` | Exponential backoff + jitter, attempt cap, reset, cancellation. |
| `TransportDiagnostics` | `transport/lib/transport-diagnostics.js` | Counters, close reasons, latency samples, bounded event ring with redaction. |
| `WebSocketConnectionManager` | `transport/lib/connection-manager.js` | Single WS lifecycle, timeout, cancellation, TLS/SNI/ALPN/Host, TCP_NODELAY. |
| `WebSocketTransportEngine` | `transport/lib/transport-engine.js` | Orchestration, bidirectional flow, reconnect queue preservation. |
| `WebSocketTransportServer` | `transport/lib/transport-server.js` | HTTP Upgrade, auth hook, path allow-list, caps, frame limit, multi-client, safe logging. |
| `VpnCoreAdapter` | `transport/adapters/vpn-core-adapter.js` | Protocol-agnostic bridge to a data plane; can create a per-session loopback upstream. |

## 5. End-to-end data flow with the new engine (additive)

```
TUN -> sing-box client (VLESS header + binary WS frames)
    -> port-mux public listener (:80/:23952)
    -> existing Fastify upgrade (unchanged)
    -> [existing relay OR WebSocketTransportServer]
    -> VpnCoreAdapter (opaque Buffer, no framing change)
    -> internal WS / core data plane -> sing-box vless-ws-in -> direct
```

The adapter writes the **same bytes** the current relay writes. No VPN API, URI, quota rule or database schema changes.

## 6. State model (Phase 6)

`ConnectionHealthMonitor.status()` never reports "Connected" from a socket event alone:

| State | Condition |
|---|---|
| `websocket_open` | WS 101 handshake completed |
| `tunnel_ready` | adapter/core explicitly confirmed initialization |
| `internet_reachable` | an explicit reachability signal was supplied |
| `traffic_forwarding` | bytes actually forwarded in both directions |
| `degraded` | heartbeat missed, socket still open |
| `closed` | stopped or reconnect exhausted |

Confirmations are set only by `confirmTunnel()`, `confirmInternet()`, `confirmTraffic()` (or adapter equivalents) and are cleared on close. This prevents the false "connected" state.

## 7. Reliability and cancellation

- Writes during a disconnect stay in the bounded FIFO and are pumped on the next open — no data loss across reconnect.
- `AbortSignal` or `stop()`/`terminate()` cancels pending connects, timers, reconnection and releases buffers.
- Network changes are handled by `engine.retarget({ serverAddress, serverPort })`; the engine reconnects to the new endpoint with the same queue.
- Heartbeat pings are also sent on idle OPEN legs to refresh NAT bindings (safe for iOS clients that ignore WS control frames); real data also counts as liveness.

## 8. Performance decisions (Phase 5)

- Zero-copy encoder; decoder copies only for multi-fragment messages.
- TCP_NODELAY enabled on the WS socket; TCP keepalive on the NAT-facing leg.
- `perMessageDeflate: false` — VPN payload is already compressed/encrypted; WS compression adds CPU and latency.
- No Mux, no TCP optimisation, no buffer-size auto-tuning enabled by default. All such changes require benchmark evidence (see `BENCHMARK.md`).

## 9. Compatibility

- No existing file is modified except `package.json` (two new test scripts and one `test:all` entry).
- Static source-inspection tests (`tests/vpn-architecture-test.js`, `tests/final-hardening-test.js`) remain green: all original code text is intact.
- The existing relay remains authoritative for production traffic; the new server/engine are opt-in.
