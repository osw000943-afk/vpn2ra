'use strict';

const { EventEmitter } = require('node:events');
const { TransportConfiguration } = require('./transport-configuration');
const { WebSocketConnectionManager } = require('./connection-manager');
const { TransportBufferManager } = require('./transport-buffer-manager');
const { ConnectionHealthMonitor, LinkState } = require('./connection-health-monitor');
const { ReconnectionController } = require('./reconnection-controller');
const { TransportDiagnostics } = require('./transport-diagnostics');

class WebSocketTransportEngine extends EventEmitter {
  constructor(options = {}) {
    super();
    this.configuration = options.configuration instanceof TransportConfiguration
      ? options.configuration
      : new TransportConfiguration(options.configuration);
    this.config = this.configuration.effective();
    this.signal = options.signal || null;
    this.dataHandler = typeof options.dataHandler === 'function' ? options.dataHandler : null;
    this.identity = options.identity || null;

    this.diagnostics = new TransportDiagnostics();
    this.buffer = new TransportBufferManager({
      maxBytes: this.config.maxQueueBytes,
      maxFrames: this.config.maxQueueFrames
    });
    this.reconnection = new ReconnectionController({
      enabled: this.config.reconnectEnabled,
      maxAttempts: this.config.reconnectMaxAttempts,
      baseDelayMs: this.config.reconnectBaseDelayMs,
      maxDelayMs: this.config.reconnectMaxDelayMs,
      jitter: this.config.reconnectJitter
    });
    this.health = new ConnectionHealthMonitor({
      keepaliveIntervalMs: this.config.keepaliveIntervalMs,
      idleTimeoutMs: this.config.idleTimeoutMs,
      onPing: () => this.onHeartbeatPing(),
      onClose: (reason) => this.onHeartbeatClose(reason)
    });
    this.connection = new WebSocketConnectionManager(this.configuration, { signal: this.signal });
    this.connectStartedAt = null;
    this.opened = false;
    this.stopped = false;
    this.pumpScheduled = false;
    this.bindConnection();
  }

  safeEndpoint() {
    const url = new URL(this.connection.url);
    return `${url.protocol}//${url.host}`;
  }

  emitError(error) {
    this.diagnostics.recordEvent('transport_error', error && error.message ? error.message : 'error');
    if (this.listenerCount('error') > 0) this.emit('error', error);
  }

  bindConnection() {
    this.connection.on('open', () => this.onOpen());
    this.connection.on('message', (frame) => this.onMessage(frame));
    this.connection.on('pong', () => {
      this.diagnostics.inc('pongsReceived');
      this.health.notePong();
    });
    this.connection.on('peerPing', () => this.health.noteActivity());
    this.connection.on('backpressure', (amount) => {
      this.diagnostics.inc('backpressureEvents');
      this.diagnostics.recordEvent('backpressure', `bufferedAmount=${amount}`);
    });
    this.connection.on('frameError', (error) => {
      this.diagnostics.inc('frameErrors');
      this.diagnostics.recordEvent('frame_error', error.message);
      this.emitError(error);
    });
    this.connection.on('error', (error) => {
      this.diagnostics.recordEvent('socket_error', error && error.message ? error.message : 'error');
      this.emitError(error);
    });
    this.connection.on('close', (code, reason) => this.onClose(code, reason));
  }

  async start() {
    const validation = this.configuration.validate('advanced');
    if (!validation.ok) {
      const error = new Error('invalid_transport_configuration');
      error.validation = validation;
      throw error;
    }
    if (this.signal) {
      this.signal.addEventListener('abort', () => this.stop('cancelled'), { once: true });
    }
    await this.open();
    return this;
  }

  async open() {
    if (this.stopped) return;
    this.connectStartedAt = Date.now();
    this.diagnostics.inc('connectAttempts');
    this.diagnostics.recordEvent(this.reconnection.attempts > 0 ? 'reconnect_attempt' : 'connect_attempt', this.safeEndpoint());
    try {
      await this.connection.connect();
    } catch (error) {
      this.diagnostics.inc('connectFailures');
      this.diagnostics.recordEvent('connect_failure', error.message);
      this.emitError(error);
      this.scheduleReconnect();
    }
  }

  onOpen() {
    if (this.stopped) return;
    const latency = Date.now() - this.connectStartedAt;
    this.diagnostics.recordLatency(latency);
    this.diagnostics.inc(this.opened ? 'reconnects' : 'connects');
    this.opened = true;
    this.reconnection.reset();
    this.health.markSocketOpen();
    const socket = this.connection.socket && this.connection.socket._socket;
    if (socket && typeof socket.on === 'function') socket.on('drain', () => this.schedulePump());
    this.emit('open');
    this.emit('state', this.status());
    this.schedulePump();
  }

