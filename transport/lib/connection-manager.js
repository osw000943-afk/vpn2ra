'use strict';

const { EventEmitter } = require('node:events');
const WebSocket = require('ws');
const { BinaryFrameEncoder, BinaryFrameDecoder } = require('./binary-frame-codec');

class WebSocketConnectionManager extends EventEmitter {
  constructor(config, options = {}) {
    super();
    this.config = config;
    this.effective = typeof config.effective === 'function' ? config.effective() : config;
    this.encoder = new BinaryFrameEncoder(this.effective.maxFrameBytes);
    this.decoder = new BinaryFrameDecoder(this.effective.maxFrameBytes);
    this.socket = null;
    this.connecting = false;
    this.timeout = null;
    this.signal = options.signal || null;
    this.onAbort = null;
    this.url = options.url || this.config.buildUrl();
  }

  retarget(configuration) {
    this.config = configuration;
    this.effective = typeof configuration.effective === 'function' ? configuration.effective() : configuration;
    this.url = typeof configuration.buildUrl === 'function' ? configuration.buildUrl() : this.url;
    this.encoder = new BinaryFrameEncoder(this.effective.maxFrameBytes);
    this.decoder = new BinaryFrameDecoder(this.effective.maxFrameBytes);
    return this.url;
  }

  isOpen() {
    return !!this.socket && this.socket.readyState === WebSocket.OPEN;
  }

  connect() {
    if (this.isOpen() || this.connecting) return Promise.resolve(this.socket);
    if (this.effective.tlsEnabled && this.effective.certificateValidation !== true) {
      return Promise.reject(new Error('tls_verification_required'));
    }
    if (this.signal && this.signal.aborted) return Promise.reject(new Error('cancelled'));

    this.connecting = true;
    const options = {
      perMessageDeflate: false,
      maxPayload: this.effective.maxFrameBytes,
      handshakeTimeout: this.effective.handshakeTimeoutMs
    };
    if (this.effective.tlsEnabled) {
      options.servername = this.effective.tlsServerName || this.effective.serverAddress;
      options.rejectUnauthorized = true;
      if (this.effective.alpn.length) options.ALPNProtocols = this.effective.alpn;
    }
    const headers = {};
    if (this.effective.websocketHost) headers.Host = this.effective.websocketHost;
    if (Object.keys(headers).length) options.headers = headers;

    return new Promise((resolve, reject) => {
      let settled = false;
      const finish = (fn, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(this.timeout);
        this.timeout = null;
        this.connecting = false;
        fn(value);
      };
      const socket = new WebSocket(this.url, options);
      this.socket = socket;
      this.timeout = setTimeout(() => {
        if (!this.isOpen()) {
          socket.terminate();
          finish(reject, new Error('connection_timeout'));
        }
      }, this.effective.connectionTimeoutMs);
      if (this.timeout && typeof this.timeout.unref === 'function') this.timeout.unref();

      this.onAbort = () => {
        socket.terminate();
        finish(reject, new Error('cancelled'));
      };
      if (this.signal) {
        if (this.signal.aborted) this.onAbort();
        else this.signal.addEventListener('abort', this.onAbort, { once: true });
      }

      socket.once('open', () => {
        this.decoder.reset();
        this.tuneSocket();
        finish(resolve, socket);
        this.emit('open');
      });
      socket.on('message', (data, isBinary) => {
        try {
          const frame = this.decoder.decode(data, isBinary);
          this.emit('message', frame);
        } catch (error) {
          this.emit('frameError', error);
        }
      });
      socket.on('pong', () => this.emit('pong'));
      socket.on('ping', () => this.emit('peerPing'));
      socket.on('error', (error) => {
        if (!settled) finish(reject, error);
        this.emit('error', error);
      });
      socket.on('close', (code, reason) => {
        if (!settled) finish(reject, new Error('socket_closed_before_open'));
        clearTimeout(this.timeout);
        this.timeout = null;
        this.connecting = false;
        this.decoder.reset();
        this.emit('close', code, reason ? reason.toString() : '');
      });
    });
  }

  tuneSocket() {
    const socket = this.socket && this.socket._socket;
    if (!socket) return;
    if (typeof socket.setNoDelay === 'function') socket.setNoDelay(true);
    if (typeof socket.setKeepAlive === 'function') socket.setKeepAlive(true, this.effective.keepaliveIntervalMs);
  }

  sendNow(buffer) {
    if (!this.isOpen()) return false;
    const frame = this.encoder.encode(buffer);
    if (this.socket.bufferedAmount >= this.effective.maxQueueBytes / 2) {
      this.emit('backpressure', this.socket.bufferedAmount);
      return false;
    }
    this.socket.send(frame, { binary: true });
    return true;
  }

  ping() {
    if (!this.isOpen()) return false;
    this.socket.ping();
    return true;
  }

  close(code = 1000, reason = '') {
    if (!this.socket) return;
    if (this.signal && this.onAbort) this.signal.removeEventListener('abort', this.onAbort);
    clearTimeout(this.timeout);
    this.timeout = null;
    this.connecting = false;
    if (this.isOpen()) this.socket.close(code, reason);
    else this.socket.terminate();
  }

  terminate() {
    if (!this.socket) return;
    if (this.signal && this.onAbort) this.signal.removeEventListener('abort', this.onAbort);
    clearTimeout(this.timeout);
    this.timeout = null;
    this.connecting = false;
    this.socket.terminate();
  }

  bufferedAmount() {
    return this.socket ? this.socket.bufferedAmount : 0;
  }
}

module.exports = { WebSocketConnectionManager };
