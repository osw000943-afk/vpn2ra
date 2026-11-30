'use strict';

const { WebSocketTransportEngine } = require('../lib/transport-engine');
const { TransportConfiguration } = require('../lib/transport-configuration');

class VpnCoreAdapter {
  constructor(options = {}) {
    this.protocol = options.protocol || 'opaque-binary';
    this.onByteCount = options.onByteCount || (() => {});
  }

  attachClientEngine(engine, core) {
    engine.on('data', (frame) => {
      core.write(frame);
      this.onByteCount('core_in', frame.byteLength);
      engine.confirmTraffic();
    });
    if (typeof core.onData === 'function') {
      core.onData((buffer) => {
        engine.write(buffer);
        this.onByteCount('core_out', buffer.byteLength);
      });
    }
    engine.on('open', () => {
      if (typeof core.isReady === 'function' && core.isReady()) engine.confirmTunnel();
    });
    return engine;
  }

  attachServerConnection(connection, core) {
    const detach = typeof core.onData === 'function'
      ? core.onData((buffer) => connection.write(buffer))
      : () => {};
    connection.on('close', () => detach());
    return {
      handleFrame: (frame) => {
        core.write(frame);
        this.onByteCount('core_in', frame.byteLength);
        return true;
      }
    };
  }

  createUpstreamEngine(serverConfig = {}, overrides = {}) {
    const configuration = new TransportConfiguration({
      transportType: 'ws',
      serverAddress: serverConfig.singbox_ws_host || '127.0.0.1',
      serverPort: serverConfig.singbox_ws_port || 23954,
      websocketPath: serverConfig.ws_path || '/vpn',
      certificateValidation: true,
      connectionTimeoutMs: serverConfig.ws_handshake_timeout_ms || 10000,
      keepaliveIntervalMs: serverConfig.ws_heartbeat_ms || 20000,
      maxFrameBytes: serverConfig.ws_max_payload || 1048576,
      maxQueueBytes: serverConfig.ws_queue_bytes || 33554432,
      maxQueueFrames: serverConfig.ws_queue_limit || 4096,
      reconnectEnabled: false
    });
    configuration.patch(overrides);
    return new WebSocketTransportEngine({ configuration });
  }

  bridge(connection, upstreamEngine) {
    const onUpstreamData = (frame) => {
      connection.write(frame);
      this.onByteCount('client_out', frame.byteLength);
    };
    upstreamEngine.on('data', onUpstreamData);
    const handleFrame = (frame) => {
      this.onByteCount('client_in', frame.byteLength);
      upstreamEngine.write(frame);
      return true;
    };
    const onClose = () => upstreamEngine.stop(1000, 'client_closed');
    const onError = (error) => this.onByteCount('bridge_error', error ? 1 : 0);
    connection.on('close', onClose);
    connection.on('error', onError);
    upstreamEngine.start().catch((error) => {
      this.onByteCount('upstream_error', error ? 1 : 0);
      connection.close(1011, 'upstream_error');
    });
    return { handleFrame, detach: () => {
      upstreamEngine.removeListener('data', onUpstreamData);
      connection.removeListener('close', onClose);
      connection.removeListener('error', onError);
    } };
  }
}

module.exports = { VpnCoreAdapter };
