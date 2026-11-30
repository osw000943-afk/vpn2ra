# Configuration

Precedence: real process environment > `.env` > `config/env` > `config/control.json` / `config/settings.json`. No hostname, certificate path or SNI is hardcoded in source.

## Files

| File | Purpose | Sensitivity |
|---|---|---|
| `config/runtime.js` | merges all sources into the effective runtime config | low |
| `config/control.json` | transport, TLS, WS, mux, DB and probe defaults | low |
| `config/env` / `.env` | host, port, credentials and TLS overrides | `.env` is secret, chmod 600 |
| `config/settings.json` | legacy bind/API settings | low |
| `config/sing-box.json` | generated server config with active UUIDs | sensitive, gitignored |
| `config/tls/` | production certificate/key when installed | **secret**, chmod 600 |
| `database/control.db` | accounts, tokens, traffic, audit events | sensitive, gitignored |

## Public transport

`public_transport: auto` chooses:

- `ws` when a valid TLS certificate is present (HTTPS and WSS on the single public port);
- `tcp` otherwise (plain VLESS TCP and plain HTTP, clearly labelled unencrypted).

Force with `TIKTUNNEL_PUBLIC_TRANSPORT=ws|tcp` or the matching JSON key. `tls_enabled: auto` likewise follows certificate availability; explicit `1|0` overrides it. Invalid certificates stop startup rather than degrade to plaintext.

## Key environment variables

| Variable | Meaning |
|---|---|
| `ADMIN_USERNAME`, `ADMIN_PASSWORD` | seeded admin (bcrypt hash only) |
| `SERVER_HOST`, `SERVER_PORT` | public host and single public port |
| `TIKTUNNEL_PUBLIC_TRANSPORT` | `auto`, `ws`, `tcp` |
| `TIKTUNNEL_TLS_ENABLED` | `auto`, `1`, `0` |
| `TIKTUNNEL_TLS_CERT`, `TIKTUNNEL_TLS_KEY` | PEM paths, relative to repo root allowed |
| `TIKTUNNEL_TLS_HOSTNAME`, `TIKTUNNEL_TLS_HOSTNAMES` | SNI allow-list; must match certificate SAN |
| `TIKTUNNEL_PUBLIC_HTTPS_HOST` | host written into WSS URIs |
| `TIKTUNNEL_WS_PATH` | WebSocket path prefix (default `/vpn`) |
| `TIKTUNNEL_WS_MAX_PAYLOAD` | max single frame, default 1 MiB |
| `TIKTUNNEL_WS_MAX_CONNECTIONS`, `TIKTUNNEL_WS_MAX_CONNECTIONS_PER_USER` | connection caps |
| `TIKTUNNEL_WS_IDLE_TIMEOUT_MS`, `TIKTUNNEL_WS_HEARTBEAT_MS` | liveness (defaults 120000 / 20000 ms; heartbeat is clamped to ≤ idle/3) |
| `TIKTUNNEL_TCP_KEEPALIVE_MS` | TCP keepalive on NAT-facing sockets, default 20000 ms |
| `TIKTUNNEL_SSE_HEARTBEAT_MS` | dashboard SSE keep-alive comment, default 15000 ms |
| `TIKTUNNEL_WS_FLUSH_MS` | upper bound for traffic DB flush |
| `TIKTUNNEL_MUX_MAX_CONNECTIONS`, `TIKTUNNEL_MUX_CLASSIFY_TIMEOUT_MS` | mux limits |
| `TIKTUNNEL_DB_PATH` | SQLite file |
| `TIKTUNNEL_PROBE_ENDPOINTS` | comma-separated `host:port` for real TCP probes |
| `TIKTUNNEL_PATH_TARGETS` | optional comma-separated allowlisted `host[:port]` targets for server-side path discovery |
| `TIKTUNNEL_PATH_MAX_HOPS` | cap for server-side traceroute, clamped to 24 |
| `TIKTUNNEL_DEV_CONTROLS` | opt out of local VPN lifecycle controls; public endpoints are always read-only |
| `MAX_USERS` | active friend cap |
| `TIKTUNNEL_NO_WATCHDOG` | `1` disables watchdog |

See `TLS.md` and `WEBSOCKET.md` for validation details and connection semantics.

## Port layout

| Port | Bind | Use |
|---|---|---|
| `app_port` / `SERVER_PORT` (23952) | `0.0.0.0` | public TLS/HTTPS/WSS or plaintext VLESS/HTTP |
| `app_internal_port` (23950) | `127.0.0.1` | Fastify internal health/admin |
| `singbox_ws_port` (23954) | `127.0.0.1` | sing-box VLESS-over-WS |
| `vless_tcp_port` (23955) | `127.0.0.1` | sing-box VLESS TCP |

## Applying changes

```bash
bin/sing-box check -c config/sing-box.json
bash scripts/restart.sh
bash scripts/status.sh
bash scripts/health-check.sh
```

`server/render-control-config.js` regenerates the sing-box server config from active, unexpired, non-exhausted users only. The TUN MTU is configurable via `TIKTUNNEL_TUN_MTU` and defaults to 1400.
