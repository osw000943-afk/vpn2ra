# TikTunnl — Stabilization, Connection Repair & UI Completion

Date: 2026-12-01 · Scope: `control/`, `web/`, `tests/`, transport docs.
No push, no deploy, no data deletion. Nothing was removed from the database or config.

## 1. Findings (root cause → fix)

### CRITICAL

**C1. Global WS wrapper destroyed the per-user token (tunnel died right after the handshake).**
`control/global-wrapper.js` replaced the client WS path with a fixed `cfg.path`
(`/vpn/wrapped`). The server authenticates a WS upgrade by the token in the last
path segment, so every wrapped client was rejected (`unauthorized`) while the
server still reported the transport as healthy — the classic "connects, then no
Internet" symptom. It also dropped the `.deviceId` suffix.
Fix: the wrapper path is now a **prefix** (`wrappedPath()`), the token + device
suffix survive (`applyUri`/`applyConnectionConfig` take the final path), and the
upgrade handler resolves the token from the **last** segment
(`control/server.js`), so `/vpn/<token>` and `/vpn/wrapped/vpn/<token>` both work.
Proven end-to-end by `tests/wrapper-token-e2e-test.js`.

**C2. Wrapper forced WS on a plain-TCP public port.**
With `public_transport=tcp` and no TLS, the wrapper rewrote `net` to `ws`,
contradicting the configured public transport and the documented invariant
(`VMess URI uses TCP transport without TLS on public port`). Fix: `wrapperActive()`
applies the wrapper only when the public endpoint is `ws` **and** TLS-terminated;
otherwise it is inert and `/api/admin/wrapper` reports
`effective.reason = public_transport_not_ws | public_tls_disabled`.

**C3. Idle-but-healthy tunnel was classified as dead → client reconnect loop.**
The health model used payload traffic recency as socket liveness, so a tunnel
with no browsing traffic for 30–60 s was reported `NO_TRAFFIC`/`reconnecting` and
the client tore down a perfectly good tunnel. Fix: the server now exposes
`last_liveness_at` (WS pong/frame, per live pair), `connection-state.derive()`
accepts `lastLivenessAt`, and an open socket that answers keepalives is
`connected` with cause `tunnel_idle` (health `ONLINE`).

**C4. `NO_TRAFFIC` was reported for accounts with no live socket at all.**
`quietStale` did not require an open socket, so every idle account with historic
bytes looked like a broken tunnel. Fix: `quietStale` now requires
`wsOpen === true` **and** stale keepalives.

### HIGH

**H1. Admin dashboard polled a friend-only endpoint → permanent "Server unreachable".**
`startVpnMonitor()` called `/api/vpn/status` for every role; admins get `403`.
Fix: role-aware monitor — friends poll `/api/vpn/status`, admins poll
`/api/admin/vpn/status` + `/health` and surface VPN-core state.

**H2. Client VPN monitor stopped monitoring after the first success.**
`vpnReconnect()` cleared its timer on success, so "connected but dead" could never
be detected. Fix: continuous polling (`15 s` healthy, `30 s` idle, backoff on
failure), single timer, no parallel loops.

**H3. Duplicate `showMfaScreen()` — the second definition silently won.**
Removed the stale copy; the styled MFA screen is the only one. `loginSubmitting`
is now reset on returning to the login screen (previously the login button became
permanently dead after cancelling MFA).

**H4. Drawer sub-menus were unreachable.**
The delegated handler matched `[data-section-btn]` and closed the drawer, and the
section handler also navigated + closed for collapsed groups. Fix: accordion
expand/collapse keeps the drawer open; only a route selection (`[data-tab]`)
closes it.

**H5. Drawer focus management silently disabled.**
`focusables()` filtered on `offsetParent !== null`, which is always `null` for
`position:fixed` elements → empty list → no initial focus, no focus trap. Fixed
with `getClientRects().length > 0`; the drawer also starts `inert`/`aria-hidden`
so hidden nav cannot be tabbed into.

**H6. Two writers for the connection chip.**
A 20 s `refreshHeaderStatus` poller raced the VPN monitor on the same DOM node.
The chip now has exactly one writer (`setVpnState`); the helper only sets the
tooltip.

### MEDIUM

* Login form leaked raw backend text (`HTTP 500`, `request_timeout`, internal
  reasons) to users → mapped to fixed Vietnamese messages (401/429/5xx/timeout).
* MFA error path also leaked raw text → fixed.
* Auth card could be clipped by the iOS keyboard (`place-items:center` +
  `overflow:auto`) → `margin:auto` keeps it centred but scrollable.
* `api()` errors carried no HTTP status → `err.status` added (used by the login
  and monitor error mapping).
* CSS: dead `display:none` defaults for `.drawer-close`/`.menu-btn`, duplicated
  `.sidebar-backdrop.show` → consolidated; backdrop fade added; drawer list gets
  `-webkit-overflow-scrolling:touch` + `overscroll-behavior:contain`.
* Test harness crashed the whole suite on a missing `bin/sing-box`
  (unhandled `'error'` event) and on a missing rendered core config → guarded and
  reported as `SKIP`.

### LOW / TEST-ONLY

* Three assertions were stale relative to the shipped UI/DB code and were
  corrected (not silenced): servers-page section order, `api(\`/api/network/path\`)`
  template-literal form, and a multi-line `UPDATE ... WHERE id=?` regex.
* One assertion depended on a public endpoint (`Shadowrocket import marked
  ready`); on a loopback test host it is now an explicit `SKIP` instead of a
  false `FAIL`.

## 2. Files changed

