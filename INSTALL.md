# Install

This project is rootless: Node ≥ 22.5, Linux x64, and a user-writable workspace. No sudo/root/Docker/systemd is assumed.

```bash
cp .env.example .env
# set ADMIN_USERNAME, ADMIN_PASSWORD, SERVER_HOST, SERVER_PORT
bash scripts/install.sh
bash scripts/start.sh
bash scripts/status.sh
bash scripts/health-check.sh
```

`scripts/install.sh` downloads the pinned sing-box binary and checks for a production certificate; `scripts/start.sh` validates it. For TLS, install a CA-signed certificate for the public hostname and follow `TLS.md`; `public_transport=auto` then selects WSS automatically. Without a certificate the service runs plain VLESS TCP and says so explicitly.

Ports are described in `DEPLOYMENT.md`. Only the single mux port should be exposed; all other listeners stay on loopback.

Operational commands:

```bash
bash scripts/restart.sh
bash scripts/backup.sh
bash scripts/restore.sh <backup>
bash scripts/renew-cert.sh
bash scripts/benchmark.sh
```

For a provider startup command, use `bash scripts/bootstrap.sh && bash scripts/start.sh` (or `sh ...`; every management script is now POSIX-sh compatible). Do **not** pass a comma-separated package list to `npm install`; `scripts/npm-install.sh` validates `package.json`/`package-lock.json` with `JSON.parse` and installs with `npm ci`, so empty elements such as `ws, , bcryptjs, fastify, ,` cannot reach npm.

Historical notes about an earlier provider/tunnel environment remain in `CONNECTIVITY_AUDIT.md` and are no longer the active transport design.
