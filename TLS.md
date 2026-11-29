# TLS / SNI

TLS is handled by the built-in port multiplexer (`control/port-mux.js`) on the single public port. There is no plain-text fallback and no `rejectUnauthorized=false` switch.

## Enable

Place a valid certificate and key on the host and set:

```bash
export TIKTUNNEL_PUBLIC_TRANSPORT=ws          # or leave auto: ws is chosen when a valid cert exists
export TIKTUNNEL_TLS_ENABLED=1
export TIKTUNNEL_TLS_CERT=/etc/letsencrypt/live/example.com/fullchain.pem
export TIKTUNNEL_TLS_KEY=/etc/letsencrypt/live/example.com/privkey.pem
export TIKTUNNEL_TLS_HOSTNAME=example.com
export TIKTUNNEL_TLS_HOSTNAMES=example.com,www.example.com
export TIKTUNNEL_PUBLIC_HTTPS_HOST=example.com
bash scripts/start.sh
```

`config/control.json` accepts the same values without the `TIKTUNNEL_` prefix. Environment wins over `.env` and `config/env`.

`public_transport: auto` resolves to `ws` when a valid certificate is present, otherwise `tcp` with a clear warning. Plain TCP mode performs no encryption and must not be exposed as a secure VPN.

## Validation (fail closed)

`control/tls.js` rejects a certificate when:

- the PEM cannot be read or parsed;
- it is expired or not yet valid;
- the private key does not match;
- its SAN/CN does not cover a configured hostname;
- the client SNI is not in the allow-list.

A startup check aborts `scripts/start.sh`. A bad hot-reload keeps the previous valid context and logs the rejection. There is no option to ignore expiry or verification.

## Verification

```bash
bash scripts/cert-check.sh
openssl s_client -connect example.com:23952 -servername example.com -tls1_3
curl --cacert /path/ca.pem https://example.com:23952/health
curl --cacert /path/ca.pem https://example.com:23952/api/transport
```

`GET /api/admin/tls` reports subject, issuer, SAN allow-list, validity, fingerprint, key match and reload errors. `GET /api/transport` is public and contains no secrets.

## Test certificate

`tests/runtime/tls/` contains a CA and server certificate for `localhost` only, marked TEST ONLY. It exists solely for local WSS/TLS tests. It must never be used in production.
