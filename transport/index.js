'use strict';

const { TransportConfiguration, TLS_MODES, ALPN_ALLOW_LIST } = require('./lib/transport-configuration');
const { BinaryFrameEncoder, BinaryFrameDecoder, FrameError } = require('./lib/binary-frame-codec');
const { TransportBufferManager, BufferPool, BufferOverflowError } = require('./lib/transport-buffer-manager');
const { ConnectionHealthMonitor, LinkState } = require('./lib/connection-health-monitor');
const { ReconnectionController } = require('./lib/reconnection-controller');
const { TransportDiagnostics, redact } = require('./lib/transport-diagnostics');
const { WebSocketConnectionManager } = require('./lib/connection-manager');
const { WebSocketTransportEngine } = require('./lib/transport-engine');
const { WebSocketTransportServer, ServerTransportConnection } = require('./lib/transport-server');
const { VpnCoreAdapter } = require('./adapters/vpn-core-adapter');

module.exports = {
  TransportConfiguration,
  TLS_MODES,
  ALPN_ALLOW_LIST,
  BinaryFrameEncoder,
  BinaryFrameDecoder,
  FrameError,
  TransportBufferManager,
  BufferPool,
  BufferOverflowError,
  ConnectionHealthMonitor,
  LinkState,
  ReconnectionController,
  TransportDiagnostics,
  redact,
  WebSocketConnectionManager,
  WebSocketTransportEngine,
  WebSocketTransportServer,
  ServerTransportConnection,
  VpnCoreAdapter
};
