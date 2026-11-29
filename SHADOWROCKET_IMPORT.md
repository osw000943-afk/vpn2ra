# Shadowrocket import

Generate a personal URI from an authenticated session:

```bash
GET /api/friend/import?device=<device-id>
```

The response contains `uri`, `subscription_url`, `links.node` and `links.subscription`. Tokens are per-user secrets and are never printed in logs.

## TLS mode (recommended)

```text
vless://<uuid>@<host>:<port>?encryption=none&type=ws&path=%2Fvpn%2F<token>&host=<sni>&security=tls&sni=<sni>&alpn=http%2F1.1#<name>
Subscription: https://<host>:<port>/api/sub/<token>
```

Shadowrocket: Address/SNI/Host = `<sni>`, Port = public mux port, Network = WebSocket, Path = `/vpn/<token>`, Security = TLS.

## Plain TCP mode

```text
vless://<uuid>@<host>:<port>?encryption=none&type=tcp&security=none#<name>
Subscription: http://<host>:<port>/api/sub/<token>
```

This mode has no encryption. It is used only when no valid certificate is configured and is labelled accordingly in the dashboard.

## Verification

`node tests/tls-ws-test.js` validates the strict-CA TLS handshake, SNI rejection, WSS upgrade, an 8 MiB VLESS-over-WSS transfer, UDP DNS through the tunnel and reconnect. Older Cloudcode/Cloudflare findings in `CONNECTIVITY_AUDIT.md` are historical and no longer describe this transport.
