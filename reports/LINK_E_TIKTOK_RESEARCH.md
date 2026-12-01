# link.e.tiktok.com — Transport / Encapsulation Research

Status: **NOT USABLE as a VPN transport or relay endpoint.**
Method: passive DNS + single-request protocol probes from this host (2026-12-01, ~04:00 UTC).
No scanning, no load, no authentication bypass, no forged Host/SNI.

## 1. Domain ownership and DNS

| Record | Result |
|---|---|
| `link.e.tiktok.com` CNAME | `d3ix9fzuqbbrk1.cloudfront.net` |
| `link.e.tiktok.com` A | `99.86.18.30`, `99.86.18.38`, `99.86.18.103`, `99.86.18.109` |
| `link.e.tiktok.com` AAAA | `2600:9000:2149:{3000,3400,400,b400,b800,d400,dc00,f800}:9:5024:d040:93a1` |
| `e.tiktok.com` A/AAAA/CNAME | `ENODATA` (no record of its own) |
| `tiktok.com` A | `23.55.44.x` (separate edge, unrelated) |

The host is a **TikTok-owned short-link hostname** (`*.e.tiktok.com`) served by
**AWS CloudFront**, not an application API. We do not control the origin, the
distribution, or the TLS identity.

## 2. TLS

```
subject = CN = *.e.tiktok.com
issuer  = C=US, O=DigiCert Inc, OU=www.digicert.com, CN=RapidSSL TLS RSA CA G1
notBefore = Jun 22 00:00:00 2026 GMT
notAfter  = Jan  6 23:59:59 2027 GMT
SAN = DNS:*.e.tiktok.com, DNS:e.tiktok.com
```

* Certificate validation for `https://link.e.tiktok.com` succeeds (wildcard covers it).
* The certificate is **not ours**. Any client that must present `SNI=link.e.tiktok.com`
  to reach our tunnel is impersonating TikTok's TLS identity. CloudFront selects the
  certificate by SNI, so a tunnel that is not served by TikTok's distribution cannot
  answer that handshake at all.

## 3. HTTP behaviour

| Probe | Result |
|---|---|
| `HEAD/GET https://link.e.tiktok.com/` | `HTTP/2 404`, `content-type: text/html`, `server: nginx`, `x-cache: Error from cloudfront`, `via: 1.1 <id>.cloudfront.net` |
| Redirect behaviour | none (`num_redirects=0`) |
| HTTP version | `HTTP/2` negotiated |
| `OPTIONS /` | `HTTP/2 404` |
| `GET /` with `Upgrade: websocket` + `Sec-WebSocket-*` | `HTTP/1.1 404`, `Connection: close` — **no `101`** |
| `CONNECT` (proxy tunnel to `example.com:80`) | **`400`** — no forward-proxy / CONNECT support |

The root path returns a CloudFront error document, i.e. the origin only answers
specific short-link paths. Nothing indicates a general-purpose tunnel, proxy, or
long-lived stream endpoint.

## 4. What is verified vs. unverified

Verified:
* DNS/CNAME chain to CloudFront; IPv4 + IPv6 present.
* Valid TLS certificate for `*.e.tiktok.com` (RapidSSL DV).
* HTTP/2 supported.
* No WebSocket upgrade on `/` (404, no 101).
* No HTTP `CONNECT` support (400).
* No redirect on `/`.

Unverified / cannot be verified without authorization:
* Behaviour of real short-link paths (`/t/...`, campaign slugs) and their redirect targets.
* Whether any specific path proxies to an origin that could hold a long-lived connection.
* Rate limits, per-IP quotas, CloudFront caching rules for specific paths.
* HTTP/2 Extended CONNECT (RFC 8441) — the WS probe returned 404 before any extended
  CONNECT negotiation could be attempted, so there is no evidence of support.
* Any WebSocket endpoint anywhere on the host (we will not enumerate paths on a
  third-party production distribution).

## 5. Compatibility and security risk

| Risk | Assessment |
|---|---|
| Hostname/SNI impersonation | **Prohibited.** Requires presenting TikTok's TLS identity; also technically blocked because CloudFront owns the cert. |
| Third-party relay without permission | **Prohibited** by the domain owner's terms and by our own policy. |
| Connection longevity | Unknown; CloudFront is a CDN, not a tunnel provider. Long-lived idle streams are commonly dropped by CDN idle timeouts. |
| Billing/zero-rating circumvention | Out of scope and not attempted. |
| Fragility | Any path that "worked" could change without notice; no SLA, no support channel. |

## 6. Conclusion

`link.e.tiktok.com` **cannot** be used as a TikTunnl transport endpoint:

1. It does not expose a WebSocket or CONNECT service on the probed surface.
2. It is a CDN-fronted short-link host owned by a third party; we have no usage right.
3. Using it would require TLS/Host impersonation, which is both disallowed and
   technically infeasible (CloudFront certificate selection is SNI-based).

**No production configuration will be created for this host.** The research is
recorded here so the same question is not re-litigated without new evidence.

## 7. Valid alternatives

1. **Own domain + own certificate** (recommended): `vpn.<your-domain>` with a real
   certificate, VMess-WS/WSS terminated by `port-mux`. This is already supported
   (`SERVER_HOST`, `TLS_*`, `TIKTUNNEL_WS_PATH`).
2. **Own origin behind a CDN you are entitled to use** (CloudFront/Cloudflare with
   your own distribution and your own hostname). The client then talks to *your*
   hostname, and the CDN forwards to your origin — no impersonation.
3. **Plain VMess/TCP on your own public port** (current default when no TLS cert is
   configured), optionally wrapped by the global WS wrapper once TLS is present.

### Endpoint-swappable design (already in the codebase)

The data plane is already endpoint-agnostic, so swapping the endpoint never requires
touching the VPN core:

* `transport/lib/transport-configuration.js` — `serverAddress`, `serverPort`,
  `websocketPath`, TLS and keepalive are configuration values.
* `transport/adapters/vpn-core-adapter.js` — `createUpstreamEngine(serverConfig, overrides)`
  builds an engine for any endpoint and bridges it to the core by byte stream only.
* `control/global-wrapper.js` + `control/server.js#publicEndpoint()` — the server-side
  endpoint (host/port/path/TLS) is resolved at request time from runtime config.

Therefore a future, **authorized** endpoint only requires a configuration change
(`SERVER_HOST`, `PUBLIC_*`, `TIKTUNNEL_WS_PATH`) plus a certificate; no VPN core or
protocol code changes.
