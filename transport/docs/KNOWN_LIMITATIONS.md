# Known Limitations

## Technical limits reported before implementing alternatives

1. **No iOS Network Extension in this repository.** There is no Swift/Xcode target, Packet Tunnel entitlement or `NEPacketTunnelProvider`. A true iOS system VPN cannot be implemented here. The existing solution — generated VLESS URIs/profiles for Shadowrocket/V2BOX plus `GET /api/vpn/config` — remains unchanged. No proxy/"spoofing" mechanism was introduced.
2. **The engine is server-side Node.js.** It cannot be linked directly into an iOS app. The client side of the tunnel is still sing-box/Shadowrocket consuming standard VLESS-WS configuration.
3. **Framing is intentionally not invented.** VLESS has no payload length prefix and WebSocket already frames messages. The engine therefore cannot add reliability, retransmission or ordering beyond what TCP/WS provide. Adding a custom framing layer would break compatibility with existing clients and is explicitly out of scope.
4. **TCP-over-TCP remains.** VLESS-over-WS carries TCP inside TCP, so latency spikes and head-of-line blocking under loss are inherent. Mux and TCP optimisations are **not** enabled by default and require benchmark evidence on the target network.
5. **Reconnect preserves queued writes, not the TCP session.** A reconnect is a new WS/VLESS session; in-flight bytes held by the bounded queue survive, but bytes already lost inside TCP cannot be recovered by the transport. Quota/live stats in the existing control plane still treat reconnect as a new session.
6. **Loopback benchmark only.** `BENCHMARK.md` measures a local echo server, not the VPS, TLS termination, mux, sing-box or a carrier path. It cannot validate real latency, throughput under loss, or carrier billing behaviour.
7. **Packet loss is not emulated at the IP layer.** Tests cover server disconnect, reconnect, slow echo and DNS/TLS failure. Real IP packet loss must be tested on the target network with the existing `tls-ws-test.js` / `ws-domain-diagnostics.js` stack.
8. **Wi-Fi ↔ Cellular is simulated via `retarget()`**, not by an OS network-change API. On a real device the OS/sing-box must trigger the retarget; the engine exposes the primitive but does not own the platform notification.
9. **In-memory rate limiting and diagnostics are per-process.** Multiple ingress processes need a shared limiter for connection caps to be global.
10. **`maxFrameBytes` must match the VPN Core limit.** The loopback adapter inherits `control.ws_max_payload` (1 MiB); raising the engine limit alone does not raise sing-box's limit.
11. **The independent server is opt-in.** The production relay in `control/server.js` is untouched. Wiring the new server into production requires updating the static source-inspection tests (`vpn-architecture-test.js`, `final-hardening-test.js`) because they assert on the original code text.
12. **No new certificate material is shipped.** TLS tests generate a throwaway self-signed certificate in `tests/runtime/`; production must use its own valid certificate and SNI.

## Global wrapping limitations

13. **No physical server registry exists.** Servers are virtual nodes from `SERVER_META` (`main`, `gaming`). A `personal` type is reserved but not implemented in the registry; wrapping for it is ready but cannot be exercised until such a node type is added.
14. **Two legacy subscription builders are independent** (`subscriptions/render.js`, `api/server.js:buildUri()`). The control-server subscription path is wrapped; the standalone legacy service is not. Use the control server's `/api/sub/:token` for wrapped clients.
15. **VMess experimental URI is not wrapped.** `experimentalUri()` VMess branch emits base64 JSON and is testing-only; VLESS experimental is wrapped.
16. **`.env` changes require a process restart.** Admin API overrides take effect immediately for newly generated configs but do not rewrite `.env`.
17. **Wrapper config is read from DB on each transform call.** This is intentional (immediate admin effect) but adds a small per-config-generation cost (~0.6 ms measured); it is not a per-packet cost.
18. **`WRAPPER_MAX_FRAME_SIZE` must match `ws_max_payload`** on the VPN Core; raising only the wrapper value will not raise sing-box's limit.
