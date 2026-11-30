# Deployment

## Architecture (three distinct roles)

| Role | Runs where | Notes |
|---|---|---|
| **Management website** | Same VPS as the VPN core (Fastify on `127.0.0.1:23950`, exposed through the single public port by `control/port-mux.js`) | Admin/friend dashboards, quotas, monitoring, "Khớp cài đặt". It manages and configures the core; it is not a VPN client. |
| **VPN Core** | **VPS only** (`sing-box` on loopback `23954`/`23955` + `port-mux` on the public port) | Never install it on localhost or an end-user machine. `vn-hn.cldcode.host:23952` is the preferred public endpoint. |
| **VPN Client** | iPhone/iPad (Shadowrocket or V2BOX) | Gets its config from "Khớp cài đặt"; connects to the **public** endpoint, never to `localhost`, `127.0.0.1` or a LAN IP. |

Internal loopback ports are fine **inside the VPS**. They must never appear in a client config.

This workspace is a **local development copy** with its own SQLite DB. Its `SERVER_HOST=127.0.0.1` is only for local tests; do not deploy that value.

## Preflight (read-only)

```bash
npm run vps:preflight
# or: VPS_HOST=vn-hn.cldcode.host VPS_PORT=23952 bash scripts/vps-preflight.sh
```

It checks DNS, TCP, `/health`, `/api` discovery, endpoint privacy and whether local SSH material exists. It never changes SSH, firewall, network settings or the remote filesystem.

## Deploy on the VPS

The service is rootless: Node ≥ 22.5 and the bundled sing-box binary, `setsid/nohup` + watchdog, no sudo/systemd/Docker required.

```bash
cp .env.example .env
# Set ADMIN_USERNAME, a real ADMIN_PASSWORD, and SERVER_HOST=vn-hn.cldcode.host
# Keep TIKTUNNEL_REQUIRE_PUBLIC_ENDPOINT=1
bash scripts/install.sh
bash scripts/start.sh
bash scripts/status.sh
bash scripts/health-check.sh
```

`TIKTUNNEL_REQUIRE_PUBLIC_ENDPOINT=1` makes the control layer **refuse to mint client configs** (VLESS URI and "Khớp cài đặt") while the configured host is loopback/private. A missing public host is an error, not a silent fallback to `localhost`.

Deploy this exact codebase **and the same `database/control.db`** so the UUIDs/tokens served by the VPS match the accounts in the dashboard. A different DB produces configs that the remote core rejects (documented in `CONNECTIVITY_AUDIT.md`).

## Port layout

| Port | Bind | Use |
|---|---|---|
| `app_port` (23952) | `0.0.0.0` | Single public port: VLESS/HTTP, optional HTTPS/WSS |
| `app_internal_port` (23950) | `127.0.0.1` | Fastify internal health/admin |
| `singbox_ws_port` (23954) | `127.0.0.1` | sing-box VLESS-over-WS inbound |
| `vless_tcp_port` (23955) | `127.0.0.1` | sing-box VLESS TCP inbound |

Only `app_port` should be exposed. Internal ports stay loopback-only.

## Client transport on restricted forwarders

Some providers forward raw TCP but drop WebSocket Upgrade. The control layer probes the public endpoint at startup (using an active subscription token) and, if the upgrade fails, generates **VLESS TCP** client configs instead of VLESS-WS. `/api` exposes `client_endpoint` and `ws_upgrade`; `/api/friend/servers` exposes `vpn_server.client`. No server/port/API setting is changed by this fallback.

## Cloud VPN lifecycle boundary

Admin → **Monitoring → VPN Core** is read-only for a public endpoint. Production lifecycle management must be performed by the cloud provider or an external infrastructure control plane; this repository does not yet include a remote multi-server orchestration adapter.

The legacy local lifecycle endpoints are development-only. They return `404 dev_controls_disabled` for every public endpoint, even if the flag is set. Private/loopback development keeps existing lifecycle behavior unless `TIKTUNNEL_DEV_CONTROLS=0` is explicitly set; the production sample sets it to `0`. This gate applies to both the admin+CSRF health endpoint and start/stop/restart writes. When enabled, fixed allow-listed scripts affect only the current development VPS; no SSH keys, firewall rules or network configuration are touched.

## External client verification (required before acceptance)

1. On the VPS, confirm `public_endpoint` in `GET /api` is `tcp://vn-hn.cldcode.host:23952` (or the configured public host) — **not** localhost/LAN.
2. Log into the dashboard on the VPS with the deployed DB, open Servers → **Khớp cài đặt**, choose Shadowrocket and V2BOX, and export. Verify the URI host matches the public endpoint.
3. On a real iPhone outside the VPS network, import via Shadowrocket and via V2BOX, then connect and confirm traffic appears in **Data Usage** and **Device Activity**.
4. Run `npm run test:core` / `npm run test:app` on the VPS and `npm run test:vpn-architecture` for endpoint/lifecycle checks.

Step 3 cannot be performed from this workspace; it must be done by the operator on a real device.

## Operations

```bash
bash scripts/restart.sh
bash scripts/backup.sh        # SQLite VACUUM INTO + checksum
bash scripts/restore.sh <backup>
bash scripts/renew-cert.sh    # reload after certificate renewal
bash scripts/benchmark.sh     # real measurements only
```

## What was not tested here

No external iOS device, provider port-mapping control, or permission to modify SSH/firewall/network was available in this workspace. Production exposure and end-to-end client connectivity remain NOT TESTED until deployed and verified on the real host.
