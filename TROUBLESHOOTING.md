# TROUBLESHOOTING.md

Follow this order; never reapply the same failed fix three times without changing approach.

1. Read `logs/api.log`, `logs/sing-box-stdout.log`, `logs/watchdog.log`, `logs/manage.log`, `logs/health-check.log`. No UUID/token/password is written there.
2. `./scripts/status.sh` and `./scripts/health-check.sh`.
3. `bin/sing-box check -c config/sing-box.json`. On failure restore `backups/sing-box.last.json`, fix, re-render with `node server/render-control-config.js`.
4. `./scripts/backup.sh` before edits.
5. `./scripts/restart.sh`, then rerun the specific test (`node tests/control-test.js`).

## Symptoms

| Symptom | Cause / fix |
|---|---|
| Login page keeps loading / cannot log in as admin | `ADMIN_USERNAME`/`ADMIN_PASSWORD` missing or placeholder in `.env`; startup fails with an explicit message. Set real values and restart; credentials are synced from `.env` at every start |
| Friend cannot log in | password not set on imported account (legacy users have no password) — admin must use **Reset password** |
| Friend login blocked after attempts | rate limit 10/5 min; wait or use another IP |
| Admin POST returns 401 | missing `x-csrf-token`; log in again to get a fresh CSRF token |
| Friend API returns 401 | friend session expired (12 h) or admin endpoint attempted |
| WS proxy drops immediately | subscription token missing/exhausted/revoked or `config/control.json` `vpn_mode` not `ws`; check `/api/friend/vpn` |
| VLESS client gets EOF | ensure client path equals `/vpn/<token>` from `/api/friend/subscription`; queue buffers were added for upstreamopen races |
| Quota not enforced yet | worker interval is 10 s; check `audit_logs` for `quota_exhausted`, then re-enable/top up |
| `ENOENT ... fullchain.pem` / `privkey.pem` | check real `$HOME` and `TIKTUNNEL_TLS_CERT/KEY`; the service never fabricates a certificate. Copy a valid CA-signed cert/key into a HOME-relative path, `chmod 600` owned by the service user, then run `bash scripts/cert-check.sh` |
| TLS handshake fails | check `bash scripts/cert-check.sh`, `TIKTUNNEL_TLS_CERT/KEY`, expiry, key match and SAN coverage of `TIKTUNNEL_TLS_HOSTNAME`. Bad certs stop startup by design |
| WSS upgrade returns non-101 | verify `/api/transport`, token validity, `ws_path`, SNI/Host header; see `logs/port-mux.log` and `/api/admin/connections` |
| `npm error EINVALIDTAGNAME` / `Invalid tag name ","` | a startup command is building a package list by string concatenation. Delete that logic and run `sh scripts/npm-install.sh` (or `bash scripts/bootstrap.sh`). The repo itself uses `npm ci` from `package-lock.json` and never parses a package string |
| `/bin/sh: Syntax error: "(" unexpected` | a bash-only construct was executed by `/bin/sh`. Management scripts are now POSIX-sh compatible (`set -eu`, `.` instead of `source`, no bash arrays or `${BASH_SOURCE[0]}` outside a bash check); invoke them as `sh scripts/<name>.sh` or `bash scripts/<name>.sh` |
| Public port refused | check provider port mapping/firewall and that `scripts/status.sh` shows mux listening |
| Watchdog restart churn | `logs/applying.lock` suppresses checks during config changes; verify lock is removed after a failed apply |

## Limits that cannot be fixed here

- No public domain, CA-signed production certificate, or provider port-mapping control was available in this workspace.
- TLS/WSS was validated locally with a TEST ONLY certificate; public TLS and external client path are NOT TESTED.
- No iOS device for Shadowrocket tests.
- Long external stability test not run; local smoke only.
