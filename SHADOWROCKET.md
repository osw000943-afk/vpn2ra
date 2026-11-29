# Shadowrocket

The app issues a ready-to-import VLESS URI from an authenticated session:

```text
GET /api/friend/import?device=<id>
GET /api/vpn/config          (Bearer)
```

With TLS enabled the URI is:

```text
vless://<uuid>@<host>:<port>?encryption=none&type=ws&path=%2Fvpn%2F<token>&host=<sni>&security=tls&sni=<sni>&alpn=http%2F1.1#<name>
```

Shadowrocket settings:

- Type: VLESS
- Address / SNI / Host: the public hostname from the URI
- Port: the public mux port (default 23952)
- Network: WebSocket
- Path: `/vpn/<subscription-token>`
- Security: TLS

When TLS is disabled the URI becomes `type=tcp&security=none`; this is unencrypted and must only be used on a trusted network or for local testing.

Deep links: `shadowrocket://add/<vless-uri>` and subscription `sub://<base64(sub-url)>#remark`. The web UI opens them only inside the user gesture and never claims the profile was added before the user confirms.

Local verification was performed with a TEST ONLY certificate for `localhost`; see `reports/runtime/tls-ws-tests.json`. Production device testing remains NOT TESTED until deployed with a public CA certificate.
