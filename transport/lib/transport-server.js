'use strict';

const { EventEmitter } = require('node:events');
const WebSocket = require('ws');
const { TransportBufferManager } = require('./transport-buffer-manager');
const { TransportDiagnostics, redact } = require('./transport-diagnostics');
const { ConnectionHealthMonitor } = require('./connection-health-monitor');
const { BinaryFrameEncoder, BinaryFrameDecoder } = require('./binary-frame-codec');

class ServerTransportConnection extends EventEmitter {
  constructor(options) {
    super();
    this.id = options.id;
    this.ws = options.ws;
    this.identity = options.identity;
    this.path = options.path;
    this.remoteAddress = options.remoteAddress;
    this.buffer = options.buffer;
    this.health = options.health;
    this.encoder = options.encoder;
    this.decoder = options.decoder;
    this.diagnostics = options.diagnostics;
    this.closed = false;
    this.pumpScheduled = false;
    this.bytesIn = 0;
    this.bytesOut = 0;
    this.framesIn = 0;
    this.framesOut = 0;
  }

  write(payload) {
    if (this.closed) return false;
    const frame = this.encoder.encode(payload);
    this.buffer.enqueue(frame);
    this.schedulePump();
    return true;
  }

  schedulePump() {
    if (this.pumpScheduled || this.closed) return;
    this.pumpScheduled = true;
    setImmediate(() => {
      this.pumpScheduled = false;
      this.pump();
    });
  }

  pump() {
    if (this.closed || this.ws.readyState !== WebSocket.OPEN) return;
    const highWater = this.buffer.highWater;
    while (this.buffer.size > 0 && this.ws.bufferedAmount < highWater) {
      const item = this.buffer.dequeue();
      if (!item) break;
      this.ws.send(item.buffer, { binary: true }, (error) => {
        if (error) this.emit('sendError', error);
      });
      this.framesOut += 1;
      this.bytesOut += item.buffer.byteLength;
      if (this.diagnostics) {
        this.diagnostics.inc('framesSent');
        this.diagnostics.inc('bytesSent', item.buffer.byteLength);
      }
    }
  }

  ping() {
    if (this.ws.readyState === WebSocket.OPEN) this.ws.ping();
  }

  close(code = 1000, reason = '') {
    if (this.closed) return;
    this.closed = true;
    this.health.stop();
    this.buffer.clear('closed');
    if (this.ws.readyState === WebSocket.OPEN) this.ws.close(code, reason);
    else this.ws.terminate();
  }

  terminate() {
    if (this.closed) return;
    this.closed = true;
    this.health.stop();
    this.buffer.clear('terminated');
    this.ws.terminate();
  }
}

class WebSocketTransportServer extends EventEmitter {
  constructor(options = {}) {
    super();
    this.httpServer = options.httpServer;
    if (!this.httpServer) throw new Error('httpServer_required');
    this.configuration = options.configuration;
    this.config = this.configuration && typeof this.configuration.effective === 'function'
      ? this.configuration.effective()
      : new (require('./transport-configuration').TransportConfiguration)(options.configuration).effective();
    this.authenticate = options.authenticate || (() => Promise.resolve({ ok: true, identity: null }));
    this.onData = options.onData || (() => {});
    this.onConnection = options.onConnection || (() => {});
    this.logger = options.logger || (() => {});
    this.allowedPaths = Array.isArray(options.allowedPaths) && options.allowedPaths.length
      ? options.allowedPaths.slice()
      : [this.config.websocketPath];
    this.rateLimit = Object.assign({ maxUpgrades: 120, windowMs: 60000 }, options.rateLimit || {});
    this.upgradeHits = new Map();
    this.connections = new Map();
    this.identityCounts = new Map();
    this.diagnostics = new TransportDiagnostics();
    this.encoder = new BinaryFrameEncoder(this.config.maxFrameBytes);
    this.decoder = new BinaryFrameDecoder(this.config.maxFrameBytes);
    this.sequence = 0;
    this.started = false;
    this.wss = new WebSocket.Server({
      noServer: true,
      maxPayload: this.config.maxFrameBytes,
      perMessageDeflate: false,
      handshakeTimeout: this.config.handshakeTimeoutMs
    });
    this.upgradeHandler = (req, socket, head) => this.handleUpgrade(req, socket, head);
  }

  allowedPath(pathname) {
    return this.allowedPaths.some((prefix) => pathname === prefix || pathname.startsWith(prefix.endsWith('/') ? prefix : `${prefix}/`));
  }

  rateLimited(address) {
    const now = Date.now();
    const list = (this.upgradeHits.get(address) || []).filter((at) => now - at < this.rateLimit.windowMs);
    if (list.length >= this.rateLimit.maxUpgrades) {
      this.upgradeHits.set(address, list);
      return true;
    }
    list.push(now);
    this.upgradeHits.set(address, list);
    if (this.upgradeHits.size > 5000) {
      for (const [key, values] of this.upgradeHits) if (values.every((at) => now - at >= this.rateLimit.windowMs)) this.upgradeHits.delete(key);
    }
    return false;
  }

  start() {
    if (this.started) return this;
    this.httpServer.on('upgrade', this.upgradeHandler);
    this.started = true;
    return this;
  }

