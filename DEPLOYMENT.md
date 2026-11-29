# Deployment

The service is rootless and needs only Node ≥ 22.5 and the bundled sing-box binary. It runs under `setsid/nohup` with a watchdog; no sudo, systemd, or Docker is assumed.

## Fresh install

```bash
cp .env.example .env
# set ADMIN_USERNAME, ADMIN_PASSWORD, and your real public hostname
bash scripts/install.sh
bash scripts/start.sh
bash scripts/status.sh
bash scripts/health-check.sh
```

`scripts/install.sh` downloads the pinned sing-box release, checks for a production certificate; `scripts/start.sh` validates it, and refuses to weaken TLS. For a real deployment, install a CA-signed certificate for the public hostname and configure the TLS variables in `TLS.md`. A self-signed certificate is only acceptable for local tests and is never trusted by the client code.

## Port layout

| Port | Bind | Use |
|---|---|---|
| `app_port` (default 23952) | `0.0.0.0` | Single public port: TLS/HTTPS/WSS or plaintext VLESS/HTTP |
| `app_internal_port` (23950) | `127.0.0.1` | Fastify internal health/admin |
| `singbox_ws_port` (23954) | `127.0.0.1` | sing-box VLESS-over-WS inbound |
| `vless_tcp_port` (23955) | `127.0.0.1` | sing-box VLESS TCP inbound |

Only `app_port` should be exposed. The internal ports must remain loopback-only.

## Operations

```bash
bash scripts/restart.sh
bash scripts/backup.sh        # SQLite VACUUM INTO + checksum
bash scripts/restore.sh <backup>
bash scripts/renew-cert.sh    # reload after certificate renewal
bash scripts/benchmark.sh     # real measurements only
```

`scripts/status.sh` prints both the configured mode from the current environment and the mode observed in `logs/mux-status.json`, so a process started with inline environment overrides cannot be misreported.

## What was not tested here

No public domain, CA-signed production certificate, external client device, or provider port-mapping control was available in this workspace. TLS/WSS was validated locally with a TEST ONLY certificate. Production exposure and iOS/Shadowrocket end-to-end remain NOT TESTED until deployed on the real host.