| File | Change |
|---|---|
| `control/global-wrapper.js` | prefix-preserving path join; `meta.path`/`meta.wsPath` |
| `control/connection-state.js` | liveness-aware `derive`/`healthState` |
| `control/server.js` | `wrapperActive()`, token from last segment, `last_liveness_at`, wrapper `effective` diagnostics, wrapper-aware capability probe |
| `web/app.js` | VPN monitor rewrite (states, backoff+jitter, online/offline, single timer), drawer fixes, login/MFA fixes, single chip writer |
| `web/style.css` | drawer/backdrop/auth polish, duplicate-rule cleanup |
| `tests/connection-repair-test.js` | **new** — 35 regressions |
| `tests/wrapper-token-e2e-test.js` | **new** — isolated server, real WS upgrades |
| `tests/control-test.js` | honest SKIPs, no crash on missing core |
| `tests/{global-wrapper,config-export,vpn-architecture,final-hardening,account-management}-test.js` | stale assertions corrected |
| `reports/LINK_E_TIKTOK_RESEARCH.md` | **new** — endpoint research |
| `package.json` | `test:repair`, `test:wrapper-e2e`, both added to `test:all` |

## 3. UI state

* **Bottom tab bar:** removed. No markup, no CSS, no references; the drawer is
  the only navigation surface (asserted by regression test).
* **Drawer:** left edge, `min(86vw, 320px)`, backdrop, slide animation, close
  button, backdrop click, `Escape`, safe-area padding, scrollable list,
  accordion groups, focus trap, `inert` when closed, above the topbar (z-index
  30 vs 20), below modals (40) and the login screen (60).
* **Login:** responsive card, loading/error/validation states, double-submit
  guard, friendly errors, keyboard-safe layout, MFA flow fixed.
* Desktop uses the same drawer (no fixed sidebar) — consistent single navigation
  model, content is never offset.

## 4. VPN reconnect state machine (client)

`disconnected · connecting · connected · degraded · no_traffic ·
server_unreachable · dns_failure · tunnel_failure · reconnecting ·
authentication_failed`

* Exponential backoff `1 s → 30 s` with crypto-backed jitter (±30 %), 8 attempts,
  then a slow 60 s probe (never a hot loop).
* One timer (`scheduleVpnCheck` always clears first); duplicate `start` is a no-op.
* `navigator.onLine === false` → `degraded/device_offline`, no wasted retries;
  the `online` event and tab visibility trigger an immediate re-check.
* Auth failure surfaces a state, it does **not** wipe the session.
* Logs: `[VPN] {ts, session, event, prev, state, cause}` — no passwords, UUIDs or
  tokens.

## 5. link.e.tiktok.com

**Not usable.** CNAME → `d3ix9fzuqbbrk1.cloudfront.net`; valid `*.e.tiktok.com`
RapidSSL cert (not ours); `/` returns CloudFront 404; WS upgrade returns 404 (no
101); `CONNECT` returns 400. Using it would require TLS/Host/SNI impersonation of
a third party — disallowed and technically blocked by SNI-based certificate
selection. Details + valid alternatives in `reports/LINK_E_TIKTOK_RESEARCH.md`.
The data plane is already endpoint-swappable (`TransportConfiguration`,
`VpnCoreAdapter`), so an authorized endpoint needs configuration only.

## 6. Tests run (2026-12-01, local)

| Suite | Result |
|---|---|
| `control-test` (E2E, real VMess/TCP through mux + sing-box) | **38 PASS / 0 FAIL** |
| `connection-repair-test` (new) | **35 PASS / 0 FAIL** |
| `wrapper-token-e2e-test` (new, real WS upgrades) | **7 PASS / 0 FAIL** |
| `connection-reliability-test` | 22 / 0 |
| `sni-config-test` | 54 / 0 |
| `global-wrapper-test` | 29 / 0 |
| `transport-test` / `transport-integration-test` | 55 / 0 · 9 / 0 |
| `gaming-test` / `security-test` / `smart-test` | 25 / 0 · 15 / 0 · 14 / 0 |
| `system-fix-test` | 52 / 0 |
| `config-export-test` | 83 / 0 |
| `vpn-architecture-test` | 38 / 0 |
| `final-hardening-test` | 29 / 0 |
| `core-upgrade-test` / `app-api-test` / `optimization-test` | 22 / 0 · 37 / 0 · 30 / 0 |
| `account-management-test` | 27 / 0 |

Local test environment: `SERVER_HOST=127.0.0.1`, `TIKTUNNEL_REQUIRE_PUBLIC_ENDPOINT=0`,
`bin/sing-box 1.14.5`, no TLS certificate.

## 7. Not verified / remaining risks

* **No real browser available in this environment** (no Chromium/Playwright/jsdom):
  drawer, login and responsive layout were validated by static regression tests and
  CSS/DOM review, **not** by rendered screenshots. Visual verification on iPhone 11
  (375 px), tablet and 1440 px desktop is still required.
* **No iOS device / Shadowrocket client** available: the reconnect state machine was
  exercised at the state-machine and HTTP level, not against a real iOS network
  transition (Wi-Fi ↔ LTE, sleep/wake).
* **No VPS**: long-duration soak (NAT/conntrack expiry, CDN idle timeouts, carrier
  CGNAT) was not reproduced. `npm run test:soak` exists for that.
* The global WS wrapper is **inert** on the current deployment (TCP + no TLS).
  It is only active on `ws` + TLS endpoints; that path is covered by unit + upgrade
  tests but not by a full TLS+sing-box traffic run.
* `history.replaceState` is still used for tab changes (browser Back does not move
  between tabs). Deliberate: the drawer is the only navigation surface.
* `reports/runtime/*.json` artifacts are regenerated by test runs.

