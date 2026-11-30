# TikTunnl WebSocket Transport Engine

Independent, reusable WebSocket binary transport for VPN Core data. Additive module — the existing VLESS stack, port mux, quota and client profiles are unchanged.

## Layout

```
transport/
  index.js                     public exports
  lib/
    transport-configuration.js TransportConfiguration (Phase 3)
    binary-frame-codec.js      BinaryFrameEncoder / BinaryFrameDecoder
    transport-buffer-manager.js TransportBufferManager / BufferPool
    connection-health-monitor.js ConnectionHealthMonitor / LinkState
    reconnection-controller.js ReconnectionController
    transport-diagnostics.js   TransportDiagnostics / redact
    connection-manager.js      WebSocketConnectionManager
    transport-engine.js        WebSocketTransportEngine
    transport-server.js        WebSocketTransportServer
  adapters/
    vpn-core-adapter.js        protocol-agnostic data-plane bridge
  docs/                        architecture, config, security, benchmark, limits, global wrapping
../control/global-wrapper.js   global .env-backed wrapping engine for all server nodes
tests/
  transport-test.js            55 checks
  transport-benchmark.js       raw ws vs engine
```

## Quick start (client engine)

```js
const { WebSocketTransportEngine, TransportConfiguration } = require('./transport');

const config = new TransportConfiguration({
  transportType: 'ws',
  serverAddress: '127.0.0.1',
  serverPort: 23954,
  websocketPath: '/vpn',
  reconnectEnabled: true
});

const engine = new WebSocketTransportEngine({
  configuration: config,
  dataHandler: (frame) => core.write(frame)
});
engine.on('data', (frame) => core.write(frame));
await engine.start();

engine.write(bufferFromVpnCore);
engine.status();          // conservative link state, never fake "Connected"
engine.stop();
```

## Quick start (server)

```js
const http = require('node:http');
const { WebSocketTransportServer, VpnCoreAdapter } = require('./transport');

const httpServer = http.createServer();
const adapter = new VpnCoreAdapter();
const server = new WebSocketTransportServer({
  httpServer,
  configuration: config,
  allowedPaths: ['/vpn/'],
  authenticate: async ({ path }) => verifyToken(path),
  onData: (connection, frame) => core.write(frame)
}).start();
```

`VpnCoreAdapter.attachServerConnection(connection, core)` registers the reverse direction (`core.onData(...) -> connection.write(...)`). `adapter.createUpstreamEngine(...)` + `adapter.bridge(...)` reproduce the existing loopback upstream to sing-box without altering its config.

## Commands

```bash
npm run test:transport     # 55 functional checks
npm run bench:transport    # real loopback benchmark
npm run test:all           # now includes the transport suite
```

## Global wrapping (all server types)

`control/global-wrapper.js` applies one WebSocket transport profile to every server node via the shared config choke points in `control/server.js` (`clientEndpoint()` and `effectiveConnectionConfig()`). Admin config lives in `.env` (`WRAPPER_*`) with an admin-only DB override and UI tab. Details: `docs/GLOBAL_WRAPPING.md`.

```bash
npm run test:wrapper
npm run test:wrapper-integration   # real sing-box traffic through wrapper-generated profile
npm run bench:wrapper
```

## Documentation

- `docs/GLOBAL_WRAPPING.md` — global scope, env vars, admin API, compatibility, benchmarks
- `docs/ARCHITECTURE.md` — audit, module diagram, data flow, state model
- `docs/CONFIGURATION.md` — all config fields and Basic/Advanced behaviour
- `docs/SECURITY_AUDIT.md` — controls, findings, residual risks
- `docs/BENCHMARK.md` — measured results and interpretation
- `docs/KNOWN_LIMITATIONS.md` — technical limits reported before alternatives
