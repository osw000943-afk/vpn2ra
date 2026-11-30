'use strict';

/*
 * Central runtime configuration.
 *
 * Precedence: real process environment > .env > config/env > config/settings.json.
 * Every deployment-specific value (hostname, SNI, ports, TLS paths) can be
 * overridden without editing source code. No domain is hardcoded here.
 */

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');

function readJson(file, fallback = {}) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

function parseEnvFile(file) {
  const out = {};
  if (!fs.existsSync(file)) return out;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z][A-Z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (m) out[m[1]] = m[2];
  }
  return out;
}

const settings = readJson(path.join(ROOT, 'config', 'settings.json'));
const legacyEnv = parseEnvFile(path.join(ROOT, 'config', 'env'));
const dotEnv = parseEnvFile(path.join(ROOT, '.env'));
const env = { ...legacyEnv, ...dotEnv, ...process.env };

function num(v, fallback) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}
function bool(v, fallback = false) {
  if (v === undefined || v === null || v === '') return fallback;
  if (typeof v === 'boolean') return v;
  return /^(1|true|yes|on)$/i.test(String(v));
}
function str(v, fallback = '') {
  return v === undefined || v === null ? fallback : String(v);
}
function abs(p) {
  if (!p) return '';
  return path.isAbsolute(p) ? p : path.join(ROOT, p);
}
function list(v, fallback = []) {
  if (Array.isArray(v)) return v.map(String).filter(Boolean);
  if (typeof v === 'string' && v.trim()) return v.split(',').map((s) => s.trim()).filter(Boolean);
  return fallback;
}

const fileControl = readJson(path.join(ROOT, 'config', 'control.json'));

const tlsCert = abs(env.TIKTUNNEL_TLS_CERT || env.TLS_CERT || fileControl.tls_cert || 'config/tls/fullchain.pem');
const tlsKey = abs(env.TIKTUNNEL_TLS_KEY || env.TLS_KEY || fileControl.tls_key || 'config/tls/privkey.pem');
const certExists = !!(tlsCert && fs.existsSync(tlsCert) && tlsKey && fs.existsSync(tlsKey));

const tlsEnabledRaw = env.TLS_ENABLED || env.TIKTUNNEL_TLS_ENABLED || fileControl.tls_enabled;
const tlsEnabled = String(tlsEnabledRaw).toLowerCase() === 'auto' || tlsEnabledRaw === undefined
  ? certExists
  : bool(tlsEnabledRaw, false);

const publicTransportRaw = str(env.TRANSPORT_TYPE || env.TIKTUNNEL_PUBLIC_TRANSPORT || fileControl.public_transport, 'auto').toLowerCase();
const publicTransport = publicTransportRaw === 'auto'
  ? (tlsEnabled ? 'ws' : 'tcp')
  : (publicTransportRaw === 'ws' ? 'ws' : 'tcp');

const tlsHostname = str(
  env.TLS_SERVER_NAME || env.TIKTUNNEL_TLS_HOSTNAME || env.SERVER_HOSTNAME || env.SNI || fileControl.tls_hostname || fileControl.public_https_host,
  ''
);
const publicHttpsHost = str(
  env.TIKTUNNEL_PUBLIC_HTTPS_HOST || env.SERVER_HOSTNAME || fileControl.public_https_host || tlsHostname,
  ''
);
const publicTcpHost = str(
  env.SERVER_HOST || env.TIKTUNNEL_PUBLIC_TCP_HOST || fileControl.public_tcp_host || publicHttpsHost,
  ''
);

