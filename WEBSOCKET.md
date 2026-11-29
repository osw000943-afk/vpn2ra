# WebSocket / VLESS over WSS

With TLS enabled the public port carries HTTPS and `wss://` on the same listener. A single raw TCP listener first classifies the first bytes as TLS, plaintext HTTP/WS, or VLESS, then forwards each stream to the correct backend.

## Public path

```
GET /vpn/<subscription-token>[.<device-id]> HTTP/1.1
Upgrade: websocket
```

The token is the same secret used in the subscription URL. A bad, revoked, expired or quota-exhausted token is rejected before the WebSocket upgrade. The reverse proxy connects to the loopback sing-box WS inbound (`127.0.0.1:23954`) using `ws_path`.

The generated URI is:

```
vless://<uuid>@<host>:<port>?encryption=none&type=ws&path=%2Fvpn%2F<token>&host=<sni>&security=tls&sni=<sni>&alpn=http%2F1.1#<name>
```

When TLS is disabled, the same mux serves plain VLESS TCP and plain HTTP; the URI switches to `type=tcp&security=none` and the dashboard labels it as unencrypted.

## Limits and accounting

`config/control.json` / environment control:

| Setting | Default | Purpose |
|---|---|---|
| `ws_max_payload` | 1048576 | Reject a larger single WS frame with close code 1009 |
| `ws_max_connections` | 2000 | Global open WSS connection cap |
| `ws_max_connections_per_user` | 8 | Per-account cap |
| `ws_handshake_timeout_ms` | 10000 | Upgrade deadline |
| `ws_idle_timeout_ms` | 120000 | Idle connection close (clamped to ≥ 3× heartbeat) |
| `ws_heartbeat_ms` | 20000 | Ping/pong liveness; pings are always sent on OPEN legs to refresh NAT bindings |
| `tcp_keepalive_ms` | 20000 | TCP keepalive on client and upstream sockets |
| `ws_queue_limit`, `ws_queue_bytes` | 64 / 1 MiB | Bounded pre-open queue |
| `ws_flush_ms` | 2000 | Maximum delay before traffic is written to SQLite |

Bytes are counted per direction and flushed to `traffic_usage` and `connection_sessions` from `ws-proxy`, so quota and live speed reflect real tunnel traffic. `GET /api/admin/connections` exposes active pairs and close reasons.

## Tested locally

`node tests/tls-ws-test.js` (with the TLS test stack running) verifies strict CA verification, TLS 1.3, wrong-SNI rejection, HTTPS health, WSS 101, oversized-frame rejection, an 8 MiB VLESS-over-WSS download, UDP DNS through the tunnel, reconnect, and SQLite integrity. Results are written to `reports/runtime/tls-ws-tests.json`.
