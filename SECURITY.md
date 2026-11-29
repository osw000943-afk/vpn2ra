# SECURITY.md

| Control | Implementation |
|---|---|
| Password hashing | bcryptjs cost 12 (`admins`, `users`); no plaintext column. Admin credentials are read from `ADMIN_USERNAME`/`ADMIN_PASSWORD` in `.env` and synced at startup; no first-run setup endpoint or screen exists. |
| Session | random 256-bit id, DB-backed, expiry 2 h admin / 12 h friend, HttpOnly + SameSite=Strict cookie (`Secure` when `cookie_secure=true`) |
| CSRF | double-submit token returned by login/setup, required as `x-csrf-token` on all admin writes |
| RBAC | `/api/admin/*` admin only; `/api/friend/*` friend only; friend cannot read other user records |
| Login abuse | 10 attempts / 5 min / IP, generic error, audit on failure |
| General rate limit | 180 requests/min/IP on `/api/*` |
| Input validation | username regex, password length/complexity, quota range, expiry parsing, token regex by DB lookup |
| Headers | `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, strict-ish CSP |
| Subscription | 192-bit random token; WS path contains that token; revoked/exhausted → 404 and socket destroyed |
| Secrets | `config/secrets.env` chmod 600 and gitignored; no UUID/token/password in logs or reports |
| TLS | terminated by the built-in mux using a validated CA-signed certificate; strict SNI allow-list, TLS 1.2–1.3, no disabled verification; invalid cert stops startup |
| Audit | account, quota, password, login and enforcement events in `audit_logs` |

## Deployment checklist

1. Install a valid certificate for the public hostname; see `TLS.md`. `cookie_secure` follows TLS automatically in `auto` mode.
2. Keep only the single mux port public; the Fastify and sing-box ports stay on loopback.
3. Rotate admin/friend passwords after first setup and after restoring backups.
4. Back up `database/control.db` before VPN/config changes (`scripts/backup.sh`).
5. Confirm the hosting provider's policy before exposing a VPN service.

## Known gaps

- Local TLS tests use a TEST ONLY certificate; production TLS with a public CA and external client device is NOT TESTED in this workspace.
- Plain TCP mode is unencrypted by design and must not be presented as a secure VPN.
- CSRF token lives in `sessionStorage`; consider a non-CDN-hosted Chart.js build if you require a stricter CSP.