  async handleUpgrade(req, socket, head) {
    const address = req.socket.remoteAddress || 'unknown';
    let pathname = '';
    try {
      pathname = new URL(req.url, 'http://localhost').pathname;
    } catch {
      socket.destroy();
      return;
    }
    if (!this.allowedPath(pathname) || this.rateLimited(address)) {
      this.diagnostics.recordEvent('upgrade_rejected', `reason=policy address=${address}`);
      socket.destroy();
      return;
    }
    let auth;
    try {
      auth = await this.authenticate({ path: pathname, remoteAddress: address });
    } catch {
      auth = { ok: false, reason: 'auth_error' };
    }
    if (!auth || !auth.ok) {
      this.diagnostics.recordEvent('upgrade_rejected', `reason=${auth && auth.reason ? auth.reason : 'unauthorized'}`);
      socket.destroy();
      return;
    }
    if (this.connections.size >= this.config.maxConnections) {
      this.diagnostics.recordEvent('upgrade_rejected', 'reason=server_connection_limit');
      socket.destroy();
      return;
    }
    const identity = auth.identity || 'anonymous';
    if ((this.identityCounts.get(identity) || 0) >= this.config.maxConnectionsPerIdentity) {
      this.diagnostics.recordEvent('upgrade_rejected', 'reason=identity_connection_limit');
      socket.destroy();
      return;
    }

    this.wss.handleUpgrade(req, socket, head, (ws) => {
      this.accept(ws, { identity, path: pathname, remoteAddress: address });
    });
  }

  accept(ws, info) {
    this.sequence += 1;
    const id = `c${this.sequence}`;
    const buffer = new TransportBufferManager({
      maxBytes: this.config.maxQueueBytes,
      maxFrames: this.config.maxQueueFrames
    });
    const health = new ConnectionHealthMonitor({
      keepaliveIntervalMs: this.config.keepaliveIntervalMs,
      idleTimeoutMs: this.config.idleTimeoutMs,
      onPing: () => connection.ping(),
      onClose: (reason) => {
        this.diagnostics.inc(reason === 'idle_timeout' ? 'idleCloses' : 'heartbeatMisses');
        connection.terminate();
      }
    });
    const connection = new ServerTransportConnection({
      id,
      ws,
      identity: info.identity,
      path: info.path,
      remoteAddress: info.remoteAddress,
      buffer,
      health,
      encoder: this.encoder,
      decoder: this.decoder,
      diagnostics: this.diagnostics
    });
    this.connections.set(id, connection);
    this.identityCounts.set(info.identity, (this.identityCounts.get(info.identity) || 0) + 1);
    this.diagnostics.inc('connects');
    this.diagnostics.recordEvent('connection_open', `id=${id}`);

    ws.on('message', (data, isBinary) => {
      try {
        const frame = this.decoder.decode(data, isBinary);
        connection.framesIn += 1;
        connection.bytesIn += frame.byteLength;
        this.diagnostics.inc('framesReceived');
        this.diagnostics.inc('bytesReceived', frame.byteLength);
        health.noteActivity();
        Promise.resolve(this.onData(connection, frame)).catch((error) => {
          this.diagnostics.recordEvent('data_handler_error', error && error.message ? error.message : 'error');
          connection.close(1011, 'upstream_error');
        });
      } catch (error) {
        this.diagnostics.inc('frameErrors');
        this.diagnostics.recordEvent('frame_error', error.message);
        ws.close(error.code === 'frame_too_large' ? 1009 : 1003, error.code);
      }
    });
    ws.on('pong', () => {
      health.notePong();
      this.diagnostics.inc('pongsReceived');
    });
    ws.on('error', (error) => this.diagnostics.recordEvent('socket_error', error && error.message ? error.message : 'error'));
    ws.on('close', (code, reason) => this.release(connection, code, reason ? reason.toString() : ''));
    connection.on('sendError', (error) => this.diagnostics.recordEvent('send_error', error.message));
    health.markSocketOpen();
    this.emit('connection', connection);
    this.onConnection(connection);
  }

  release(connection, code, reason) {
    if (!this.connections.has(connection.id)) return;
    this.connections.delete(connection.id);
    const remaining = (this.identityCounts.get(connection.identity) || 1) - 1;
    if (remaining <= 0) this.identityCounts.delete(connection.identity);
    else this.identityCounts.set(connection.identity, remaining);
    connection.health.stop();
    connection.buffer.clear('disconnected');
    this.diagnostics.recordClose(reason || 'peer_closed', code);
    this.emit('disconnect', { id: connection.id, identity: connection.identity, code, reason });
  }

  broadcast(buffer) {
    const frame = this.encoder.encode(buffer);
    for (const connection of this.connections.values()) connection.write(frame);
  }

  stats() {
    return {
      connected: this.connections.size,
      identities: this.identityCounts.size,
      limits: {
        maxConnections: this.config.maxConnections,
        maxConnectionsPerIdentity: this.config.maxConnectionsPerIdentity,
        maxFrameBytes: this.config.maxFrameBytes,
        upgradeRateLimit: this.rateLimit
      },
      diagnostics: this.diagnostics.snapshot()
    };
  }

  close(code = 1001, reason = 'server_stopping') {
    if (this.started) this.httpServer.removeListener('upgrade', this.upgradeHandler);
    this.started = false;
    for (const connection of this.connections.values()) connection.close(code, reason);
    this.wss.close();
    this.diagnostics.recordEvent('server_stopped', reason);
    this.logger(`transport server stopped: ${redact(reason)}`);
  }
}

module.exports = { WebSocketTransportServer, ServerTransportConnection };
