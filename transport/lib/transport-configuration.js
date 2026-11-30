'use strict';

const { URL } = require('node:url');

const TLS_MODES = Object.freeze({ WS: 'ws', WSS: 'wss' });
const ALPN_ALLOW_LIST = Object.freeze(['h2', 'http/1.1', 'h3', 'spdy/3.1']);

const FIELD_DEFAULTS = Object.freeze({
  transportType: TLS_MODES.WSS,
  serverAddress: '',
  serverPort: 443,
  websocketPath: '/vpn',
  websocketHost: '',
  tlsEnabled: true,
  tlsServerName: '',
  certificateValidation: true,
  alpn: ['http/1.1'],
  destinationDomain: '',
  connectionTimeoutMs: 10000,
  handshakeTimeoutMs: 10000,
  keepaliveIntervalMs: 20000,
  idleTimeoutMs: 120000,
  bufferSize: 65536,
  maxFrameBytes: 1048576,
  maxQueueBytes: 1048576,
  maxQueueFrames: 64,
  maxConnections: 2000,
  maxConnectionsPerIdentity: 8,
  reconnectEnabled: true,
  reconnectMaxAttempts: 8,
  reconnectBaseDelayMs: 500,
  reconnectMaxDelayMs: 30000,
  reconnectJitter: 0.2
});

const NUMERIC_FIELDS = Object.freeze([
  'serverPort', 'connectionTimeoutMs', 'handshakeTimeoutMs', 'keepaliveIntervalMs',
  'idleTimeoutMs', 'bufferSize', 'maxFrameBytes', 'maxQueueBytes', 'maxQueueFrames',
  'maxConnections', 'maxConnectionsPerIdentity', 'reconnectMaxAttempts',
  'reconnectBaseDelayMs', 'reconnectMaxDelayMs'
]);