const control = {
  ...fileControl,
  app_host: str(env.TIKTUNNEL_APP_HOST || fileControl.app_host, '127.0.0.1'),
  app_port: num(env.TIKTUNNEL_APP_PORT || fileControl.app_port, 23952),
  app_internal_port: num(env.TIKTUNNEL_INTERNAL_PORT || fileControl.app_internal_port, 23950),
  port_mux: bool(env.TIKTUNNEL_PORT_MUX, fileControl.port_mux !== false),
  singbox_ws_host: str(env.TIKTUNNEL_SINGBOX_WS_HOST || fileControl.singbox_ws_host, '127.0.0.1'),
  singbox_ws_port: num(env.TIKTUNNEL_SINGBOX_WS_PORT || fileControl.singbox_ws_port, 23954),
  vmess_tcp_port: num(env.TIKTUNNEL_VMESS_TCP_PORT || fileControl.vmess_tcp_port, 23955),
  vpn_mode: str(env.TIKTUNNEL_VPN_MODE || fileControl.vpn_mode, 'ws'),
  public_transport: publicTransport,
  public_transport_setting: publicTransportRaw,
  tls_enabled: tlsEnabled,
  tls_cert: tlsCert,
  tls_key: tlsKey,
  tls_hostname: tlsHostname,
  tls_hostnames: list(env.TIKTUNNEL_TLS_HOSTNAMES || fileControl.tls_hostnames, tlsHostname ? [tlsHostname] : []),
  tls_min_version: str(env.TIKTUNNEL_TLS_MIN_VERSION || fileControl.tls_min_version, 'TLSv1.2'),
  tls_max_version: str(env.TIKTUNNEL_TLS_MAX_VERSION || fileControl.tls_max_version, 'TLSv1.3'),
  tls_require_sni: bool(env.TIKTUNNEL_TLS_REQUIRE_SNI, fileControl.tls_require_sni !== false),
  tls_allow_no_sni: bool(env.TIKTUNNEL_TLS_ALLOW_NO_SNI, fileControl.tls_allow_no_sni === true),
  tls_redirect_http: bool(env.TIKTUNNEL_TLS_REDIRECT_HTTP, fileControl.tls_redirect_http === true),
  public_https_host: publicHttpsHost,
  public_https_port: num(env.TIKTUNNEL_PUBLIC_HTTPS_PORT || fileControl.public_https_port, 0),
  public_tcp_host: publicTcpHost,
  public_tcp_port: num(env.TIKTUNNEL_PUBLIC_TCP_PORT || env.SERVER_PORT || fileControl.public_tcp_port, 0),
  ws_path: str(env.WS_PATH || env.TIKTUNNEL_WS_PATH || fileControl.ws_path, '/vpn'),
  ws_max_payload: num(env.TIKTUNNEL_WS_MAX_PAYLOAD || fileControl.ws_max_payload, 1024 * 1024),
  ws_max_connections: num(env.MAX_CONNECTIONS || env.TIKTUNNEL_WS_MAX_CONNECTIONS || fileControl.ws_max_connections, 2000),
  ws_max_connections_per_user: num(env.TIKTUNNEL_WS_MAX_CONNECTIONS_PER_USER || fileControl.ws_max_connections_per_user, 8),
  ws_idle_timeout_ms: num(env.CONNECTION_IDLE_TIMEOUT || env.TIKTUNNEL_WS_IDLE_TIMEOUT_MS || fileControl.ws_idle_timeout_ms, 120000),
  ws_handshake_timeout_ms: num(env.TIKTUNNEL_WS_HANDSHAKE_TIMEOUT_MS || fileControl.ws_handshake_timeout_ms, 10000),
  ws_queue_limit: num(env.TIKTUNNEL_WS_QUEUE_LIMIT || fileControl.ws_queue_limit, 64),
  ws_queue_bytes: num(env.TIKTUNNEL_WS_QUEUE_BYTES || fileControl.ws_queue_bytes, 1024 * 1024),
  ws_heartbeat_ms: num(env.KEEPALIVE_INTERVAL || env.TIKTUNNEL_WS_HEARTBEAT_MS || fileControl.ws_heartbeat_ms, 20000),
  // TCP keepalive on the NAT-facing sockets, in addition to WS pings.
  tcp_keepalive_ms: num(env.TIKTUNNEL_TCP_KEEPALIVE_MS || fileControl.tcp_keepalive_ms, 20000),
  sse_heartbeat_ms: num(env.TIKTUNNEL_SSE_HEARTBEAT_MS || fileControl.sse_heartbeat_ms, 15000),
  ws_flush_ms: num(env.TIKTUNNEL_WS_FLUSH_MS || fileControl.ws_flush_ms, 2000),
  gaming_mtu: num(env.TIKTUNNEL_GAMING_MTU || fileControl.gaming_mtu, 1280),
  default_quota_gb: num(env.TIKTUNNEL_DEFAULT_QUOTA_GB || fileControl.default_quota_gb, 0),
  tfo_mode: str(env.TIKTUNNEL_TFO || fileControl.tfo_mode, 'auto').toLowerCase(),
  client_tfo_mode: str(env.TIKTUNNEL_CLIENT_TFO || fileControl.client_tfo_mode, 'auto').toLowerCase(),
  api24_enabled: bool(env.TIKTUNNEL_API24_ENABLED, fileControl.api24_enabled === true),
  api24_host: str(env.TIKTUNNEL_API24_HOST || fileControl.api24_host, 'api24-normal-alisg.tiktokv.com'),
  api24_port: num(env.TIKTUNNEL_API24_PORT || fileControl.api24_port, 443),
  api24_timeout_ms: num(env.TIKTUNNEL_API24_TIMEOUT_MS || fileControl.api24_timeout_ms, 8000),
  mux_max_connections: num(env.TIKTUNNEL_MUX_MAX_CONNECTIONS || fileControl.mux_max_connections, 4000),
  mux_classify_timeout_ms: num(env.TIKTUNNEL_MUX_CLASSIFY_TIMEOUT_MS || fileControl.mux_classify_timeout_ms, 5000),
  mux_idle_timeout_ms: num(env.TIKTUNNEL_MUX_IDLE_TIMEOUT_MS || fileControl.mux_idle_timeout_ms, 0),
  mux_socket_high_water_mark: num(env.TIKTUNNEL_MUX_SOCKET_HWM || fileControl.mux_socket_high_water_mark, 64 * 1024),
  // Stability knobs. Short aliases are accepted so an operator can set a
  // transport from a single ENV without knowing the legacy prefixed names.
  public_ws_host: str(env.WS_HOST || env.TIKTUNNEL_WS_HOST || fileControl.public_ws_host || '', ''),
  keepalive_enabled: bool(env.KEEPALIVE_ENABLED ?? env.TIKTUNNEL_KEEPALIVE_ENABLED, fileControl.keepalive_enabled !== false),
  keepalive_timeout_ms: num(env.KEEPALIVE_TIMEOUT || env.TIKTUNNEL_KEEPALIVE_TIMEOUT_MS || fileControl.keepalive_timeout_ms, 6000),
  reconnect_interval_ms: num(env.RECONNECT_INTERVAL || env.TIKTUNNEL_RECONNECT_INTERVAL_MS || fileControl.reconnect_interval_ms, 1000),
  reconnect_max_attempts: num(env.RECONNECT_MAX_ATTEMPTS || env.TIKTUNNEL_RECONNECT_MAX_ATTEMPTS || fileControl.reconnect_max_attempts, 8),
  cookie_secure: String(env.TIKTUNNEL_COOKIE_SECURE ?? fileControl.cookie_secure ?? 'auto').toLowerCase() === 'auto'
    ? tlsEnabled
    : bool(env.TIKTUNNEL_COOKIE_SECURE ?? fileControl.cookie_secure, false),
  web_enabled: env.TIKTUNNEL_DISABLE_WEB === '1' ? false : fileControl.web_enabled !== false,
  trust_client_ip_header: bool(env.TIKTUNNEL_TRUST_CLIENT_IP_HEADER, fileControl.trust_client_ip_header === true),
  destination_log_enabled: bool(env.TIKTUNNEL_DESTINATION_LOG, fileControl.destination_log_enabled !== false),
  quota_check_ms: num(env.TIKTUNNEL_QUOTA_CHECK_MS || fileControl.quota_check_ms, 10000),
  probe_endpoints: list(env.TIKTUNNEL_PROBE_ENDPOINTS || fileControl.probe_endpoints, ['1.1.1.1:443', '8.8.8.8:443']),
  tiktok_probe_host: str(env.TIKTUNNEL_PROBE_HOST || fileControl.tiktok_probe_host, 'tiktokv.com'),
  // Server-side network path discovery is opt-in and allow-listed. Values are
  // hostnames (optionally host:port); arbitrary user input is never accepted.
  path_targets: list(env.TIKTUNNEL_PATH_TARGETS || fileControl.path_targets, []),
  path_max_hops: num(env.TIKTUNNEL_PATH_MAX_HOPS || fileControl.path_max_hops, 16),
  // Keep the legacy local-dev controls available by default, but the backend
  // also requires a private endpoint before any lifecycle script can run.
  dev_controls: bool(env.TIKTUNNEL_DEV_CONTROLS, fileControl.dev_controls !== false),
  tun_mtu: num(env.TIKTUNNEL_TUN_MTU || fileControl.tun_mtu, 1400),
  singbox_version: str(env.SINGBOX_VERSION || fileControl.singbox_version, '1.14.5'),
  log_level: str(env.TIKTUNNEL_SINGBOX_LOG_LEVEL || fileControl.log_level, 'warn'),
  db_path: abs(env.TIKTUNNEL_DB_PATH || fileControl.db_path || 'database/control.db')
};

