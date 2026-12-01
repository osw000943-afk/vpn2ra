'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { URL } = require('node:url');
const cdb = require('./db');

const SETTING_KEY = 'wrapper_config';
const VALID_TYPES = ['ws', 'wss'];
const VALID_SCOPES = ['all', 'main', 'gaming', 'personal'];
const ALPN_ALLOW_LIST = ['h2', 'http/1.1', 'h3', 'spdy/3.1'];

function readEnvFile(file) {
  const out = {};
  try {
    const text = fs.readFileSync(file, 'utf8');
    for (const line of text.split(/\r?\n/)) {
      const match = /^\s*([A-Z][A-Z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
      if (match) out[match[1]] = match[2];
    }
  } catch {}
  return out;
}

function loadEnv() {
  const legacy = readEnvFile(path.join(cdb.ROOT, 'config', 'env'));
  const dotenv = readEnvFile(path.join(cdb.ROOT, '.env'));
  return { ...legacy, ...dotenv, ...process.env };
}

function bool(value, fallback) {
  if (value === undefined || value === '') return fallback;
  if (/^(1|true|yes|on)$/i.test(String(value))) return true;
  if (/^(0|false|no|off)$/i.test(String(value))) return false;
  return fallback;
}

function num(value, fallback) {
  if (value === undefined || value === '') return fallback;
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function envDefaults() {
  const env = loadEnv();
  const tlsEnabled = bool(env.WRAPPER_TLS_ENABLED, env.WRAPPER_TYPE === 'wss');
  return {
    enabled: bool(env.WRAPPER_ENABLED, false),
    type: String(env.WRAPPER_TYPE || 'ws').toLowerCase(),
    path: String(env.WRAPPER_WS_PATH || '/vpn'),
    host: String(env.WRAPPER_HOST || ''),
    tls_enabled: tlsEnabled,
    connect_timeout: num(env.WRAPPER_CONNECT_TIMEOUT, 10000),
    keepalive_interval: num(env.WRAPPER_KEEPALIVE_INTERVAL, 20000),
    binary_mode: bool(env.WRAPPER_BINARY_MODE, true),
    max_frame_size: num(env.WRAPPER_MAX_FRAME_SIZE, 1048576),
    scope: String(env.WRAPPER_SCOPE || 'all').toLowerCase(),
    gaming_enabled: bool(env.WRAPPER_GAMING_ENABLED, true),
    personal_enabled: bool(env.WRAPPER_PERSONAL_ENABLED, true)
  };
}

function validHost(host) {
  if (typeof host !== 'string' || host.length === 0) return true;
  if (host.length > 253 || /\s|[@/\\?#]/.test(host)) return false;
  return /^[A-Za-z0-9_.-]+$/.test(host) && !host.startsWith('.') && !host.endsWith('.');
}

function validate(config) {
  const errors = [];
  const fail = (code, field, message) => errors.push({ code, field, message });
  if (!VALID_TYPES.includes(config.type)) fail('invalid_wrapper_type', 'type', 'type must be ws or wss');
  if (typeof config.path !== 'string' || !config.path.startsWith('/') || config.path.length > 512 || /\s/.test(config.path)) {
    fail('invalid_wrapper_path', 'path', 'path must start with /, contain no whitespace and be at most 512 characters');
  }
  if (!validHost(config.host)) fail('invalid_wrapper_host', 'host', 'host must be a bare hostname or empty');
  if (typeof config.tls_enabled !== 'boolean') fail('invalid_tls_enabled', 'tls_enabled', 'tls_enabled must be boolean');
  if (config.type === 'wss' && !config.tls_enabled) fail('wss_requires_tls', 'tls_enabled', 'wss requires tls_enabled=true');
  if (config.tls_enabled && config.binary_mode !== true) fail('binary_mode_required', 'binary_mode', 'binary_mode must stay enabled for WebSocket binary frames');
  if (!Number.isFinite(config.connect_timeout) || config.connect_timeout < 1000 || config.connect_timeout > 120000) {
    fail('invalid_connect_timeout', 'connect_timeout', 'connect_timeout must be 1000-120000 ms');
  }
  if (!Number.isFinite(config.keepalive_interval) || config.keepalive_interval < 1000 || config.keepalive_interval > 300000) {
    fail('invalid_keepalive_interval', 'keepalive_interval', 'keepalive_interval must be 1000-300000 ms');
  }
  if (!Number.isFinite(config.max_frame_size) || config.max_frame_size < 1024 || config.max_frame_size > 64 * 1024 * 1024) {
    fail('invalid_max_frame_size', 'max_frame_size', 'max_frame_size must be 1024-67108864 bytes');
  }
  if (!VALID_SCOPES.includes(config.scope)) fail('invalid_wrapper_scope', 'scope', 'scope must be all, main, gaming or personal');
  if (typeof config.gaming_enabled !== 'boolean') fail('invalid_gaming_enabled', 'gaming_enabled', 'gaming_enabled must be boolean');
  if (typeof config.personal_enabled !== 'boolean') fail('invalid_personal_enabled', 'personal_enabled', 'personal_enabled must be boolean');
  return { ok: errors.length === 0, errors };
}

function normalizeConfig(raw, base) {
  const cfg = { ...base, ...(raw || {}) };
  cfg.enabled = cfg.enabled === true;
  cfg.type = VALID_TYPES.includes(String(cfg.type).toLowerCase()) ? String(cfg.type).toLowerCase() : base.type;
  cfg.path = typeof cfg.path === 'string' && cfg.path.startsWith('/') && cfg.path.length <= 512 ? cfg.path : base.path;
  cfg.host = typeof cfg.host === 'string' ? cfg.host : base.host;
  cfg.tls_enabled = cfg.type === 'wss' ? true : cfg.tls_enabled === true;
  cfg.connect_timeout = num(cfg.connect_timeout, base.connect_timeout);
  cfg.keepalive_interval = num(cfg.keepalive_interval, base.keepalive_interval);
  cfg.binary_mode = cfg.binary_mode !== false;
  cfg.max_frame_size = num(cfg.max_frame_size, base.max_frame_size);
  cfg.scope = VALID_SCOPES.includes(String(cfg.scope).toLowerCase()) ? String(cfg.scope).toLowerCase() : base.scope;
  cfg.gaming_enabled = cfg.gaming_enabled !== false;
  cfg.personal_enabled = cfg.personal_enabled !== false;
  const check = validate(cfg);
  if (!check.ok) return { ...base };
  return cfg;
}

function defaults() {
  return envDefaults();
}

function getConfig() {
  let stored = null;
  try {
    const raw = cdb.getSetting(SETTING_KEY, null);
    if (raw) stored = JSON.parse(raw);
  } catch {}
  return normalizeConfig(stored, defaults());
}

function setConfig(patch = {}) {
  const current = getConfig();
  const candidate = normalizeConfig({ ...current, ...(patch || {}) }, current);
  const check = validate(candidate);
  if (!check.ok) {
    const error = new Error('invalid_wrapper_config');
    error.validation = check;
    throw error;
  }
  cdb.setSetting(SETTING_KEY, JSON.stringify(candidate));
  cdb.audit('admin', 'wrapper_config_updated', `enabled=${candidate.enabled} type=${candidate.type} scope=${candidate.scope}`);
  return candidate;
}

function resetConfig() {
  const fallback = defaults();
  cdb.setSetting(SETTING_KEY, JSON.stringify(fallback));
  cdb.audit('admin', 'wrapper_config_reset', `enabled=${fallback.enabled}`);
  return fallback;
}

function enabledFor(config, serverType) {
  if (!config || config.enabled !== true) return false;
  const type = String(serverType || 'main').toLowerCase();
  if (config.scope === 'gaming' && type !== 'gaming') return false;
  if (config.scope === 'main' && type !== 'main') return false;
  if (config.scope === 'personal' && type !== 'personal') return false;
  if (type === 'gaming' && config.gaming_enabled === false) return false;
  if (type === 'personal' && config.personal_enabled === false) return false;
  return true;
}

function isEnabled(serverType) {
  return enabledFor(getConfig(), serverType);
}

// A wrapper path is a *prefix*, never the whole path: the VMess-WS endpoint is
// authenticated by the per-user token in the last path segment. Replacing the
// path with a fixed value (the previous behaviour) silently dropped the token,
// so every wrapped client was rejected at the WS upgrade and the tunnel died
// right after the first handshake. Join instead of replace.
function wrappedPath(basePath, cfg) {
  const prefix = String((cfg && cfg.path) || '').replace(/\/+$/, '');
  if (!prefix) return basePath || '';
  const tail = String(basePath || '').replace(/^\/+/, '');
  return tail ? `${prefix}/${tail}` : prefix;
}

function applyEndpoint(endpoint, meta = {}) {
  const cfg = getConfig();
  if (!enabledFor(cfg, meta.serverType) || !endpoint) return endpoint;
  return {
    ...endpoint,
    transport: cfg.type,
    host: cfg.host || endpoint.host,
    port: endpoint.port,
    tls: cfg.tls_enabled,
    sni: cfg.host || endpoint.sni,
    path: meta.wsPath ? wrappedPath(meta.wsPath, cfg) : cfg.path
  };
}

function applyConnectionConfig(connectionConfig, meta = {}) {
  const cfg = getConfig();
  if (!enabledFor(cfg, meta.serverType)) return connectionConfig;
  const out = { ...connectionConfig };
  out.transport = cfg.type;
  out.wsPath = wrappedPath(meta.wsPath || connectionConfig.wsPath, cfg);
  if (cfg.host) out.wsHost = cfg.host;
  out.binaryMode = cfg.binary_mode;
  out.maxFrameBytes = cfg.max_frame_size;
  out.connectTimeout = cfg.connect_timeout;
  out.keepaliveInterval = cfg.keepalive_interval;
  return out;
}

function applyUri(uri, meta = {}) {
  const cfg = getConfig();
  if (!enabledFor(cfg, meta.serverType) || typeof uri !== 'string') return uri;
  try {
    if (uri.startsWith('vmess://')) {
      const obj = JSON.parse(Buffer.from(uri.slice('vmess://'.length), 'base64').toString('utf8'));
      if (!obj || typeof obj !== 'object') return uri;
      obj.net = cfg.type === 'wss' ? 'ws' : cfg.type;
      obj.path = meta.path ? wrappedPath(meta.path, cfg) : cfg.path;
      if (cfg.host) obj.host = cfg.host;
      if (cfg.tls_enabled) {
        obj.tls = 'tls';
        if (!obj.sni && cfg.host) obj.sni = cfg.host;
      } else {
        obj.tls = '';
        delete obj.sni;
      }
      return `vmess://${Buffer.from(JSON.stringify(obj)).toString('base64')}`;
    }
    const url = new URL(uri);
    if (url.protocol !== 'trojan:') return uri;
    url.searchParams.set('type', cfg.type);
    url.searchParams.set('path', cfg.path);
    if (cfg.host) url.searchParams.set('host', cfg.host);
    if (cfg.tls_enabled) {
      url.searchParams.set('security', 'tls');
      if (!url.searchParams.has('sni') && cfg.host) url.searchParams.set('sni', cfg.host);
    } else {
      url.searchParams.set('security', 'none');
      url.searchParams.delete('sni');
    }
    return url.toString();
  } catch {
    return uri;
  }
}

function applyProfile(profile, meta = {}) {
  const cfg = getConfig();
  if (!enabledFor(cfg, meta.serverType) || !profile || typeof profile !== 'object') return profile;
  const out = JSON.parse(JSON.stringify(profile));
  for (const outbound of out.outbounds || []) {
    if (!['vmess', 'trojan'].includes(outbound.type)) continue;
    outbound.transport = {
      type: cfg.type === 'wss' ? 'ws' : cfg.type,
      path: cfg.path,
      ...(cfg.host ? { headers: { Host: cfg.host } } : {})
    };
    if (cfg.tls_enabled) {
      outbound.tls = {
        ...(outbound.tls || {}),
        enabled: true,
        ...(cfg.host && !(outbound.tls && outbound.tls.server_name) ? { server_name: cfg.host } : {})
      };
    } else {
      outbound.tls = { ...(outbound.tls || {}), enabled: false };
      delete outbound.tls.server_name;
    }
  }
  return out;
}

function snapshot() {
  const config = getConfig();
  return {
    config: config,
    enabled: config.enabled,
    defaults: defaults(),
    scope: config.scope,
    server_types: Object.fromEntries(['main', 'gaming', 'personal'].map((type) => [type, enabledFor(config, type)])),
    validation: validate(config)
  };
}

module.exports = {
  SETTING_KEY,
  defaults,
  getConfig,
  setConfig,
  resetConfig,
  validate,
  normalizeConfig,
  enabledFor,
  isEnabled,
  applyEndpoint,
  applyConnectionConfig,
  applyUri,
  applyProfile,
  snapshot,
  VALID_TYPES,
  VALID_SCOPES,
  ALPN_ALLOW_LIST
};