  onMessage(frame) {
    if (this.stopped) return;
    this.diagnostics.inc('framesReceived');
    this.diagnostics.inc('bytesReceived', frame.byteLength);
    this.health.noteActivity();
    this.emit('data', frame);
    if (this.dataHandler) this.dataHandler(frame);
  }

  onHeartbeatPing() {
    if (this.connection.ping()) this.diagnostics.inc('pingsSent');
  }

  onHeartbeatClose(reason) {
    this.diagnostics.inc(reason === 'idle_timeout' ? 'idleCloses' : 'heartbeatMisses');
    this.connection.terminate();
  }

  onClose(code, reason) {
    this.health.markClosed();
    this.diagnostics.recordClose(reason || 'peer_closed', code);
    this.emit('close', code, reason);
    if (this.stopped) return;
    this.emit('state', this.status());
    this.scheduleReconnect();
  }

  scheduleReconnect() {
    if (this.stopped) return;
    if (this.reconnection.schedule(() => this.open())) {
      const snapshot = this.reconnection.snapshot();
      this.diagnostics.recordEvent('reconnect_scheduled', `attempt=${snapshot.attempts}`);
      this.emit('reconnecting', snapshot);
    } else {
      this.diagnostics.inc('reconnectsExhausted');
      this.diagnostics.recordEvent('reconnect_exhausted', `attempts=${this.reconnection.attempts}`);
      this.stopped = true;
      this.emit('reconnect_exhausted');
    }
  }

  write(buffer) {
    this.buffer.enqueue(Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer));
    this.schedulePump();
    return this.buffer.bytes;
  }

  schedulePump() {
    if (this.pumpScheduled || this.stopped) return;
    this.pumpScheduled = true;
    setImmediate(() => {
      this.pumpScheduled = false;
      this.pump();
    });
  }

  pump() {
    if (!this.connection.isOpen()) return;
    const highWater = this.buffer.highWater;
    while (this.buffer.size > 0 && this.connection.bufferedAmount() < highWater) {
      const item = this.buffer.dequeue();
      if (!item) break;
      try {
        if (!this.connection.sendNow(item.buffer)) {
          this.buffer.pushFront(item);
          break;
        }
        this.diagnostics.inc('framesSent');
        this.diagnostics.inc('bytesSent', item.buffer.byteLength);
      } catch (error) {
        this.diagnostics.inc('frameErrors');
        this.diagnostics.recordEvent('send_error', error.message);
        this.emitError(error);
        break;
      }
    }
  }

  retarget(partial = {}) {
    this.configuration.patch(partial);
    this.config = this.configuration.effective();
    this.connection.retarget(this.configuration);
    this.diagnostics.recordEvent('retarget', this.safeEndpoint());
    return this.status();
  }

  confirmTunnel() {
    this.health.setTunnelInitialized(true);
    this.emit('state', this.status());
  }

  confirmInternet() {
    this.health.setInternetReachable(true);
    this.emit('state', this.status());
  }

  confirmTraffic() {
    this.health.setTrafficForwarded(true);
    this.emit('state', this.status());
  }

  clearConfirmations() {
    this.health.markClosed();
    if (this.connection.isOpen()) this.health.markSocketOpen();
    this.emit('state', this.status());
  }

  status() {
    const link = this.health.status();
    return {
      state: this.stopped ? LinkState.CLOSED : link.state,
      label: this.stopped ? 'Closed' : link.label,
      flags: link.flags,
      transport: {
        type: this.config.transportType,
        url: this.connection.url,
        open: this.connection.isOpen(),
        opened: this.opened
      },
      buffer: this.buffer.snapshot(),
      reconnection: this.reconnection.snapshot(),
      health: {
        misses: link.misses,
        heartbeatMisses: link.heartbeatMisses,
        idleMs: link.idleMs,
        lastPongMs: link.lastPongMs
      }
    };
  }

  diagnosticsSnapshot() {
    return this.diagnostics.snapshot();
  }

  stop(code = 1000, reason = 'client_stopped') {
    if (this.stopped) return;
    this.stopped = true;
    this.reconnection.cancel();
    this.health.stop();
    this.connection.close(code, reason);
    this.buffer.clear('stopped');
    this.emit('state', this.status());
  }

  terminate() {
    if (this.stopped) return;
    this.stopped = true;
    this.reconnection.cancel();
    this.health.stop();
    this.connection.terminate();
    this.buffer.clear('terminated');
    this.emit('state', this.status());
  }
}

module.exports = { WebSocketTransportEngine, LinkState };