// Public port defaults: the mux port is the single public entry point.
if (!control.public_https_port) control.public_https_port = control.app_port;
if (!control.public_tcp_port) control.public_tcp_port = control.app_port;

// Never inject localhost as a client-facing endpoint. An unset host is an
// error, not a silent fallback to a machine that external iOS clients cannot
// reach. TIKTUNNEL_REQUIRE_PUBLIC_ENDPOINT=1 makes the control layer refuse to
// generate client configs until a real public host is configured.
control.require_public_endpoint = bool(env.TIKTUNNEL_REQUIRE_PUBLIC_ENDPOINT, false);
if (control.public_transport === 'ws') {
  if (!control.public_https_host) control.public_https_host = control.tls_hostname || '';
  if (!control.tls_hostname) control.tls_hostname = control.public_https_host;
}
if (!control.public_tcp_host) control.public_tcp_host = control.public_https_host || '';

// Fail fast on values that would start a half-broken VPN, and surface
// deployment mistakes as warnings instead of silent runtime failures.
const configErrors = [];
const configWarnings = [];
const port = (name, value, min = 1) => {
  if (!Number.isInteger(value) || value < min || value > 65535) configErrors.push(`${name}=${value}`);
};
port('app_port', control.app_port);
port('app_internal_port', control.app_internal_port);
port('singbox_ws_port', control.singbox_ws_port);
port('vmess_tcp_port', control.vmess_tcp_port);
if (control.app_port === control.app_internal_port) {
  configWarnings.push('app_port equals app_internal_port: the public mux and API will compete for the same socket');
}
if (control.tls_enabled && !control.tls_hostname) configErrors.push('TLS enabled without TLS_SERVER_NAME');
if (!/^\/[\w/.-]*$/.test(control.ws_path)) configErrors.push(`WS_PATH=${control.ws_path}`);
if (control.ws_idle_timeout_ms < control.ws_heartbeat_ms * 3) {
  configWarnings.push('ws_idle_timeout_ms below 3 heartbeat intervals; raised to the safe minimum');
  control.ws_idle_timeout_ms = control.ws_heartbeat_ms * 3;
}
if (control.ws_max_connections < 1 || control.mux_max_connections < 1) configErrors.push('MAX_CONNECTIONS must be >= 1');
if (control.reconnect_max_attempts < 0) configErrors.push('RECONNECT_MAX_ATTEMPTS must be >= 0');
if (control.public_ws_host && !/^[\w.-]+$/.test(control.public_ws_host)) configErrors.push(`WS_HOST=${control.public_ws_host}`);
if (control.require_public_endpoint && /^(127\.|10\.|192\.168\.|localhost$)/i.test(control.public_tcp_host)) {
  configWarnings.push('public endpoint is private while REQUIRE_PUBLIC_ENDPOINT=1; client config generation is blocked');
}
if (configErrors.length) throw new Error(`invalid control configuration: ${configErrors.join(', ')}`);
for (const w of configWarnings) process.stderr.write(`tiktunnel config warning: ${w}\n`);
control.config_warnings = configWarnings;

module.exports = {
  ROOT,
  settings,
  env,
  control,
  tls: {
    enabled: control.tls_enabled,
    cert: control.tls_cert,
    key: control.tls_key,
    hostname: control.tls_hostname,
    hostnames: control.tls_hostnames,
    minVersion: control.tls_min_version,
    maxVersion: control.tls_max_version,
    requireSni: control.tls_require_sni,
    allowNoSni: control.tls_allow_no_sni
  },
  serverHost: control.public_tcp_host,
  serverPort: control.public_tcp_port,
  protocol: 'vmess',
  maxUsers: num(env.MAX_USERS || settings.max_users, 3),
  adminUsername: env.ADMIN_USERNAME || '',
  adminPassword: env.ADMIN_PASSWORD || '',
  listenHost: settings.listen_host || '0.0.0.0',
  apiHost: settings.api_host || '127.0.0.1',
  apiPort: num(settings.api_port, 3000),
  security: settings.security || 'none',
  sni: settings.sni || '',
  transport: settings.transport || 'tcp',
  flow: settings.flow || '',
  mode: settings.mode || 'lab-local-only',
  dbPath: control.db_path
};