function isHost(value) {
  if (typeof value !== 'string' || value.length === 0 || value.length > 253) return false;
  if (/\s|[\u0000-\u001f\u007f]/.test(value)) return false;
  if (/[@/\\?#]/.test(value)) return false;
  if (/^\[.*\]$/.test(value)) return /^\[[0-9A-Fa-f:.]+\]$/.test(value);
  return /^[A-Za-z0-9_.-]+$/.test(value) && !value.startsWith('.') && !value.endsWith('.');
}

function isPath(value) {
  return typeof value === 'string' && value.startsWith('/') && value.length <= 512 &&
    !/\s|[\u0000-\u001f\u007f]/.test(value);
}

function issue(list, code, field, message) {
  list.push({ code, field, message });
}

class TransportConfiguration {
  constructor(overrides = {}) {
    this.values = TransportConfiguration.defaults();
    this.patch(overrides);
  }

  static defaults() {
    const out = {};
    for (const [key, value] of Object.entries(FIELD_DEFAULTS)) {
      out[key] = Array.isArray(value) ? value.slice() : value;
    }
    return out;
  }

  static get fields() {
    return Object.freeze(Object.keys(FIELD_DEFAULTS));
  }

  static get alpnAllowList() {
    return ALPN_ALLOW_LIST;
  }

  get(key) {
    if (!Object.prototype.hasOwnProperty.call(this.values, key)) {
      throw new Error(`unknown_transport_field:${key}`);
    }
    return Array.isArray(this.values[key]) ? this.values[key].slice() : this.values[key];
  }

  set(key, value) {
    if (!Object.prototype.hasOwnProperty.call(this.values, key)) {
      throw new Error(`unknown_transport_field:${key}`);
    }
    if (key === 'alpn') {
      this.values[key] = Array.isArray(value) ? value.slice() : [];
    } else {
      this.values[key] = value;
    }
    return this;
  }

  patch(partial = {}) {
    for (const [key, value] of Object.entries(partial)) {
      if (Object.prototype.hasOwnProperty.call(this.values, key)) this.set(key, value);
    }
    return this;
  }

  clone() {
    return new TransportConfiguration(this.toJSON());
  }

  effective() {
    const v = this.toJSON();
    v.tlsEnabled = v.transportType === TLS_MODES.WSS;
    v.keepaliveIntervalMs = Math.max(1000, Number(v.keepaliveIntervalMs) || 20000);
    v.idleTimeoutMs = Math.max(v.keepaliveIntervalMs * 3, Number(v.idleTimeoutMs) || 120000);
    v.maxFrameBytes = Math.max(1, Number(v.maxFrameBytes) || 1048576);
    v.maxQueueBytes = Math.max(v.maxFrameBytes, Number(v.maxQueueBytes) || 1048576);
    v.maxQueueFrames = Math.max(1, Number(v.maxQueueFrames) || 64);
    v.bufferSize = Math.max(1024, Number(v.bufferSize) || 65536);
    return v;
  }

  validate(mode = 'basic') {
    const errors = [];
    const warnings = [];
    const v = this.values;
    const advanced = mode === 'advanced';

    if (!isHost(v.serverAddress)) issue(errors, 'invalid_server_address', 'serverAddress', 'server address must be a bare hostname or IP');
    if (!Number.isInteger(v.serverPort) || v.serverPort < 1 || v.serverPort > 65535) issue(errors, 'invalid_server_port', 'serverPort', 'port must be an integer 1-65535');
    if (!isPath(v.websocketPath)) issue(errors, 'invalid_ws_path', 'websocketPath', 'path must start with / and contain no whitespace');
    if (v.websocketHost && !isHost(v.websocketHost)) issue(errors, 'invalid_ws_host', 'websocketHost', 'host header must be a bare hostname');
    if (v.tlsServerName && !isHost(v.tlsServerName)) issue(errors, 'invalid_sni', 'tlsServerName', 'SNI must be a bare hostname');
    if (v.destinationDomain && !isHost(v.destinationDomain)) issue(errors, 'invalid_destination', 'destinationDomain', 'destination must be a bare hostname');

    if (![TLS_MODES.WS, TLS_MODES.WSS].includes(v.transportType)) issue(errors, 'invalid_transport_type', 'transportType', 'transport type must be ws or wss');
    if (typeof v.tlsEnabled !== 'boolean') issue(errors, 'invalid_tls_enabled', 'tlsEnabled', 'tlsEnabled must be boolean');
    if (v.transportType === TLS_MODES.WSS && !v.tlsEnabled) issue(errors, 'wss_requires_tls', 'tlsEnabled', 'wss requires TLS enabled');
    if (v.transportType === TLS_MODES.WS && v.tlsEnabled) issue(warnings, 'plaintext_transport_with_tls_field', 'transportType', 'TLS field is ignored for plaintext ws transport');
    if (v.tlsEnabled && v.certificateValidation !== true) issue(errors, 'tls_verification_required', 'certificateValidation', 'certificate validation cannot be disabled for TLS transport');
    if (!v.tlsEnabled && (v.tlsServerName || v.alpn.length)) issue(warnings, 'tls_fields_ignored_without_tls', 'tlsServerName', 'SNI and ALPN are unused when TLS is disabled');

    if (!advanced) {
      if (v.transportType === TLS_MODES.WSS && Number(v.serverPort) !== 443) issue(warnings, 'unusual_wss_port', 'serverPort', 'wss normally uses port 443');
      if (v.transportType === TLS_MODES.WS && Number(v.serverPort) === 443) issue(warnings, 'unusual_ws_port', 'serverPort', 'plaintext ws on port 443 is unusual');
    }

    if (!Array.isArray(v.alpn) || v.alpn.some((p) => !ALPN_ALLOW_LIST.includes(p))) issue(errors, 'invalid_alpn', 'alpn', `ALPN must use only: ${ALPN_ALLOW_LIST.join(', ')}`);

    for (const key of NUMERIC_FIELDS) {
      if (!Number.isFinite(Number(v[key]))) issue(errors, 'invalid_number', key, 'value must be a finite number');
    }
    if (v.keepaliveIntervalMs < 1000) issue(errors, 'keepalive_too_short', 'keepaliveIntervalMs', 'keepalive must be at least 1000 ms');
    if (v.idleTimeoutMs < v.keepaliveIntervalMs * 3) issue(errors, 'idle_too_short', 'idleTimeoutMs', 'idle timeout must be at least 3x keepalive');
    if (v.connectionTimeoutMs < 1000) issue(errors, 'timeout_too_short', 'connectionTimeoutMs', 'connection timeout must be at least 1000 ms');
    if (v.maxFrameBytes < 1) issue(errors, 'invalid_frame_limit', 'maxFrameBytes', 'frame limit must be positive');
    if (v.reconnectJitter < 0 || v.reconnectJitter >= 1) issue(errors, 'invalid_jitter', 'reconnectJitter', 'jitter must be in [0, 1)');
    if (v.reconnectMaxAttempts < 0) issue(errors, 'invalid_reconnect_attempts', 'reconnectMaxAttempts', 'attempts cannot be negative');
    if (v.tlsServerName && v.serverAddress && v.tlsServerName === v.serverAddress) issue(warnings, 'sni_equals_destination', 'tlsServerName', 'SNI matches destination; this is allowed but not required');

    if (advanced && !v.reconnectEnabled) issue(warnings, 'reconnect_disabled', 'reconnectEnabled', 'reconnect is disabled');

    return { ok: errors.length === 0, errors, warnings, mode: advanced ? 'advanced' : 'basic' };
  }

  toJSON() {
    const out = {};
    for (const key of Object.keys(FIELD_DEFAULTS)) out[key] = this.get(key);
    return out;
  }

  buildUrl() {
    const v = this.effective();
    if (!isHost(v.serverAddress)) throw new Error('invalid_server_address');
    if (!isPath(v.websocketPath)) throw new Error('invalid_ws_path');
    const protocol = v.transportType === TLS_MODES.WSS ? 'wss:' : 'ws:';
    return new URL(`${protocol}//${v.serverAddress}:${v.serverPort}${v.websocketPath}`).toString();
  }
}

module.exports = {
  TransportConfiguration,
  TLS_MODES,
  ALPN_ALLOW_LIST,
  isHost,
  isPath
};
