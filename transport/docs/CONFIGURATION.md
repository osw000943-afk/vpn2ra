# Transport Configuration

`TransportConfiguration` is independent of the VPN protocol. It does not read `config/control.json` unless the caller explicitly passes values. Setters change **only** the requested field; no hidden coupling between Address, Host, SNI and Destination.

## Fields

| Field | Type | Default | Notes |
|---|---|---|---|
| `transportType` | `ws` \| `wss` | `wss` | Determines URL scheme and TLS use. |
| `serverAddress` | host/IP | `''` | TCP connect target. Not used as SNI or Host automatically. |
| `serverPort` | 1–65535 | `443` | Independent of transport type. |
| `websocketPath` | path | `/vpn` | Must start with `/`, no whitespace, ≤512 chars. |
| `websocketHost` | host | `''` | HTTP `Host` header; empty means the library default. |
| `tlsEnabled` | boolean | `true` | Effective value is derived from `transportType`. |
| `tlsServerName` | host | `''` | SNI. Empty means `serverAddress`. |
| `certificateValidation` | boolean | `true` | TLS verification cannot be disabled; validation fails with `tls_verification_required`, and the engine refuses to connect. |
| `alpn` | string[] | `['http/1.1']` | Allowed: `h2`, `http/1.1`, `h3`, `spdy/3.1`. |
| `destinationDomain` | host | `''` | DNS destination label, independent of SNI. |
| `connectionTimeoutMs` | ms | `10000` | Overall connect deadline. |
| `handshakeTimeoutMs` | ms | `10000` | WS upgrade deadline. |
| `keepaliveIntervalMs` | ms | `20000` | Ping interval; minimum 1000. |
| `idleTimeoutMs` | ms | `120000` | Clamped to ≥ 3 × keepalive at runtime. |
| `bufferSize` | bytes | `65536` | Socket high-water hint. |
| `maxFrameBytes` | bytes | `1048576` | Reject larger single binary frames (close 1009). |
| `maxQueueBytes` | bytes | `1048576` | Bounded outbound queue; clamped to ≥ `maxFrameBytes`. |
| `maxQueueFrames` | count | `64` | Bounded queue depth. |
| `maxConnections` | count | `2000` | Server global cap. |
| `maxConnectionsPerIdentity` | count | `8` | Server per-account cap. |
| `reconnectEnabled` | boolean | `true` | Client reconnect. |
| `reconnectMaxAttempts` | count | `8` | Backoff attempt cap. |
| `reconnectBaseDelayMs` | ms | `500` | First backoff delay. |
| `reconnectMaxDelayMs` | ms | `30000` | Backoff ceiling. |
| `reconnectJitter` | 0–1 | `0.2` | ±jitter applied to each delay. |

## Basic vs Advanced

```js
const cfg = new TransportConfiguration({
  transportType: 'ws',
  serverAddress: 'vpn.example.com',
  serverPort: 443,
  websocketPath: '/vpn/abc123'
});

const basic = cfg.validate('basic');     // simple completeness + range check
const advanced = cfg.validate('advanced'); // full field-by-field validation + warnings
```

- **Basic**: intended for simple deployments; checks required fields and ranges and emits a few port/scheme warnings.
- **Advanced**: exposes every field, validates ALPN, TLS verification, SNI/Host/Destination independence, keepalive/idle relationship, queue/frame limits and reconnect settings.

`validate()` returns `{ ok, errors: [{ code, field, message }], warnings: [...], mode }`. It never mutates the configuration. `effective()` returns clamped runtime values without mutating stored config.

## Independence example

```js
cfg.set('tlsServerName', 'cdn.example.com');
cfg.set('websocketHost', 'another.example.com');
cfg.set('destinationDomain', 'origin.example.com');
cfg.set('serverAddress', '203.0.113.10');
// All four values remain distinct; no setter rewrites another field.
```

Warnings such as `sni_equals_destination` or `sni_ignored_without_tls` are informational only.

## Server-side settings

`WebSocketTransportServer` uses `maxFrameBytes`, `maxQueueBytes`, `maxQueueFrames`, `maxConnections`, `maxConnectionsPerIdentity`, `handshakeTimeoutMs`, `keepaliveIntervalMs` and `idleTimeoutMs` from the same object. Authentication, path allow-list and rate limit are supplied by the caller:

```js
const server = new WebSocketTransportServer({
  httpServer,
  configuration: cfg,
  allowedPaths: ['/vpn/'],
  rateLimit: { maxUpgrades: 120, windowMs: 60000 },
  authenticate: async ({ path, remoteAddress }) => {
    const token = path.slice('/vpn/'.length).split('.')[0];
    const user = await lookupToken(token);
    return user ? { ok: true, identity: user.id } : { ok: false, reason: 'unauthorized' };
  },
  onData: (connection, frame) => upstream.write(frame)
}).start();
```

The server ignores `req.headers.host` for routing/authentication; only the configured path and the caller's `authenticate` hook decide admission.

## Loopback upstream to the existing VPN Core

```js
const upstream = adapter.createUpstreamEngine({
  singbox_ws_host: '127.0.0.1',
  singbox_ws_port: 23954,
  ws_path: '/vpn',
  ws_max_payload: 1048576
});
// adapter.bridge(clientConnection, upstream)
```

This uses the existing VLESS-WS inbound and does not change `config/sing-box.json`.

## Client / iOS note

There is no iOS Network Extension target in this repository. iOS clients connect with the generated VLESS URI/profile (`type=ws`, `security=tls`, `sni=`, `host=`, `path=`) consumed by Shadowrocket or V2BOX; the engine itself is a Node.js server-side component. See `KNOWN_LIMITATIONS.md`.
