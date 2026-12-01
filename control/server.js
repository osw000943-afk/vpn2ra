'use strict';

const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const http = require('node:http');
const https = require('node:https');
const dns = require('node:dns');
const crypto = require('node:crypto');
const { execFile, spawn } = require('node:child_process');
const bcrypt = require('bcryptjs');
const Fastify = require('fastify');
const { WebSocketServer, WebSocket } = require('ws');

const zlib = require('node:zlib');
const cdb = require('./db');
const envcfg = require('../config/runtime');
const { runDiagnostics } = require('./diagnostics');
const research = require('./research');
const api24 = require('./api24');
const globalWrapper = require('./global-wrapper');
const tfo = require('./tfo');
const mfa = require('./mfa');
const { certificateInfo } = require('./tls');
const { wsUpgradeProbe } = require('./ws-probe');
const sniConfig = require('./sni-config');
const connectionState = require('./connection-state');
const networkPath = require('./network-path');
const { probeWsDomain } = require('./ws-domain-diagnostics');
const { ROOT } = cdb;
let packageVersion = '0.0.0';
try {
  packageVersion = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version || packageVersion;
} catch {}
const tfoStatus = tfo.status(envcfg.control.tfo_mode);
const control = {
  ...envcfg.control,
  appHost: '127.0.0.1',
  appPort: Number(envcfg.control.app_port || 23952),
  internalPort: Number(envcfg.control.app_internal_port || 23950),
  publicTcpHost: envcfg.control.public_tcp_host,
  publicTcpPort: Number(envcfg.control.public_tcp_port || 23952),
  publicTransport: envcfg.control.public_transport,
  tcpKeepAliveMs: Number(envcfg.control.tcp_keepalive_ms || 20000),
  sseHeartbeatMs: Number(envcfg.control.sse_heartbeat_ms || 15000),
  cookieSecure: envcfg.control.cookie_secure === true,
  webEnabled: envcfg.control.web_enabled !== false
};

// Virtual node metadata. Server display name is derived from this table,
// never from the logged-in account's display_name/username.
const SERVER_META = {
  uset: { server_name: 'Tài khoản chính · Personal', server_type: 'main', server_role: 'personal' },
  gaming: { server_name: 'Gaming', server_type: 'gaming' }
};

const RESEARCH_TARGETS = [
  { id: 'api24', label: 'TikTok API24 (api24-normal-alisg.tiktokv.com)', host: 'api24-normal-alisg.tiktokv.com' },
  { id: 'tiktok', label: 'TikTok CDN (tiktokv.com)', host: 'tiktokv.com' },
  { id: 'youtube', label: 'YouTube (www.youtube.com)', host: 'www.youtube.com' },
  { id: 'apple', label: 'Safari/Apple (www.apple.com)', host: 'www.apple.com' },
  { id: 'github', label: 'GitHub (github.com)', host: 'github.com' },
  { id: 'cloudflare', label: 'Cloudflare (cloudflare.com)', host: 'cloudflare.com' }
];

const app = Fastify({
  logger: false,
  bodyLimit: 16 * 1024,
  trustProxy: false,
  connectionTimeout: 30000,
  keepAliveTimeout: 72000,
  requestTimeout: 0,
  maxRequestsPerSocket: 0
});
app.addContentTypeParser('application/octet-stream', { parseAs: 'buffer' }, (_req, body, done) => done(null, body));
const startedAt = Date.now();
const apiTimes = [];
const rateBuckets = new Map();
const mfaPending = new Map();
const activeWs = new Map();
const liveTraffic = new Map();
const lastTrafficSeen = new Map();
const speedPrev = new Map();
const deviceLastTraffic = new Map();
const loginFailures = new Map();
const TUN_MTU = Number(envcfg.control.tun_mtu || 1400);
const DUMMY_BCRYPT = bcrypt.hashSync(crypto.randomBytes(16).toString('hex'), 12);

function cookieMap(req) {
  const out = {};
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}
function clientIp(req) {
  const direct = String(req.ip || '');
  const forwarded = String(req.headers['x-tiktunnel-client-ip'] || '');
  // The port-mux forwards this header from loopback. Only trust it there:
  // an external client must not be able to choose its own rate-limit bucket.
  const fromMux = /^(127\.|::1$|::ffff:127\.)/.test(direct);
  if (fromMux && (envcfg.control.trust_client_ip_header === true || net.isIP(forwarded))) {
    if (net.isIP(forwarded)) return forwarded;
  }
  return direct;
}
function bearerToken(req) {
  const h = req.headers.authorization || '';
  return h.startsWith('Bearer ') ? h.slice(7).trim() : '';
}
function sessionUsable(s) {
  if (!s) return false;
  if (s.role === 'admin') return !!cdb.getAdmin();
  const u = cdb.getUser(s.user_id);
  return !!u && !u.revoked_at && u.enabled === 1;
}
function sessionFor(req) {
  const token = bearerToken(req);
  if (token) {
    const row = cdb.findApiToken(token);
    if (row) {
      const s = {
        id: `token:${row.id}`,
        token_id: row.id,
        user_id: row.user_id,
        role: row.role,
        csrf: null,
        bearer: true,
        expires_in: Math.max(0, Math.floor((Date.parse(row.access_expires_at) - Date.now()) / 1000))
      };
      return sessionUsable(s) ? s : null;
    }
  }
  const id = cookieMap(req).tiktunnel_session;
  const s = id ? cdb.getSession(id) : null;
  return s && sessionUsable(s) ? s : null;
}
function guard(req, reply, role) {
  const s = sessionFor(req);
  if (!s || (role === 'admin' && s.role !== 'admin')) {
    reply.code(401).send({ ok: false, error: 'unauthorized' });
    return null;
  }
  if (role === 'friend' && s.role !== 'friend') {
    reply.code(403).send({ ok: false, error: 'forbidden' });
    return null;
  }
  return { session: s, user: cdb.getUser(s.user_id), role: s.role };
}
function csrfOk(req, auth) {
  if (auth.session.bearer) return true;
  const a = Buffer.from(String(req.headers['x-csrf-token'] || ''));
  const b = Buffer.from(String(auth.session.csrf || ''));
  return a.length === b.length && a.length > 0 && crypto.timingSafeEqual(a, b);
}
function isUuid(v) {
  return typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
}
function setSessionCookie(reply, s) {
  const parts = [
    `tiktunnel_session=${encodeURIComponent(s.id)}`,
    'Path=/', 'HttpOnly', 'SameSite=Strict',
    `Max-Age=${Math.max(0, Math.floor((Date.parse(s.expiresAt) - Date.now()) / 1000))}`
  ];
  if (control.cookieSecure) parts.push('Secure');
  const csrfParts = [
    `tiktunnel_csrf=${encodeURIComponent(s.csrf)}`,
    'Path=/', 'SameSite=Strict',
    `Max-Age=${Math.max(0, Math.floor((Date.parse(s.expiresAt) - Date.now()) / 1000))}`
  ];
  if (control.cookieSecure) csrfParts.push('Secure');
  reply.header('Set-Cookie', [parts.join('; '), csrfParts.join('; ')]);
}
function clearSessionCookie(reply) {
  const secure = control.cookieSecure ? '; Secure' : '';
  reply.header('Set-Cookie', [
    `tiktunnel_session=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secure}`,
    `tiktunnel_csrf=; Path=/; SameSite=Strict; Max-Age=0${secure}`
  ]);
}
function rateLimited(req, key, limit, windowMs) {
  const k = `${clientIp(req)}|${key}`;
  const now = Date.now();
  let b = rateBuckets.get(k);
  if (!b || now >= b.reset) { b = { n: 0, reset: now + windowMs }; rateBuckets.set(k, b); }
  b.n++;
  if (rateBuckets.size > 2000) {
    for (const [x, v] of rateBuckets) if (v.reset < now) rateBuckets.delete(x);
    // Insertion-order eviction: a spoofed client-IP header can keep thousands
    // of buckets unexpired inside one window, so also drop the oldest ones.
    let excess = rateBuckets.size - 2000;
    for (const [x] of rateBuckets) {
      if (excess-- <= 0) break;
      rateBuckets.delete(x);
    }
  }
  return b.n > limit;
}
function validPassword(p) {
  return typeof p === 'string' && p.length >= 8 && p.length <= 200;
}
function validUsername(u) {
  return typeof u === 'string' && /^[A-Za-z0-9_.-]{2,32}$/.test(u.trim());
}
function publicUser(u) {
  const v = u ? cdb.getVpnClient(u.id) : null;
  const s = u ? cdb.getSubscription(u.id) : null;
  return {
    id: u?.id, username: u?.username, display_name: u?.display_name,
    enabled: u?.enabled === 1, exhausted: u?.exhausted === 1,
    created_at: u?.created_at, expires_at: u?.expires_at, revoked_at: u?.revoked_at,
    quota_bytes: u?.quota_bytes, used_upload: u?.used_upload, used_download: u?.used_download,
    remaining_bytes: Math.max(0, (u?.quota_bytes || 0) - (u?.used_upload || 0) - (u?.used_download || 0)),
    last_connection: u?.last_connection, last_seen: u?.last_seen,
    uuid: v?.uuid || null, subscription_token: s?.token || null, subscription_path: s?.path || null,
    vmess_uri: u ? vmessUri(u) : null,
    protocol: 'vmess',
    experimental_vmess_uri: u ? experimentalUri(u) : null,
    experimental_enabled: experimentalEnabled(),
    password_set: !!u?.password_hash
  };
}

function publicSelf(u) {
  const p = publicUser(u);
  delete p.subscription_token;
  delete p.subscription_path;
  delete p.uuid;
  return p;
}
function accountReady(u) {
  if (!u || u.revoked_at || u.enabled !== 1 || u.exhausted === 1) return false;
  if ((u.quota_bytes || 0) > 0 && (u.used_upload || 0) + (u.used_download || 0) >= u.quota_bytes) return false;
  if (u.expires_at && Date.parse(u.expires_at) <= Date.now()) return false;
  return true;
}
function sendConfigFile(reply, u, deviceId = null) {
  const uri = vmessUri(u, deviceId);
  if (!uri) return reply.code(404).send({ ok: false, error: 'not_found' });
  const name = String(u.username || 'tiktunnel').replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, 40);
  reply.header('Content-Disposition', `attachment; filename="tiktunnel-${name}.txt"`);
  reply.header('Cache-Control', 'no-store');
  reply.type('text/plain; charset=utf-8');
  return reply.send(uri + '\n');
}

function publicEndpoint() {
  if (control.publicTransport === 'ws') {
    const host = control.public_https_host || control.tls_hostname || '';
    const port = Number(control.public_https_port || control.app_port || 443);
    return {
      transport: 'ws', host, port,
      tls: control.tls_enabled === true,
      sni: control.tls_hostname || host,
      path: control.ws_path || '/vpn'
    };
  }
  return {
    transport: 'tcp',
    host: control.publicTcpHost || control.public_https_host || '',
    port: Number(control.publicTcpPort || control.app_port || 443),
    tls: false,
    sni: ''
  };
}
function publicEndpointString() {
  const ep = publicEndpoint();
  return `${ep.transport === 'ws' && ep.tls ? 'wss' : ep.transport}://${ep.host}:${ep.port}`;
}

// Some provider forwarders pass raw TCP but silently drop WebSocket Upgrade.
// In that case a VMess-WS client config can never connect. Probe the public
// endpoint once at startup (and periodically) and hand clients the transport
// that actually works, without changing the server's configured transport.
let wsCapability = { ok: null, at: 0, reason: 'unprobed' };
function wsProbeToken() {
  // Only accounts that can actually pass accountReady() may be used, or a
  // stale/expired token is misreported as a broken forwarder.
  for (const u of cdb.activeVpnUsers()) {
    const s = cdb.getSubscription(u.id);
    if (s && !s.revoked_at) return s.token;
  }
  return '';
}
async function refreshWsCapability() {
  try {
    const ep = publicEndpoint();
    if (ep.transport !== 'ws') {
      wsCapability = { ok: true, at: Date.now(), reason: 'transport_not_ws' };
      return wsCapability;
    }
    if (!ep.host) {
      wsCapability = { ok: null, at: Date.now(), reason: 'public_host_empty' };
      return wsCapability;
    }
    const token = wsProbeToken();
    if (!token) {
      wsCapability = { ok: null, at: Date.now(), reason: 'no_active_subscription' };
      return wsCapability;
    }
    // Probe the exact path a wrapped client will use, otherwise the probe can
    // pass while every real client path is rejected.
    const basePath = `${ep.path || '/vpn'}/${encodeURIComponent(token)}`;
    const probePath = wrapperActive()
      ? globalWrapper.applyConnectionConfig({ wsPath: basePath }, {}).wsPath
      : basePath;
    const r = await wsUpgradeProbe(publicOrigin(), probePath);
    wsCapability = { ok: r.ok === true, at: Date.now(), reason: r.reason || `http_${r.status}` };
  } catch (e) {
    wsCapability = { ok: null, at: Date.now(), reason: e.code || e.message };
  }
  return wsCapability;
}
// The global wrapper only makes sense when the public endpoint already
// terminates TLS and can carry a WS upgrade. Forcing WS on a plain TCP public
// port would contradict the configured public transport and break clients that
// follow it, so the wrapper stays inert there instead of rewriting configs.
function wrapperActive() {
  if (!globalWrapper.isEnabled()) return false;
  const ep = publicEndpoint();
  return ep.transport === 'ws' && ep.tls === true;
}
function clientEndpoint() {
  const ep = publicEndpoint();
  if (ep.transport === 'ws' && wsCapability.ok === false && !wrapperActive()) {
    // Keep TLS/SNI: a TLS-only mux rejects plaintext TCP on its public port.
    return { ...ep, transport: 'tcp', path: '', fallback_reason: 'ws_upgrade_unavailable' };
  }
  return wrapperActive() ? globalWrapper.applyEndpoint(ep) : ep;
}
function publicOrigin() {
  const ep = publicEndpoint();
  const scheme = ep.transport === 'ws' && ep.tls ? 'https' : 'http';
  const defaultPort = scheme === 'https' ? 443 : 80;
  const host = String(ep.host || '').includes(':') && !String(ep.host).startsWith('[')
    ? `[${ep.host}]` : ep.host;
  return `${scheme}://${host}${ep.port && ep.port !== defaultPort ? `:${ep.port}` : ''}`;
}

function endpointConnectionDefaults(ep, overrides = {}) {
  return {
    sni: ep.sni || '',
    tlsServerName: ep.sni || '',
    wsHost: ep.host || '',
    httpHost: ep.host || '',
    destinationDomain: ep.host || '',
    dnsServer: '',
    alpn: '',
    wsPath: overrides.wsPath || ep.path || '',
    tlsVerification: ep.tls === true
  };
}
function effectiveConnectionConfig(userId, ep, overrides) {
  const resolved = sniConfig.resolve(endpointConnectionDefaults(ep, overrides), cdb.getConnectionConfig(userId));
  // Pass the resolved WS path so the wrapper prefixes it instead of replacing
  // it. The token segment must survive wrapping or the WS upgrade is rejected.
  if (!wrapperActive()) return resolved;
  return globalWrapper.applyConnectionConfig(resolved, {
    serverType: overrides && overrides.serverType,
    wsPath: resolved.wsPath
  });
}
function connectionConfigResponse(userId, ep, overrides) {
  const saved = cdb.getConnectionConfig(userId);
  const effective = effectiveConnectionConfig(userId, ep, overrides);
  const validation = sniConfig.validate(effective, {
    tls: ep.tls === true,
    network: ep.transport,
    protocol: 'vmess'
  });
  return {
    ok: true,
    transport: ep.transport,
    tls: ep.tls === true,
    network: ep.transport,
    protocol: 'vmess',
    saved,
    effective,
    defaults: endpointConnectionDefaults(ep, overrides),
    fields: sniConfig.describe(saved, endpointConnectionDefaults(ep, overrides)),
    validation,
    capabilities: {
      sni: ep.tls === true,
      wsHost: ep.transport === 'ws',
      httpHost: ep.transport === 'ws',
      wsPath: ep.transport === 'ws',
      alpn: ep.tls === true,
      tlsVerification: ep.tls === true,
      dnsServer: true
    },
    note: 'Trường độc lập không bị ghi đè. Auto Sync chỉ cập nhật các trường phụ thuộc chưa được người dùng đặt riêng.'
  };
}

let internetState = { ok: null, checked_at: 0, reason: 'unprobed', dns_ok: null, dns_checked_at: 0 };
function probeTcp(host, port, timeoutMs) {
  return new Promise((resolve) => {
    let done = false;
    const socket = net.createConnection({ host, port });
    const finish = (ok, reason) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { socket.destroy(); } catch {}
      resolve({ ok, reason });
    };
    const timer = setTimeout(() => finish(false, 'timeout'), timeoutMs);
    socket.once('connect', () => finish(true, 'connected'));
    socket.once('error', (e) => finish(false, e.code || e.message));
  });
}
async function refreshInternetState() {
  const targets = (control.probe_endpoints || []).map((s) => String(s).split(':')).filter((p) => p.length >= 2);
  const checks = await Promise.all(targets.slice(0, 3).map(async ([host, port]) =>
    probeTcp(host, Number(port), 2500)));
  const dnsHost = String(control.tiktok_probe_host || 'tiktokv.com');
  let dnsOk = null;
  try {
    await Promise.race([
      dns.promises.lookup(dnsHost).then(() => { dnsOk = true; }, () => { dnsOk = false; }),
      new Promise((_, reject) => setTimeout(() => reject(new Error('dns_timeout')), 2500))
    ]);
  } catch { dnsOk = false; }
  internetState = {
    ok: checks.length ? checks.some((c) => c.ok) : null,
    checked_at: Date.now(),
    reason: checks.length ? (checks.some((c) => c.ok) ? 'reachable' : checks[0].reason) : 'no_probe_endpoints',
    // TCP reachability and DNS are separate signals; a TCP-only probe must
    // never be used to claim that name resolution works.
    dns_ok: dnsOk,
    dns_checked_at: Date.now(),
    dns_host: dnsHost
  };
  return internetState;
}
function muxUserOpen(userId) {
  try {
    const s = JSON.parse(fs.readFileSync(path.join(ROOT, 'logs', 'mux-status.json'), 'utf8'));
    return Number(s?.connections?.by_user?.[String(userId)] || 0) > 0;
  } catch { return false; }
}
function verifiedConnectionState(user) {
  const stats = liveStats(user);
  const muxOpen = muxUserOpen(user.id);
  const err = userLastError.get(user.id);
  const recentError = err && Date.now() - err.at < 60000 ? err.reason : '';
  return connectionState.derive({
    desired: accountReady(user) === true,
    // Only an actual live socket counts: an WS pair or an authenticated VMess
    // connection tracked by port-mux. Recent traffic alone is NOT connection
    // evidence and must not produce ONLINE.
    wsOpen: stats.tunnel_open === true || muxOpen === true,
    connection_evidence: muxOpen ? 'port_mux_socket' : (stats.tunnel_open ? 'ws_pair' : null),
    bytesObserved: stats.used_bytes !== null && Number(stats.used_bytes) > 0,
    lastTrafficAt: stats.last_traffic_at ? Date.parse(stats.last_traffic_at) : 0,
    lastLivenessAt: stats.last_liveness_at ? Date.parse(stats.last_liveness_at) : 0,
    internetReachable: internetState.ok,
    dnsFailure: internetState.dns_ok === false,
    serverReady: processAlive(readPid('sing-box')) && processAlive(readPid('port-mux')),
    lastError: recentError,
    authFailure: /auth|unauthorized|unauth|authentication/i.test(recentError),
    attempts: userLastError.has(user.id) ? 1 : 0,
    checkedSignalAt: internetState.checked_at,
    freshMs: 10000,
    staleMs: 60000
  });
}

const endpointCheckCache = new Map();
function isPrivateOrLocalHost(host) {
  const h = String(host || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (h === 'localhost' || h.endsWith('.local') || h === '::1') return true;
  if (/^127\./.test(h) || /^10\./.test(h) || /^192\.168\./.test(h)) return true;
  const m = h.match(/^172\.(\d+)\./);
  if (m && Number(m[1]) >= 16 && Number(m[1]) <= 31) return true;
  return false;
}
async function checkPublicEndpoint(token, uuid) {
  const ep = publicEndpoint();
  const origin = publicOrigin();
  const key = `${ep.host}:${ep.port}|${token}|${uuid || ''}`;
  const cached = endpointCheckCache.get(key);
  if (cached && Date.now() - cached.at < 60000) return cached.value;
  let healthOk = false, subscriptionOk = false, uuidMatch = false, error = '';
  try {
    const r = await fetch(`${origin}/health`, { signal: AbortSignal.timeout(3000) });
    healthOk = r.ok && (await r.json().catch(() => ({}))).ok === true;
  } catch (e) { error = e.name || e.message; }
  if (token) {
    try {
      const r = await fetch(`${origin}/api/sub/${encodeURIComponent(token)}?raw=1`, { signal: AbortSignal.timeout(3000) });
      const text = (await r.text()).trim();
      subscriptionOk = r.ok && text.startsWith('vmess://');
      uuidMatch = !!uuid && text.includes(uuid);
    } catch (e) { error = error || (e.name || e.message); }
  }
  const privateHost = isPrivateOrLocalHost(ep.host);
  const ok = healthOk && subscriptionOk && uuidMatch && !privateHost;
  const reason = privateHost ? 'endpoint_is_loopback_or_private'
    : !healthOk ? 'health_unreachable'
      : !subscriptionOk || !uuidMatch ? 'subscription_from_different_instance'
        : 'ok';
  const fix = reason === 'endpoint_is_loopback_or_private'
    ? 'Set SERVER_HOST/TIKTUNNEL_PUBLIC_TCP_HOST to the real public hostname that forwards to this instance.'
    : reason === 'subscription_from_different_instance'
      ? 'Deploy this code and the same DB/account on the public host, or point the client to the instance containing this UUID.'
      : reason === 'health_unreachable'
        ? 'Check public port forwarding and that the control server is running on the public host.'
        : '';
  const value = {
    ok, reason, fix, error: error || null,
    endpoint: publicEndpointString(), private_host: privateHost,
    health_ok: healthOk, subscription_ok: subscriptionOk, uuid_match: uuidMatch,
    checked_at: new Date().toISOString(),
    note: 'Checked from the server against the configured public endpoint; client-side connectivity still must be verified on the device.'
  };
  if (endpointCheckCache.size > 200) endpointCheckCache.clear();
  endpointCheckCache.set(key, { at: Date.now(), value });
  return value;
}

function vmessUri(u, deviceId = null, opts = {}) {
  const v = cdb.getVpnClient(u.id);
  const s = cdb.getSubscription(u.id);
  if (!v || !s) return null;
  const ep = clientEndpoint();
  // An empty host can never produce a usable client config. Loopback/LAN is
  // refused when strict public-endpoint mode is on (the deployed default).
  if (!ep.host) return null;
  if (control.require_public_endpoint && isPrivateOrLocalHost(ep.host)) return null;
  const eff = effectiveConnectionConfig(u.id, ep, { wsPath: s.path, serverType: opts.serverType || 'main' });
  const isWs = ep.transport === 'ws';
  const server = opts.server || eff.destinationDomain || ep.host;
  const tls = ep.tls === true;
  const pathValue = isWs
    ? (eff.wsPath || s.path) + (cdb.validDeviceId(deviceId) ? `.${deviceId}` : '')
    : '';
  const obj = {
    v: '2',
    ps: String(opts.label || SERVER_META.uset.server_name),
    add: server,
    port: String(ep.port),
    id: v.uuid,
    aid: '0',
    scy: 'auto',
    net: isWs ? 'ws' : 'tcp',
    type: 'none',
    host: isWs ? (eff.wsHost || ep.host) : '',
    path: pathValue,
    tls: tls ? 'tls' : '',
    sni: tls ? (eff.sni || ep.sni || '') : ''
  };
  if (tls && eff.alpn) obj.alpn = String(eff.alpn);
  const uri = `vmess://${Buffer.from(JSON.stringify(obj)).toString('base64')}`;
  // The wrapper must only decorate the URI; the token-bearing path is already
  // final here and is passed through verbatim.
  if (!wrapperActive()) return uri;
  return globalWrapper.applyUri(uri, { serverType: opts.serverType || 'main', path: pathValue });
}


function experimentalConfig() { return cdb.getExperimentalConfig(); }
function experimentalEnabled() { return experimentalConfig().enabled === true; }
function experimentalUri(u, deviceId = null) {
  const cfg = experimentalConfig();
  if (!cfg.enabled) return null;
  const v = cdb.getVpnClient(u.id);
  if (!v) return null;
  const uuid = cfg.uuid_mode === 'shared'
    ? (cfg.uuid || v.uuid)
    : cdb.getOrCreateExperimentalUuid(u.id);
  if (!uuid) return null;
  const address = cfg.server_address || control.publicTcpHost;
  const port = Number(cfg.server_port || control.publicTcpPort);
  const sni = cfg.sni || address;
  const host = cfg.host || address;
  const pathValue = (cfg.ws_path || '/vpn') + (cdb.validDeviceId(deviceId) ? `.${deviceId}` : '');
  const obj = {
    v: '2', ps: (u.display_name || u.username) + ' Experimental', add: address, port: String(port),
    id: uuid, aid: '0', scy: 'auto', net: cfg.network === 'tcp' ? 'tcp' : 'ws', type: 'none',
    host: cfg.network === 'tcp' ? '' : host,
    path: cfg.network === 'tcp' ? '' : pathValue,
    tls: cfg.tls_mode === 'tls' ? 'tls' : '',
    sni: sni
  };
  const uri = `vmess://${Buffer.from(JSON.stringify(obj)).toString('base64')}`;
  if (!wrapperActive()) return uri;
  return globalWrapper.applyUri(uri, { serverType: 'main', path: pathValue });
}
function buildFullTunnelProfile(u, deviceId = null, opts = {}) {
  const v = cdb.getVpnClient(u.id);
  const s = cdb.getSubscription(u.id);
  if (!v || !s) return null;
  const ep = clientEndpoint();
  const tcp = ep.transport === 'tcp';
  const eff = effectiveConnectionConfig(u.id, ep, { wsPath: s.path });
  const serverHost = eff.destinationDomain || ep.host;
  const tlsObject = ep.tls
    ? { enabled: true, server_name: eff.tlsServerName || eff.sni || ep.sni,
        ...(eff.alpn ? { alpn: String(eff.alpn).split(',').map((x) => x.trim()).filter(Boolean) } : {}) }
    : null;
  // The remote client OS is unknown from the server, so "auto" deliberately
  // leaves TFO out. It can be requested per profile (?tfo=1) or enabled for all
  // generated profiles with client_tfo_mode=on. sing-box falls back to a normal
  // TCP connect if the client kernel cannot use TFO.
  const enableTfo = opts.tfo === true
    || (opts.tfo === undefined && String(control.client_tfo_mode || 'auto').toLowerCase() === 'on');
  const tfoFields = enableTfo ? { tcp_fast_open: true } : {};
  const vmessBase = {
    type: 'vmess', tag: 'proxy',
    server: serverHost, server_port: ep.port,
    uuid: v.uuid, security: 'auto', packet_encoding: 'xudp', domain_resolver: 'local-dns'
  };
  const outbound = tcp
    ? {
        ...vmessBase,
        ...(tlsObject ? { tls: tlsObject } : {}),
        ...tfoFields
      }
    : {
        ...vmessBase,
        transport: {
          type: 'ws',
          path: (eff.wsPath || s.path) + (cdb.validDeviceId(deviceId) ? `.${deviceId}` : ''),
          headers: { Host: eff.wsHost || ep.host }
        },
        ...(tlsObject ? { tls: tlsObject } : {}),
        ...tfoFields
      };
  const dnsServers = [
    { type: 'https', tag: 'remote-dns', server: '1.1.1.1', detour: 'proxy' },
    { type: 'https', tag: 'remote-dns-2', server: '8.8.8.8', detour: 'proxy' },
    { type: 'local', tag: 'local-dns' }
  ];
  if (eff.dnsServer) {
    dnsServers.unshift({ type: 'udp', tag: 'user-dns', server: String(eff.dnsServer), detour: 'proxy' });
  }
  const config = {
    log: { level: 'warn', timestamp: true },
    dns: {
      servers: dnsServers,
      rules: [
        { domain: [serverHost, eff.sni].filter(Boolean), server: 'local-dns' },
        { domain_suffix: ['.local', '.lan', '.internal'], server: 'local-dns' }
      ],
      final: eff.dnsServer ? 'user-dns' : 'remote-dns'
    },
    inbounds: [
      {
        type: 'tun', tag: 'tun-in',
        address: ['172.19.0.1/30', 'fdfe:dcba:9876::1/126'],
        mtu: Number(control.tun_mtu || TUN_MTU || 1400),
        auto_route: true,
        strict_route: true,
        stack: 'system'
      }
    ],
    outbounds: [
      outbound,
      { type: 'direct', tag: 'direct' },
      { type: 'block', tag: 'block' }
    ],
    route: {
      rules: [
        { ip_is_private: true, outbound: 'direct' },
        { protocol: 'dns', action: 'hijack-dns' }
      ],
      final: 'proxy',
      auto_detect_interface: true,
      default_domain_resolver: 'remote-dns'
    }
  };
  return {
    config,
    meta: {
      profile: 'tiktunnel-full-tunnel',
      applies_to: 'sing-box client (desktop/Android/macOS). iOS system VPN still requires a NetworkExtension app or Shadowrocket.',
      ipv4: 'all IPv4 routed through the VPN outbound',
      ipv6: 'IPv6 is routed into the tunnel; no outside-tunnel IPv6 route is configured',
      dns: 'DNS uses two remote resolvers through the tunnel with a local fallback for the proxy hostname and .local/.lan/.internal names',
       udp: 'UDP forwarded via VMess xudp; TCP via VMess',
      stability: 'private/LAN ranges go direct so local router/admin pages keep working while VPN is on; lower MTU reduces fragmentation on some links',
      tcp_fast_open: enableTfo
        ? 'requested; the client OS/kernel must support TFO, otherwise sing-box performs a normal TCP connect'
        : 'not requested (remote client capability is unknown; use ?tfo=1 or client_tfo_mode=on to opt in)',
      routing_check: 'verify with a public IP echo after connecting; this file does not guarantee carrier-side behaviour',
      reconnect: 'the client is responsible for reconnect/backoff; the server enforces heartbeat, idle timeout and bounded queues'
    }
  };
}

function buildGamingProfile(u, deviceId = null, opts = {}) {
  const v = cdb.getVpnClient(u.id);
  const s = cdb.getSubscription(u.id);
  if (!v || !s) return null;
  const ep = clientEndpoint();
  const tcp = ep.transport === 'tcp';
  const eff = effectiveConnectionConfig(u.id, ep, { wsPath: s.path, serverType: opts.serverType || 'gaming' });
  const enableTfo = opts.tfo === true
    || (opts.tfo === undefined && String(control.client_tfo_mode || 'auto').toLowerCase() === 'on');
  const outbound = {
    type: 'vmess', tag: 'gaming-proxy',
    server: eff.destinationDomain || ep.host, server_port: ep.port,
    uuid: v.uuid, security: 'auto',
    packet_encoding: 'xudp',
    domain_resolver: 'local-dns',
    ...(enableTfo ? { tcp_fast_open: true } : {})
  };
  if (ep.tls) {
    outbound.tls = {
      enabled: true,
      server_name: eff.tlsServerName || eff.sni || ep.sni,
      ...(eff.alpn ? { alpn: String(eff.alpn).split(',').map((x) => x.trim()).filter(Boolean) } : {})
    };
  }
  if (!tcp) {
    outbound.transport = {
      type: 'ws',
      path: (eff.wsPath || s.path) + (cdb.validDeviceId(deviceId) ? `.${deviceId}` : ''),
      headers: { Host: eff.wsHost || ep.host }
    };
  }
  const config = {
    log: { level: 'warn', timestamp: true },
    dns: { strategy: 'ipv4_only', servers: [{ type: 'local', tag: 'local-dns' }], final: 'local-dns' },
    inbounds: [{
      type: 'tun', tag: 'tun-in',
      address: ['172.19.0.1/30', 'fdfe:dcba:9876::1/126'],
      mtu: Number(control.gaming_mtu || 1280),
      auto_route: true, strict_route: true, stack: 'system'
    }],
    outbounds: [
      outbound,
      { type: 'direct', tag: 'direct' },
      { type: 'block', tag: 'block' }
    ],
    route: {
      rules: [
        { ip_is_private: true, outbound: 'direct' },
        { protocol: 'dns', outbound: 'direct' }
      ],
      final: 'gaming-proxy',
      auto_detect_interface: true
    }
  };
  return {
    config,
    meta: {
      profile: 'tiktunnel-gaming',
      udp: 'UDP uses VMess xudp; small game packets are not forced through a TCP-based DNS lookup',
      dns: 'local resolver is used on purpose: game hostnames resolve on the device to reduce added RTT (DNS queries are outside the tunnel)',
      ipv6: 'ipv4_only avoids IPv6 attempts where the game server has no IPv6 route',
      mtu: `tun MTU=${Number(control.gaming_mtu || 1280)}; lower MTU can reduce fragmentation on some links, measure on your own network`,
      tcp_fast_open: enableTfo ? 'requested (client kernel must support it, otherwise normal TCP)' : 'not requested; use ?tfo=1 to opt in',
      routing: 'private/LAN ranges and DNS go direct; all other traffic uses the gaming outbound',
      honesty: 'This profile optimises packet handling only. It cannot guarantee lower ping; measure with the Game Ping tool.'
    }
  };
}

function buildSmartProfile(u, deviceId = null, opts = {}) {
  const full = buildFullTunnelProfile(u, deviceId, opts);
  const gaming = buildGamingProfile(u, deviceId, opts);
  if (!full || !gaming) return null;
  const config = JSON.parse(JSON.stringify(full.config));
  const nodeUset = { ...JSON.parse(JSON.stringify(full.config.outbounds[0])), tag: 'node-uset' };
  const nodeGaming = { ...JSON.parse(JSON.stringify(gaming.config.outbounds[0])), tag: 'node-gaming' };
  config.outbounds = [
    nodeUset,
    nodeGaming,
    { type: 'urltest', tag: 'auto', outbounds: ['node-uset', 'node-gaming'],
      url: 'https://www.apple.com', interval: '3m', tolerance: 50 },
    { type: 'selector', tag: 'select', outbounds: ['auto', 'node-uset', 'node-gaming'], default: 'auto' },
    { type: 'direct', tag: 'direct' },
    { type: 'block', tag: 'block' }
  ];
  for (const server of config.dns?.servers || []) {
    if (server.detour === 'proxy') server.detour = 'auto';
  }
  config.route.final = 'auto';
  return {
    config,
    meta: {
      profile: 'tiktunnel-smart',
      nodes: ['uset', 'gaming'],
      auto: 'urltest measures both nodes against https://www.apple.com every 3 minutes; tolerance 50ms prevents flapping',
      failover: 'if one node fails its health check, sing-box routes through the other automatically',
      selector: 'the "select" outbound lets the user force auto/uset/gaming manually',
      client_support: 'sing-box desktop/Android/macOS only. Shadowrocket does not support urltest/selector groups — use the plain VMess URI there.',
      honesty: 'The server cannot know which node is faster for your device; the client measures it locally. No fake speed claim.'
    }
  };
}

let applyChain = Promise.resolve();
function applyConfig() {
  applyChain = applyChain.catch(() => {}).then(() => new Promise((resolve, reject) => {
    execFile('bash', [path.join(ROOT, 'scripts', 'apply-control-config.sh')], { cwd: ROOT, timeout: 15000 },
      (err) => (err ? reject(new Error('apply_failed')) : resolve()));
  }));
  return applyChain;
}

app.addHook('onRequest', async (req, reply) => {
  const t = process.hrtime.bigint();
  req._t = t;
  reply.header('X-Content-Type-Options', 'nosniff');
  reply.header('X-Frame-Options', 'DENY');
  reply.header('Referrer-Policy', 'no-referrer');
  reply.header('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
  reply.header('X-Permitted-Cross-Domain-Policies', 'none');
  if (control.tls_enabled === true) reply.header('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  reply.header('Content-Security-Policy', "default-src 'self'; script-src 'self' https://cdn.jsdelivr.net; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'");
  if (req.url.startsWith('/api/') && rateLimited(req, 'api', 180, 60000)) {
    return reply.code(429).send({ ok: false, error: 'rate_limited' });
  }
});
app.addHook('onResponse', async (req) => {
  if (!req._t) return;
  apiTimes.push(Number(process.hrtime.bigint() - req._t) / 1e6);
  if (apiTimes.length > 200) apiTimes.shift();
});
// Compress JSON metadata/API responses when the client advertises support.
// This never touches VPN payloads (VMess traffic does not pass through Fastify)
// and never re-compresses already-compressed or binary bodies. VMess payloads
// are not handled by Fastify at all.
app.addHook('onSend', async (req, reply, payload) => {
  try {
    if (String(req.url).startsWith('/api/') && !reply.getHeader('cache-control')) {
      reply.header('Cache-Control', 'no-store');
    }
    if (req.method === 'HEAD' || reply.statusCode !== 200) return payload;
    if (!String(reply.getHeader('content-type') || '').includes('application/json')) return payload;
    if (reply.getHeader('content-encoding')) return payload;
    const body = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload));
    if (body.length < 1024) return payload;
    const accept = String(req.headers['accept-encoding'] || '');
    if (/\bbr\b/.test(accept)) {
      const out = zlib.brotliCompressSync(body, {
        params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: body.length }
      });
      reply.header('Content-Encoding', 'br');
      reply.header('Vary', 'Accept-Encoding');
      reply.header('Content-Length', out.length);
      return out;
    }
    if (/\bgzip\b/.test(accept)) {
      const out = zlib.gzipSync(body, { level: 6 });
      reply.header('Content-Encoding', 'gzip');
      reply.header('Vary', 'Accept-Encoding');
      reply.header('Content-Length', out.length);
      return out;
    }
  } catch {}
  return payload;
});
app.setErrorHandler((err, req, reply) => {
  const status = Number(err?.statusCode || err?.status || 0);
  if (status >= 400 && status < 500) {
    return reply.code(status).send({ ok: false, error: 'bad_request' });
  }
  process.stderr.write(`control request error ${req?.method || '-'} ${req?.url || '-'}: ${err?.stack || err?.message || err}\n`);
  return reply.code(500).send({ ok: false, error: 'internal_error' });
});

function readStatic(name, type) {
  return (req, reply) => {
    if (!control.webEnabled) return reply.code(404).send({ ok: false, error: 'web_disabled' });
    reply.header('Cache-Control', 'no-store, max-age=0');
    let body = fs.readFileSync(path.join(ROOT, 'web', name));
    if (name.endsWith('.html')) {
      body = Buffer.from(body.toString('utf8').replace(/__VER__/g, packageVersion));
    }
    reply.type(type).send(body);
  };
}
for (const p of ['/', '/admin', '/friend', '/setup', '/login']) {
  app.get(p, readStatic('index.html', 'text/html; charset=utf-8'));
}
app.get('/style.css', readStatic('style.css', 'text/css; charset=utf-8'));
app.get('/app.js', readStatic('app.js', 'application/javascript; charset=utf-8'));
app.get('/boot-guard.js', readStatic('boot-guard.js', 'application/javascript; charset=utf-8'));
app.get('/plan-check', readStatic('plan-check.html', 'text/html; charset=utf-8'));
app.get('/plan-check.js', readStatic('plan-check.js', 'application/javascript; charset=utf-8'));
// Static, browser-side config serializers. Allow-listed files only: this adds
// no API route, accepts no user input in paths and exposes no server secrets.
const CONFIG_EXPORT_FILES = new Set([
  'index.js', 'config-validator.js', 'uri-builder.js',
  'base-serializer.js', 'shadowrocket-serializer.js', 'v2box-serializer.js'
]);
app.get('/config-export/:file', (req, reply) => {
  if (!control.webEnabled) return reply.code(404).send({ ok: false, error: 'web_disabled' });
  const name = String(req.params.file || '');
  if (!CONFIG_EXPORT_FILES.has(name)) return reply.code(404).send({ ok: false, error: 'not_found' });
  let body;
  try { body = fs.readFileSync(path.join(ROOT, 'config-export', name)); }
  catch { return reply.code(404).send({ ok: false, error: 'not_found' }); }
  return reply.header('Cache-Control', 'no-store, max-age=0')
    .type('application/javascript; charset=utf-8').send(body);
});
const SHARED_MODULE_FILES = new Set(['sni-config.js', 'connection-state.js']);
app.get('/shared/:file', (req, reply) => {
  if (!control.webEnabled) return reply.code(404).send({ ok: false, error: 'web_disabled' });
  const name = String(req.params.file || '');
  if (!SHARED_MODULE_FILES.has(name)) return reply.code(404).send({ ok: false, error: 'not_found' });
  let body;
  try { body = fs.readFileSync(path.join(ROOT, 'control', name)); }
  catch { return reply.code(404).send({ ok: false, error: 'not_found' }); }
  return reply.header('Cache-Control', 'no-store, max-age=0')
    .type('application/javascript; charset=utf-8').send(body);
});
// Organized static asset tree. Only allow-listed folders and safe filenames
// are served; no directory listing, no path traversal.
const ASSET_FOLDERS = new Set(['backgrounds', 'illustrations', 'status', 'branding']);
const ASSET_TYPES = {
  '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.jpg': 'image/jpeg'
};
app.get('/assets/:folder/:file', (req, reply) => {
  if (!control.webEnabled) return reply.code(404).send({ ok: false, error: 'web_disabled' });
  const folder = String(req.params.folder || '');
  const file = String(req.params.file || '');
  if (!ASSET_FOLDERS.has(folder) || !/^[a-z0-9][a-z0-9-]{0,63}\.(svg|png|webp|jpg)$/.test(file)) {
    return reply.code(404).send({ ok: false, error: 'not_found' });
  }
  const type = ASSET_TYPES[path.extname(file)];
  let body;
  try { body = fs.readFileSync(path.join(ROOT, 'web', 'assets', folder, file)); }
  catch { return reply.code(404).send({ ok: false, error: 'not_found' }); }
  return reply.header('Cache-Control', 'public, max-age=86400')
    .header('X-Content-Type-Options', 'nosniff').type(type).send(body);
});

app.get('/health', async () => ({
  ok: true,
  service: 'tiktunnel-control',
  api_version: 2,
  mode: control.publicTransport,
  transport: publicEndpoint().transport,
  tls: control.tls_enabled === true,
  ws_enabled: !!control.ws_path,
  web_enabled: control.webEnabled,
  tcp_fast_open: { server: tfoStatus.server, client: tfoStatus.client, mode: tfoStatus.mode, fallback: tfoStatus.fallback },
  db_ok: (() => { try { return String(cdb.db.prepare('PRAGMA quick_check').get()?.quick_check || '').toLowerCase() === 'ok'; } catch { return false; } })(),
  sing_box: processAlive(readPid('sing-box')),
  uptime_s: Math.floor((Date.now() - startedAt) / 1000)
}));

app.get('/api', async () => ({
  ok: true,
  service: 'tiktunnel-control',
  api_version: 2,
  auth: ['bearer', 'cookie'],
  transport: publicEndpoint().transport,
  tls: control.tls_enabled === true,
  ws_path: control.ws_path,
  public_endpoint: publicEndpointString(),
  client_endpoint: (() => { const c = clientEndpoint();
    return `${c.transport === 'ws' && c.tls ? 'wss' : c.transport}://${c.host}:${c.port}`; })(),
  ws_upgrade: { ok: wsCapability.ok === true,
    state: wsCapability.ok === true ? 'ok' : wsCapability.ok === false ? 'unavailable' : 'unknown',
    reason: wsCapability.reason },
  web_enabled: control.webEnabled,
  tcp_fast_open: { server: tfoStatus.server, client: tfoStatus.client, mode: tfoStatus.mode, fallback: tfoStatus.fallback },
  api24: { enabled: api24.getConfig().enabled, host: api24.getConfig().host, note: 'Research profile only; never used as the VPN outbound.' },
  endpoints: {
    login: 'POST /api/tikfl/login',
    refresh: 'POST /api/auth/refresh',
    me: 'GET /api/auth/me',
    config: 'GET /api/vpn/config',
    status: 'GET /api/vpn/status',
    metrics: 'GET /api/vpn/metrics',
    connection_config: 'GET,PUT,DELETE /api/vpn/connection-config',
    ws_domain_diagnostics: 'POST /api/vpn/diagnostics/ws-domain',
    import: 'GET /api/friend/import',
    live: 'GET /api/friend/live',
    ping: 'GET /api/net/ping',
    speedtests: 'GET /api/friend/speedtests',
    api24: 'GET /api/admin/api24, POST /api/admin/api24, POST /api/admin/api24/run, POST /api/admin/api24/bench, GET /api/admin/ledger',
    vpn: 'GET /api/admin/vpn/status, GET /api/admin/vpn/health, POST /api/admin/vpn/start, POST /api/admin/vpn/stop, POST /api/admin/vpn/restart',
    report: 'GET /api/admin/report'
  },
  docs: 'APP_API.md'
}));

async function handleLogin(req, reply, { withTokens }) {
  const username = typeof req.body?.username === 'string' ? req.body.username.trim() : '';
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  const key = `${clientIp(req)}|${username || '-'}`;
  const now = Date.now();
  const failures = loginFailures.get(key);
  if (failures && failures.n >= 5 && failures.until > now) {
    cdb.securityEvent('anonymous', 'login_locked', username, clientIp(req), `until=${new Date(failures.until).toISOString()}`);
    return reply.code(429).send({ ok: false, error: 'too_many_attempts' });
  }
  if (rateLimited(req, 'login', 10, 300000)) {
    cdb.securityEvent('anonymous', 'rate_limited', 'login', clientIp(req));
    return reply.code(429).send({ ok: false, error: 'too_many_attempts' });
  }
  if (!username || !password || username.length > 32 || password.length > 200) {
    return reply.code(400).send({ ok: false, error: 'invalid_input' });
  }
  const admin = cdb.getAdmin();
  let user = null, role = null;
  if (admin && admin.username === username) { user = admin; role = 'admin'; }
  else {
    const f = cdb.getUserByUsername(username);
    if (f && f.password_hash && f.enabled === 1 && !f.revoked_at) { user = f; role = 'friend'; }
  }
  const hash = user?.password_hash || DUMMY_BCRYPT;
  const passwordOk = await bcrypt.compare(password, hash);
  if (!user || !passwordOk) {
    const n = (failures && failures.until <= now ? 0 : (failures?.n || 0)) + 1;
    loginFailures.set(key, { n, until: n >= 5 ? now + 15 * 60e3 : now + 60e3 });
    cdb.audit('anonymous', 'login_failed', username);
    cdb.securityEvent('anonymous', 'login_failed', username, clientIp(req), `attempt=${n}`);
    return reply.code(401).send({ ok: false, error: 'invalid_credentials' });
  }
  loginFailures.delete(key);
  if (cdb.getMfa(role, user.id).enabled) {
    const ticket = crypto.randomBytes(24).toString('base64url');
    mfaPending.set(ticket, { userId: user.id, role, withTokens, expires: Date.now() + 5 * 60e3, attempts: 0 });
    cdb.securityEvent(role, 'mfa_challenge', username, clientIp(req));
    return reply.send({ ok: true, mfa_required: true, ticket, note: 'Nhập mã 6 chữ số từ app xác thực.' });
  }
  return finishLogin(req, reply, user, role, withTokens);
}

function finishLogin(req, reply, user, role, withTokens) {
  const oldId = cookieMap(req).tiktunnel_session;
  if (oldId) cdb.deleteSession(oldId);
  const s = cdb.openSession(user.id, role);
  setSessionCookie(reply, s);
  cdb.audit(role, 'login', usernameOf(user));
  cdb.securityEvent(role, 'login', usernameOf(user), clientIp(req));
  const body = { ok: true, role, csrf: s.csrf };
  if (withTokens) {
    const t = cdb.issueApiTokens(user.id, role);
    body.token = t.token;
    body.access_token = t.token;
    body.refresh_token = t.refresh_token;
    body.expires_in = t.expires_in;
    body.user = { username: user.username, display_name: user.display_name || user.username, role };
  }
  return reply.send(body);
}
function usernameOf(u) { return String(u?.username || ''); }

app.post('/api/auth/login', (req, reply) => handleLogin(req, reply, { withTokens: false }));
app.post('/api/tikfl/login', (req, reply) => handleLogin(req, reply, { withTokens: true }));

app.post('/api/auth/mfa', async (req, reply) => {
  if (rateLimited(req, 'mfa_verify', 10, 300000)) return reply.code(429).send({ ok: false, error: 'too_many_attempts' });
  const ticket = String(req.body?.ticket || '');
  const pending = mfaPending.get(ticket);
  if (!pending || pending.expires <= Date.now()) {
    mfaPending.delete(ticket);
    return reply.code(401).send({ ok: false, error: 'invalid_ticket' });
  }
  pending.attempts++;
  if (pending.attempts > 5) {
    mfaPending.delete(ticket);
    return reply.code(429).send({ ok: false, error: 'too_many_attempts' });
  }
  const rec = cdb.getMfa(pending.role, pending.userId);
  if (!rec.secret || !mfa.verify(rec.secret, req.body?.code)) {
    cdb.securityEvent(pending.role, 'mfa_failed', String(pending.userId), clientIp(req), `attempt=${pending.attempts}`);
    return reply.code(401).send({ ok: false, error: 'invalid_code' });
  }
  mfaPending.delete(ticket);
  const user = pending.role === 'admin' ? cdb.getAdmin() : cdb.getUser(pending.userId);
  if (!user) return reply.code(401).send({ ok: false, error: 'account_unavailable' });
  cdb.securityEvent(pending.role, 'mfa_success', String(pending.userId), clientIp(req));
  return finishLogin(req, reply, user, pending.role, pending.withTokens);
});

function mfaContext(req, reply) {
  const s = sessionFor(req);
  if (!s) { reply.code(401).send({ ok: false, error: 'unauthorized' }); return null; }
  const user = s.role === 'admin' ? cdb.getAdmin() : cdb.getUser(s.user_id);
  if (!user) { reply.code(404).send({ ok: false, error: 'not_found' }); return null; }
  return { s, user, role: s.role };
}
async function passwordMatches(user, password) {
  return bcrypt.compare(String(password || ''), user.password_hash || DUMMY_BCRYPT);
}
app.get('/api/mfa/status', async (req, reply) => {
  const ctx = mfaContext(req, reply); if (!ctx) return;
  const rec = cdb.getMfa(ctx.role, ctx.user.id);
  return reply.header('Cache-Control', 'no-store').send({ ok: true, enabled: rec.enabled, role: ctx.role });
});
app.post('/api/mfa/setup', async (req, reply) => {
  const ctx = mfaContext(req, reply); if (!ctx) return;
  if (!csrfOk(req, { session: ctx.s })) return reply.code(401).send({ ok: false, error: 'unauthorized' });
  if (!await passwordMatches(ctx.user, req.body?.password)) return reply.code(401).send({ ok: false, error: 'invalid_password' });
  const secret = mfa.generateSecret();
  cdb.setMfa(ctx.role, ctx.user.id, secret, false);
  cdb.securityEvent(ctx.role, 'mfa_setup', String(ctx.user.id), clientIp(req));
  return reply.header('Cache-Control', 'no-store').send({
    ok: true, enabled: false, secret,
    otpauth: mfa.otpauth(secret, ctx.user.username),
    note: 'Lưu mã QR/secret vào app xác thực, nhập mã 6 chữ số để kích hoạt.'
  });
});
app.post('/api/mfa/enable', async (req, reply) => {
  const ctx = mfaContext(req, reply); if (!ctx) return;
  if (!csrfOk(req, { session: ctx.s })) return reply.code(401).send({ ok: false, error: 'unauthorized' });
  const rec = cdb.getMfa(ctx.role, ctx.user.id);
  if (!rec.secret) return reply.code(409).send({ ok: false, error: 'mfa_not_set_up' });
  if (!mfa.verify(rec.secret, req.body?.code)) return reply.code(401).send({ ok: false, error: 'invalid_code' });
  cdb.setMfa(ctx.role, ctx.user.id, rec.secret, true);
  cdb.securityEvent(ctx.role, 'mfa_enabled', String(ctx.user.id), clientIp(req));
  return reply.send({ ok: true, enabled: true });
});
app.post('/api/mfa/disable', async (req, reply) => {
  const ctx = mfaContext(req, reply); if (!ctx) return;
  if (!csrfOk(req, { session: ctx.s })) return reply.code(401).send({ ok: false, error: 'unauthorized' });
  if (!await passwordMatches(ctx.user, req.body?.password)) return reply.code(401).send({ ok: false, error: 'invalid_password' });
  const rec = cdb.getMfa(ctx.role, ctx.user.id);
  if (rec.enabled && !mfa.verify(rec.secret, req.body?.code)) return reply.code(401).send({ ok: false, error: 'invalid_code' });
  cdb.setMfa(ctx.role, ctx.user.id, null, false);
  cdb.securityEvent(ctx.role, 'mfa_disabled', String(ctx.user.id), clientIp(req));
  return reply.send({ ok: true, enabled: false });
});

app.post('/api/auth/refresh', async (req, reply) => {
  if (rateLimited(req, 'refresh', 60, 60000)) {
    return reply.code(429).send({ ok: false, error: 'too_many_attempts' });
  }
  const refreshToken = req.body?.refresh_token || req.body?.refreshToken;
  const rotated = cdb.rotateApiRefresh(refreshToken);
  if (!rotated) return reply.code(401).send({ ok: false, error: 'invalid_refresh' });
  const u = rotated.role === 'admin' ? cdb.getAdmin() : cdb.getUser(rotated.user_id);
  if (!u || u.revoked_at || (rotated.role === 'friend' && u.enabled !== 1)) {
    cdb.revokeApiTokenById(rotated.token_id);
    return reply.code(401).send({ ok: false, error: 'account_unavailable' });
  }
  return reply.send({
    ok: true,
    role: rotated.role,
    token: rotated.token,
    access_token: rotated.token,
    refresh_token: rotated.refresh_token,
    expires_in: rotated.expires_in,
    user: { username: u.username, display_name: u.display_name || u.username, role: rotated.role }
  });
});

app.post('/api/auth/logout', async (req, reply) => {
  const s = sessionFor(req);
  const auth = { session: s };
  if (!s || !csrfOk(req, auth)) return reply.code(401).send({ ok: false, error: 'unauthorized' });
  if (s.bearer) cdb.revokeApiTokenById(s.token_id);
  else cdb.deleteSession(s.id);
  clearSessionCookie(reply);
  cdb.securityEvent(s.role, 'logout', String(s.user_id), clientIp(req));
  return reply.send({ ok: true });
});

app.get('/api/auth/me', async (req, reply) => {
  const s = sessionFor(req);
  if (!s) return reply.code(401).send({ ok: false, error: 'unauthorized' });
  const u = s.role === 'admin' ? cdb.getAdmin() : cdb.getUser(s.user_id);
  return reply.send({
    ok: true,
    role: s.role,
    csrf: s.csrf,
    username: u?.username,
    display_name: u?.display_name,
    expires_in: s.expires_in,
    user: u ? { username: u.username, display_name: u.display_name || u.username, role: s.role } : null
  });
});

app.get('/api/diagnostics/run', async (req, reply) => {
  const s = sessionFor(req);
  if (!s) return reply.code(401).send({ ok: false, error: 'unauthorized' });
  if (rateLimited(req, 'diagnostics', 6, 60000)) return reply.code(429).send({ ok: false, error: 'rate_limited' });
  const u = s.role === 'admin' ? (cdb.listUsers().find((x) => !x.revoked_at) || null) : cdb.getUser(s.user_id);
  const checks = await runDiagnostics({ control, user: u, cdb,
    internalHealthUrl: `http://127.0.0.1:${control.internalPort}/health` });
  cdb.securityEvent(s.role, 'diagnostics_run', String(s.user_id), clientIp(req));
  return reply.header('Cache-Control', 'no-store').send({ ok: true, checks,
    summary: {
      pass: checks.filter((c) => c.status === 'PASS').length,
      fail: checks.filter((c) => c.status === 'FAIL').length,
      warning: checks.filter((c) => c.status === 'WARNING').length,
      unknown: checks.filter((c) => c.status === 'UNKNOWN').length
    } });
});

app.get('/api/notifications', async (req, reply) => {
  const s = sessionFor(req);
  if (!s) return reply.code(401).send({ ok: false, error: 'unauthorized' });
  const p = page(req.query, 20, 50);
  return reply.send({ ok: true, unread: cdb.unreadCount(s.user_id, s.role),
    items: cdb.notifications(s.user_id, s.role, p.limit, p.offset), ...p });
});
app.post('/api/notifications/read', async (req, reply) => {
  const s = sessionFor(req);
  if (!s || !csrfOk(req, { session: s })) return reply.code(401).send({ ok: false, error: 'unauthorized' });
  cdb.markNotificationsRead(s.user_id, s.role, req.body?.id ?? null);
  return reply.send({ ok: true, unread: cdb.unreadCount(s.user_id, s.role) });
});

app.get('/api/admin/overview', async (req, reply) => {
  if (!guard(req, reply, 'admin')) return;
  const st = systemStats();
  return reply.send({
    ok: true,
    mode: control.publicTransport,
    public_endpoint: publicEndpointString(),
    server: { sing_box: processAlive(readPid('sing-box')), api: processAlive(process.pid), ...st },
    accounts: { friends: cdb.friendCount(), max_friends: envcfg.maxUsers, admin: cdb.adminExists() },
    vpn_users: cdb.activeVpnUsers().length,
    notifications: cdb.db.prepare('SELECT detail FROM audit_logs WHERE action=? ORDER BY id DESC LIMIT 5').all('quota_exhausted').map((x) => x.detail)
  });
});

app.get('/api/admin/users', async (req, reply) => {
  if (!guard(req, reply, 'admin')) return;
  return reply.send({ ok: true, users: cdb.listUsers().map(publicUser) });
});

app.get('/api/admin/users/:id', async (req, reply) => {
  if (!guard(req, reply, 'admin')) return;
  const u = cdb.getUser(Number(req.params.id));
  if (!u) return reply.code(404).send({ ok: false, error: 'not_found' });
  return reply.send({ ok: true, user: publicUser(u), history: cdb.trafficHistory(u.id, 30) });
});
app.get('/api/admin/users/:id/export', async (req, reply) => {
  if (!guard(req, reply, 'admin')) return;
  const u = cdb.getUser(Number(req.params.id));
  if (!u) return reply.code(404).send({ ok: false, error: 'not_found' });
  return sendConfigFile(reply, u);
});

app.post('/api/admin/users', async (req, reply) => {
  const a = guard(req, reply, 'admin'); if (!a || !csrfOk(req, a)) return reply.code(401).send({ ok: false, error: 'unauthorized' });
  if (cdb.friendCount() >= envcfg.maxUsers) return reply.code(409).send({ ok: false, error: 'friend_limit_reached' });
  const b = req.body || {};
  const username = typeof b.username === 'string' ? b.username.trim() : '';
  if (!validUsername(username)) return reply.code(400).send({ ok: false, error: 'invalid_username' });
  if (!validPassword(b.password)) return reply.code(400).send({ ok: false, error: 'invalid_password' });
  const displayName = typeof b.display_name === 'string' && b.display_name.trim()
    ? b.display_name.trim().slice(0, 60) : username;
  const rawQuota = typeof b.quota_gb === 'string' ? b.quota_gb.replace(',', '.').trim() : b.quota_gb;
  const defaultGb = Number(envcfg.control.default_quota_gb || 0);
  const gb = rawQuota === '' || rawQuota === null || rawQuota === undefined ? defaultGb : Number(rawQuota);
  if (!Number.isFinite(gb) || gb < 0 || gb > 10000) return reply.code(400).send({ ok: false, error: 'invalid_quota' });
  let expires = null;
  if (b.expires_at) {
    const t = Date.parse(b.expires_at);
    if (!Number.isFinite(t) || t <= Date.now()) return reply.code(400).send({ ok: false, error: 'invalid_expiry' });
    expires = new Date(t).toISOString();
  }
  let u;
  try {
    u = cdb.createFriend({
      username, displayName,
      passwordHash: bcrypt.hashSync(b.password, 12), quotaBytes: Math.round(gb * 1e9), expiresAt: expires
    });
  } catch (e) {
    if (String(e.message).includes('UNIQUE')) return reply.code(409).send({ ok: false, error: 'username_taken' });
    return reply.code(500).send({ ok: false, error: 'create_failed' });
  }
  await applyConfig().catch(() => {});
  return reply.code(201).send({ ok: true, user: publicUser(u) });
});

app.post('/api/admin/users/quota/unlimited-all', async (req, reply) => {
  const a = guard(req, reply, 'admin'); if (!a || !csrfOk(req, a)) return reply.code(401).send({ ok: false, error: 'unauthorized' });
  if (req.body?.confirm !== true) return reply.code(400).send({ ok: false, error: 'confirmation_required' });
  const affected = cdb.setAllUsersUnlimited('admin');
  await applyConfig().catch(() => {});
  for (const u of cdb.listUsers().filter((x) => !x.revoked_at)) {
    cdb.notify({ userId: u.id, role: 'friend', type: 'quota', title: 'Quota không giới hạn',
      body: 'Hạn mức dữ liệu tài khoản đã được đặt lại thành không giới hạn.' });
  }
  return reply.send({ ok: true, affected, quota_bytes: 0, note: '0 = unlimited' });
});

app.patch('/api/admin/users/:id', async (req, reply) => {
  const a = guard(req, reply, 'admin'); if (!a || !csrfOk(req, a)) return reply.code(401).send({ ok: false, error: 'unauthorized' });
  const id = Number(req.params.id);
  const patch = {};
  const b = req.body || {};
  if (b.display_name !== undefined) patch.display_name = String(b.display_name).slice(0, 60);
  if (b.enabled !== undefined) patch.enabled = b.enabled ? 1 : 0;
  if (b.expires_at !== undefined) {
    if (b.expires_at === null || b.expires_at === '') patch.expires_at = null;
    else {
      const t = Date.parse(b.expires_at);
      if (!Number.isFinite(t)) return reply.code(400).send({ ok: false, error: 'invalid_expiry' });
      patch.expires_at = new Date(t).toISOString();
    }
  }
  if (b.uuid !== undefined) {
    if (!isUuid(b.uuid)) return reply.code(400).send({ ok: false, error: 'invalid_uuid' });
    patch.uuid = b.uuid;
  }
  let u;
  try { u = cdb.setUserState(id, patch, 'admin'); }
  catch (e) {
    if (String(e.message).includes('UNIQUE')) return reply.code(409).send({ ok: false, error: 'uuid_taken' });
    throw e;
  }
  if (!u) return reply.code(404).send({ ok: false, error: 'not_found' });
  if (patch.uuid || patch.enabled !== undefined) await applyConfig().catch(() => {});
  return reply.send({ ok: true, user: publicUser(u) });
});

app.delete('/api/admin/users/:id', async (req, reply) => {
  const a = guard(req, reply, 'admin'); if (!a || !csrfOk(req, a)) return reply.code(401).send({ ok: false, error: 'unauthorized' });
  const u = cdb.revokeFriend(Number(req.params.id), 'admin');
  if (!u) return reply.code(404).send({ ok: false, error: 'not_found' });
  closeUserConnections(u.id);
  await applyConfig().catch(() => {});
  return reply.send({ ok: true });
});

app.delete('/api/admin/users/:id/permanent', async (req, reply) => {
  const a = guard(req, reply, 'admin'); if (!a || !csrfOk(req, a)) return reply.code(401).send({ ok: false, error: 'unauthorized' });
  const id = Number(req.params.id);
  const existing = cdb.getUser(id);
  if (!existing) return reply.code(404).send({ ok: false, error: 'not_found' });
  closeUserConnections(id);
  const removed = cdb.deleteFriend(id, 'admin');
  await applyConfig().catch(() => {});
  cdb.securityEvent('admin', 'permanent_delete', existing.username, clientIp(req), 'account_and_related_data_removed');
  return reply.send({ ok: true, deleted: removed });
});

app.post('/api/admin/users/:id/quota', async (req, reply) => {
  const a = guard(req, reply, 'admin'); if (!a || !csrfOk(req, a)) return reply.code(401).send({ ok: false, error: 'unauthorized' });
  const b = req.body || {};
  const action = b.action;
  if (!['set', 'add', 'reduce', 'reset'].includes(action)) return reply.code(400).send({ ok: false, error: 'invalid_action' });
  const gb = Number(b.gb || 0);
  if (!Number.isFinite(gb) || gb < 0 || gb > 10000) return reply.code(400).send({ ok: false, error: 'invalid_quota' });
  const delta = Math.round(gb * 1e9);
  const u = cdb.changeQuota(Number(req.params.id), action, delta, delta, 'admin');
  if (!u) return reply.code(404).send({ ok: false, error: 'not_found' });
  // Restoring an exhausted account must also restore its UUID in the VPN core.
  await applyConfig().catch(() => {});
  cdb.notify({ userId: u.id, role: 'friend', type: 'quota', title: 'Quota đã được cập nhật',
    body: `Hạn mức mới: ${u.quota_bytes === 0 ? 'không giới hạn' : (u.quota_bytes / 1e9).toFixed(2) + ' GB'}` });
  return reply.send({ ok: true, user: publicUser(u) });
});

app.post('/api/admin/users/:id/disable', async (req, reply) => {
  const a = guard(req, reply, 'admin'); if (!a || !csrfOk(req, a)) return reply.code(401).send({ ok: false, error: 'unauthorized' });
  const u = cdb.setUserState(Number(req.params.id), { enabled: 0 }, 'admin');
  if (!u) return reply.code(404).send({ ok: false, error: 'not_found' });
  closeUserConnections(u.id);
  await applyConfig().catch(() => {});
  return reply.send({ ok: true, user: publicUser(u) });
});

app.post('/api/admin/users/:id/enable', async (req, reply) => {
  const a = guard(req, reply, 'admin'); if (!a || !csrfOk(req, a)) return reply.code(401).send({ ok: false, error: 'unauthorized' });
  const u = cdb.setUserState(Number(req.params.id), { enabled: 1, exhausted: 0 }, 'admin');
  if (!u) return reply.code(404).send({ ok: false, error: 'not_found' });
  await applyConfig().catch(() => {});
  return reply.send({ ok: true, user: publicUser(u) });
});

app.post('/api/admin/users/:id/password', async (req, reply) => {
  const a = guard(req, reply, 'admin'); if (!a || !csrfOk(req, a)) return reply.code(401).send({ ok: false, error: 'unauthorized' });
  if (!validPassword(req.body?.password)) return reply.code(400).send({ ok: false, error: 'invalid_password' });
  cdb.setFriendPassword(Number(req.params.id), bcrypt.hashSync(req.body.password, 12));
  cdb.notify({ userId: Number(req.params.id), role: 'friend', type: 'security',
    title: 'Mật khẩu đã được admin đặt lại', body: 'Liên hệ admin nếu bạn không thực hiện thao tác này.' });
  return reply.send({ ok: true });
});

app.post('/api/admin/password', async (req, reply) => {
  const a = guard(req, reply, 'admin'); if (!a || !csrfOk(req, a)) return reply.code(401).send({ ok: false, error: 'unauthorized' });
  if (!validPassword(req.body?.password)) return reply.code(400).send({ ok: false, error: 'invalid_password' });
  cdb.updateAdminHash(bcrypt.hashSync(req.body.password, 12));
  return reply.send({ ok: true });
});

app.get('/api/admin/audit', async (req, reply) => {
  if (!guard(req, reply, 'admin')) return;
  return reply.send({ ok: true, events: cdb.auditLogs(100) });
});
app.get('/api/admin/destination-log', async (req, reply) => {
  if (!guard(req, reply, 'admin')) return;
  const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 50));
  let lines = [];
  try {
    const file = path.join(ROOT, 'logs', 'destination.log');
    lines = fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).slice(-limit);
  } catch {}
  return reply.header('Cache-Control', 'no-store').send({
    ok: true, lines, enabled: envcfg.control.destination_log_enabled !== false,
    note: 'Chỉ ghi user, IP/host đích, cổng, thời gian và transport. Không ghi URL, nội dung, SNI hay lịch sử web chi tiết.'
  });
});

app.get('/api/admin/security', async (req, reply) => {
  if (!guard(req, reply, 'admin')) return;
  return reply.send({ ok: true, events: cdb.securityEvents(100),
    policy: { password: 'bcrypt cost 12', session: 'HttpOnly/SameSite=Strict', csrf: true,
      login_lockout: '5 failures / 15 min', rate_limit: '180 req/min/api',
      mfa: 'TOTP/SHA1, optional per account', trust_client_ip_header: envcfg.control.trust_client_ip_header === true,
      headers: 'CSP, nosniff, DENY framing, referrer/permissions policy' } });
});

// ---- Research Lab (real measurements only) ----
app.get('/api/admin/research/hypotheses', async (req, reply) => {
  if (!guard(req, reply, 'admin')) return;
  return reply.send({ ok: true, hypotheses: research.listHypotheses(),
    targets: RESEARCH_TARGETS,
    policy: 'Server-observed probes only. No application-identity spoofing, traffic faking or carrier billing evasion.' });
});
app.post('/api/admin/research/run', async (req, reply) => {
  const a = guard(req, reply, 'admin'); if (!a || !csrfOk(req, a)) return reply.code(401).send({ ok: false, error: 'unauthorized' });
  if (rateLimited(req, 'research_run', 5, 60000)) return reply.code(429).send({ ok: false, error: 'rate_limited' });
  const requested = Array.isArray(req.body?.targets) ? req.body.targets : RESEARCH_TARGETS.map((t) => t.id);
  const picked = RESEARCH_TARGETS.filter((t) => requested.includes(t.id));
  if (!picked.length) return reply.code(400).send({ ok: false, error: 'no_valid_targets' });
  const samples = Math.min(8, Math.max(3, Number.parseInt(req.body?.samples, 10) || 4));
  const results = [];
  for (const t of picked) {
    const r = await research.probeTarget(t.host, 443, { samples, tlsCheck: true, path: '/' });
    const id = cdb.addResearchRun({
      branch: 't15kn', target: t.host, kind: 'reachability', status: r.verdict,
      hypothesis: '', verdict: 'observed',
      detail: JSON.stringify({ tcp: r.tcp, tls: r.tls, http: r.http, dns: r.dns }),
      actor: 'admin'
    });
    results.push({ id, label: t.label, ...r });
  }
  cdb.securityEvent('admin', 'research_run', picked.map((t) => t.id).join(','), clientIp(req), `targets=${picked.length}`);
  return reply.header('Cache-Control', 'no-store').send({
    ok: true, branch: 't15kn', samples,
    results,
    note: 'Reachability is measured from the server. It does not prove how Viettel classifies or bills T15KN traffic.'
  });
});
app.get('/api/admin/research/runs', async (req, reply) => {
  if (!guard(req, reply, 'admin')) return;
  const limit = Math.min(200, Math.max(1, Number.parseInt(req.query.limit, 10) || 50));
  return reply.send({ ok: true, runs: cdb.listResearchRuns(limit), hypotheses: research.listHypotheses() });
});
app.post('/api/admin/research/carrier', async (req, reply) => {
  const a = guard(req, reply, 'admin'); if (!a || !csrfOk(req, a)) return reply.code(401).send({ ok: false, error: 'unauthorized' });
  const b = req.body || {};
  const u = cdb.getUser(Number(b.user_id));
  if (!u) return reply.code(404).send({ ok: false, error: 'not_found' });
  const start = Date.parse(b.period_start);
  const end = Date.parse(b.period_end);
  const carrier = Number(b.carrier_used_bytes);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return reply.code(400).send({ ok: false, error: 'invalid_period' });
  if (!Number.isFinite(carrier) || carrier < 0) return reply.code(400).send({ ok: false, error: 'invalid_carrier_bytes' });
  const startIso = new Date(start).toISOString();
  const endIso = new Date(end).toISOString();
  const row = cdb.db.prepare('SELECT COALESCE(SUM(upload_bytes),0) AS up, COALESCE(SUM(download_bytes),0) AS down FROM traffic_usage WHERE user_id=? AND ts>=? AND ts<=?')
    .get(u.id, startIso, endIso);
  const serverUsed = Number(row.up) + Number(row.down);
  const delta = carrier - serverUsed;
  const denominator = Math.max(carrier, serverUsed, 1);
  const mismatchPct = +((Math.abs(delta) / denominator) * 100).toFixed(2);
  const id = cdb.addCarrierReport({
    user_id: u.id, period_start: startIso, period_end: endIso,
    carrier_used_bytes: Math.round(carrier), server_used_bytes: serverUsed,
    delta_bytes: Math.round(delta), note: String(b.note || '').slice(0, 300), actor: 'admin'
  });
  cdb.addResearchRun({
    branch: 't15kn', target: u.username, kind: 'carrier_reconciliation', status: mismatchPct > 10 ? 'MISMATCH' : 'CONSISTENT',
    hypothesis: 't15kn_non_tiktok_billed', verdict: mismatchPct > 10 ? 'testing' : 'unverified',
    detail: JSON.stringify({ carrier_used_bytes: Math.round(carrier), server_used_bytes: serverUsed, delta: Math.round(delta), mismatch_pct: mismatchPct }),
    actor: 'admin'
  });
  cdb.securityEvent('admin', 'carrier_report_added', String(u.id), clientIp(req), `delta=${Math.round(delta)}`);
  return reply.code(201).send({
    ok: true,
    id,
    user_id: u.id,
    carrier_used_bytes: Math.round(carrier),
    server_used_bytes: serverUsed,
    delta_bytes: Math.round(delta),
    mismatch_pct: mismatchPct,
    mismatch: mismatchPct > 10,
    note: 'The carrier figure is authoritative. Differences can come from free-rated traffic, tunnel overhead, clock skew or different billing windows.'
  });
});
app.get('/api/admin/research/carrier', async (req, reply) => {
  if (!guard(req, reply, 'admin')) return;
  return reply.send({ ok: true, reports: cdb.listCarrierReports(null, 100),
    note: 'Carrier figures are manually entered from Viettel usage screens; they are not fetched from Viettel APIs.' });
});
app.get('/api/friend/research', async (req, reply) => {
  const a = guard(req, reply, 'friend'); if (!a) return;
  return reply.send({
    ok: true,
    branch: 't15kn',
    hypotheses: research.listHypotheses(),
    recent_runs: cdb.listResearchRuns(20).map((r) => ({ ts: r.ts, branch: r.branch, target: r.target, kind: r.kind, status: r.status, verdict: r.verdict })),
    carrier_reports: cdb.listCarrierReports(a.user.id, 20),
    note: 'Read-only research view. Run probes from the admin Research Lab.'
  });
});

// ---- API24 Research Profile (off by default, never a VPN outbound) ----
app.get('/api/admin/api24', async (req, reply) => {
  if (!guard(req, reply, 'admin')) return;
  const cfg = api24.getConfig();
  return reply.header('Cache-Control', 'no-store').send({
    ok: true,
    branch: api24.BRANCH,
    config: cfg,
    tcp_fast_open: tfo.status(control.tfo_mode),
    latest: api24.publicSummary(api24.latestRun()),
    bench: api24.publicSummary(api24.latestBench()),
    policy: 'Research only. The profile probes DNS/TCP/TLS/HTTP/WebSocket. It is never used as the VPN outbound and no user traffic is forwarded to it.'
  });
});
app.post('/api/admin/api24', async (req, reply) => {
  const a = guard(req, reply, 'admin'); if (!a || !csrfOk(req, a)) return reply.code(401).send({ ok: false, error: 'unauthorized' });
  const b = req.body || {};
  if (b.host !== undefined && !api24.validHost(b.host)) return reply.code(400).send({ ok: false, error: 'invalid_host' });
  if (b.port !== undefined) {
    const p = Number(b.port);
    if (!Number.isFinite(p) || p <= 0 || p >= 65536) return reply.code(400).send({ ok: false, error: 'invalid_port' });
  }
  if (b.timeout_ms !== undefined) {
    const t = Number(b.timeout_ms);
    if (!Number.isFinite(t) || t < 1000 || t > 30000) return reply.code(400).send({ ok: false, error: 'invalid_timeout' });
  }
  try {
    fs.mkdirSync(path.join(ROOT, 'backups'), { recursive: true });
    fs.writeFileSync(path.join(ROOT, 'backups', 'api24-config.last.json'), JSON.stringify(api24.getConfig(), null, 2) + '\n', { mode: 0o600 });
  } catch {}
  const next = api24.setConfig({
    enabled: b.enabled === undefined ? undefined : b.enabled === true,
    host: b.host,
    port: b.port,
    timeout_ms: b.timeout_ms
  });
  cdb.securityEvent('admin', 'api24_config_updated', next.host, clientIp(req), `enabled=${next.enabled}`);
  return reply.send({ ok: true, branch: api24.BRANCH, config: next });
});

// ---- Global WebSocket Wrapping: applies to every virtual server node ----
app.get('/api/admin/wrapper', async (req, reply) => {
  if (!guard(req, reply, 'admin')) return;
  const ep = publicEndpoint();
  const active = wrapperActive();
  return reply.header('Cache-Control', 'no-store').send({
    ok: true,
    ...globalWrapper.snapshot(),
    effective: {
      active,
      reason: active ? 'applied' : (!globalWrapper.isEnabled() ? 'disabled'
        : (ep.transport !== 'ws' ? 'public_transport_not_ws' : 'public_tls_disabled'))
    }
  });
});
app.post('/api/admin/wrapper', async (req, reply) => {
  const a = guard(req, reply, 'admin'); if (!a || !csrfOk(req, a)) return reply.code(401).send({ ok: false, error: 'unauthorized' });
  if (rateLimited(req, 'wrapper_update', 12, 60000)) return reply.code(429).send({ ok: false, error: 'rate_limited' });
  const b = req.body || {};
  const candidate = { ...globalWrapper.getConfig() };
  const keys = ['enabled', 'type', 'path', 'host', 'tls_enabled', 'connect_timeout', 'keepalive_interval',
    'binary_mode', 'max_frame_size', 'scope', 'gaming_enabled', 'personal_enabled'];
  for (const key of keys) if (b[key] !== undefined) candidate[key] = b[key];
  const validation = globalWrapper.validate(candidate);
  if (!validation.ok) return reply.code(400).send({ ok: false, error: validation.errors[0].code, validation });
  try {
    fs.mkdirSync(path.join(ROOT, 'backups'), { recursive: true });
    fs.writeFileSync(path.join(ROOT, 'backups', 'wrapper-config.last.json'), JSON.stringify(globalWrapper.getConfig(), null, 2) + '\n', { mode: 0o600 });
  } catch {}
  const next = globalWrapper.setConfig(candidate);
  cdb.securityEvent('admin', 'wrapper_config_updated', clientIp(req), `enabled=${next.enabled} type=${next.type} scope=${next.scope}`);
  return reply.send({ ok: true, config: next, note: 'Env defaults are read at startup; this override takes effect immediately for generated client configs.' });
});
app.post('/api/admin/wrapper/reset', async (req, reply) => {
  const a = guard(req, reply, 'admin'); if (!a || !csrfOk(req, a)) return reply.code(401).send({ ok: false, error: 'unauthorized' });
  const next = globalWrapper.resetConfig();
  cdb.securityEvent('admin', 'wrapper_config_reset', clientIp(req), `enabled=${next.enabled}`);
  return reply.send({ ok: true, config: next });
});
app.post('/api/admin/api24/run', async (req, reply) => {
  const a = guard(req, reply, 'admin'); if (!a || !csrfOk(req, a)) return reply.code(401).send({ ok: false, error: 'unauthorized' });
  if (rateLimited(req, 'api24_run', 5, 60000)) return reply.code(429).send({ ok: false, error: 'rate_limited' });
  const cfg = api24.getConfig();
  if (!cfg.enabled) return reply.code(409).send({ ok: false, error: 'api24_disabled', note: 'Enable the API24 Research Profile before running probes.' });
  const result = await api24.research(cfg);
  const id = cdb.addResearchRun({
    branch: api24.BRANCH,
    target: cfg.host,
    kind: 'api24_probe',
    status: result.classification.verdict,
    hypothesis: 'api24_is_tiktok_cdn_not_vpn_relay',
    verdict: result.classification.ws_accepted ? 'testing' : 'evidence',
    detail: JSON.stringify(result),
    actor: 'admin'
  });
  cdb.securityEvent('admin', 'api24_research_run', cfg.host, clientIp(req), `verdict=${result.classification.verdict}`);
  return reply.header('Cache-Control', 'no-store').send({
    ok: true,
    id,
    branch: api24.BRANCH,
    result,
    note: 'Measured from this server only. It does not prove carrier classification or billing behaviour.'
  });
});
app.post('/api/admin/api24/bench', async (req, reply) => {
  const a = guard(req, reply, 'admin'); if (!a || !csrfOk(req, a)) return reply.code(401).send({ ok: false, error: 'unauthorized' });
  if (rateLimited(req, 'api24_bench', 5, 60000)) return reply.code(429).send({ ok: false, error: 'rate_limited' });
  const cfg = api24.getConfig();
  if (!cfg.enabled) return reply.code(409).send({ ok: false, error: 'api24_disabled',
    note: 'Enable the API24 Research Profile before running benchmark probes.' });
  const trials = Math.max(1, Math.min(10, Math.floor(Number(req.body?.trials) || 5)));
  const result = await api24.benchTarget(cfg, { trials });
  const id = cdb.addResearchRun({
    branch: api24.BRANCH,
    target: cfg.host,
    kind: 'api24_bench',
    status: 'MEASURED',
    hypothesis: 'api24_performance_repeated_trials',
    verdict: 'evidence',
    detail: JSON.stringify(result),
    actor: 'admin'
  });
  cdb.securityEvent('admin', 'api24_benchmark_run', cfg.host, clientIp(req), `trials=${trials}`);
  return reply.header('Cache-Control', 'no-store').send({ ok: true, id, branch: api24.BRANCH, result,
    note: 'Repeated server-side measurements of a permitted hostname. No traffic is forwarded and no application identity is spoofed.' });
});
app.get('/api/friend/api24', async (req, reply) => {
  const a = guard(req, reply, 'friend'); if (!a) return;
  const cfg = api24.getConfig();
  return reply.header('Cache-Control', 'no-store').send({
    ok: true,
    branch: api24.BRANCH,
    enabled: cfg.enabled,
    host: cfg.host,
    latest: api24.publicSummary(api24.latestRun()),
    bench: api24.publicSummary(api24.latestBench()),
    note: 'Read-only. This profile is research-only and is never selected automatically for VPN traffic.'
  });
});

app.get('/api/friend/me', async (req, reply) => {
  const a = guard(req, reply, 'friend'); if (!a) return;
  return reply.send({ ok: true, user: publicSelf(cdb.getUser(a.user.id) || a.user) });
});
app.get('/api/friend/usage', async (req, reply) => {
  const a = guard(req, reply, 'friend'); if (!a) return;
  return reply.send({ ok: true, usage: publicSelf(cdb.getUser(a.user.id) || a.user), history: cdb.trafficHistory(a.user.id, 100) });
});
app.get('/api/friend/usage/summary', async (req, reply) => {
  const a = guard(req, reply, 'friend'); if (!a) return;
  const days = Math.min(365, Math.max(1, Number.parseInt(req.query.days, 10) || 30));
  const since = new Date(Date.now() - days * 86400e3).toISOString();
  const u = cdb.getUser(a.user.id) || a.user;
  return reply.header('Cache-Control', 'no-store').send({
    ok: true,
    sampled_at: new Date().toISOString(),
    scope: 'server-observed VPN interface bytes; not a carrier bill',
    quota_bytes: u.quota_bytes,
    used_upload: u.used_upload,
    used_download: u.used_download,
    ledger: { measured_all_time: cdb.trafficTotals(u.id),
      account_total: Number(u.used_upload || 0) + Number(u.used_download || 0),
      note: 'account_total is the quota counter; measured_all_time sums traffic_usage rows. A non-zero drift means history rows were removed or an old writer bypassed recordTraffic.' },
    ...cdb.trafficSummary(u.id, { buckets: days, sinceIso: since }),
    sessions: cdb.sessionHistory(u.id, 20)
  });
});
app.get('/api/friend/sessions', async (req, reply) => {
  const a = guard(req, reply, 'friend'); if (!a) return;
  return reply.send({ ok: true, sessions: cdb.sessionHistory(a.user.id, 50) });
});
app.get('/api/admin/users/:id/usage/summary', async (req, reply) => {
  if (!guard(req, reply, 'admin')) return;
  const u = cdb.getUser(Number(req.params.id));
  if (!u) return reply.code(404).send({ ok: false, error: 'not_found' });
  const days = Math.min(365, Math.max(1, Number.parseInt(req.query.days, 10) || 30));
  const since = new Date(Date.now() - days * 86400e3).toISOString();
  return reply.header('Cache-Control', 'no-store').send({
    ok: true,
    scope: 'server-observed VPN interface bytes; not a carrier bill',
    user: publicUser(u),
    ledger: { measured_all_time: cdb.trafficTotals(u.id),
      account_total: Number(u.used_upload || 0) + Number(u.used_download || 0),
      note: 'account_total is the quota counter; measured_all_time sums traffic_usage rows.' },
    ...cdb.trafficSummary(u.id, { buckets: days, sinceIso: since }),
    sessions: cdb.sessionHistory(u.id, 50)
  });
});
app.get('/api/friend/profile', async (req, reply) => {
  const a = guard(req, reply, 'friend'); if (!a) return;
  const u = cdb.getUser(a.user.id) || a.user;
  if (!accountReady(u)) return reply.code(403).send({ ok: false, error: 'account_not_ready' });
  const profile = buildFullTunnelProfile(u, req.query.device, { tfo: req.query.tfo === '1', serverType: 'main' });
  if (!profile) return reply.code(409).send({ ok: false, error: 'config_not_ready' });
  return reply.header('Cache-Control', 'no-store').send({ ok: true, ...profile });
});
app.get('/api/friend/gaming/profile', async (req, reply) => {
  const a = guard(req, reply, 'friend'); if (!a) return;
  const u = cdb.getUser(a.user.id) || a.user;
  if (!accountReady(u)) return reply.code(403).send({ ok: false, error: 'account_not_ready' });
  const profile = buildGamingProfile(u, req.query.device, { tfo: req.query.tfo === '1', serverType: 'gaming' });
  if (!profile) return reply.code(409).send({ ok: false, error: 'config_not_ready' });
  return reply.header('Cache-Control', 'no-store').send({ ok: true, ...profile });
});

app.get('/api/friend/smart/profile', async (req, reply) => {
  const a = guard(req, reply, 'friend'); if (!a) return;
  const u = cdb.getUser(a.user.id) || a.user;
  if (!accountReady(u)) return reply.code(403).send({ ok: false, error: 'account_not_ready' });
  const profile = buildSmartProfile(u, req.query.device, { tfo: req.query.tfo === '1' });
  if (!profile) return reply.code(409).send({ ok: false, error: 'config_not_ready' });
  return reply.header('Cache-Control', 'no-store').send({ ok: true, ...profile });
});

app.get('/api/friend/servers', async (req, reply) => {
  const a = guard(req, reply, 'friend'); if (!a) return;
  const u = cdb.getUser(a.user.id) || a.user;
  if (!accountReady(u)) return reply.code(403).send({ ok: false, error: 'account_not_ready' });
  const s = cdb.getSubscription(u.id);
  const uri = vmessUri(u, req.query.device);
  const ipv4 = await publicIPv4ForEndpoint();
  const uriIp = ipv4 ? vmessUri(u, req.query.device, { server: ipv4, label: `${SERVER_META.uset.server_name} (IP)` }) : null;
  // Each node owns its client-visible label. Without an explicit label the
  // VMess display name falls back to the account name, which is why the
  // Gaming node was imported as the user's username.
  const gamingUri = vmessUri(u, req.query.device, { label: SERVER_META.gaming.server_name, serverType: 'gaming' });
  const gamingUriIp = ipv4 ? vmessUri(u, req.query.device, { server: ipv4, label: `${SERVER_META.gaming.server_name} (IP)`, serverType: 'gaming' }) : null;
  const endpointCheck = s ? await checkPublicEndpoint(s.token, cdb.getVpnClient(u.id)?.uuid) : null;
  const full = buildFullTunnelProfile(u, req.query.device, { tfo: req.query.tfo === '1' });
  const gaming = buildGamingProfile(u, req.query.device, { tfo: req.query.tfo === '1', serverType: 'gaming' });
  const smart = buildSmartProfile(u, req.query.device, { tfo: req.query.tfo === '1' });
  const ep = publicEndpoint();
  return reply.header('Cache-Control', 'no-store').send({
    ok: true,
    // Source of truth for "Khớp cài đặt": metadata of THIS VPN server (the
    // instance that owns the account and the sing-box inbound), not a value
    // typed into the browser.
    vpn_server: { ...ep, protocol: 'vmess', string: publicEndpointString(),
      client: clientEndpoint(),
      ws_upgrade: { ok: wsCapability.ok === true,
    state: wsCapability.ok === true ? 'ok' : wsCapability.ok === false ? 'unavailable' : 'unknown',
    reason: wsCapability.reason },
      private_host: isPrivateOrLocalHost(ep.host),
      strict_public: control.require_public_endpoint === true,
      source: 'vpn-core' },
    endpoint_check: endpointCheck,
    smart: smart ? { ready: true, profile: smart.config, meta: smart.meta } : { ready: false },
    smart_profile_url: `/api/friend/smart/profile${req.query.tfo === '1' ? '?tfo=1' : ''}`,
    servers: [
      { id: 'uset', name: 'uset', server_name: SERVER_META.uset.server_name,
        server_type: SERVER_META.uset.server_type, owner_id: u.id,
        label: SERVER_META.uset.server_name, protocol: 'vmess', kind: 'main',
        server_role: SERVER_META.uset.server_role, ready: !!uri && !!full,
        uri, uri_ip: uriIp, profile: full?.config || null, meta: full?.meta || null,
        link: uri ? `shadowrocket://add/${uri}` : null,
        link_ip: uriIp ? `shadowrocket://add/${uriIp}` : null },
      { id: 'gaming', name: 'gaming', server_name: SERVER_META.gaming.server_name,
        server_type: SERVER_META.gaming.server_type, owner_id: u.id,
        label: 'Gaming · UDP-first', protocol: 'vmess', kind: 'gaming',
        server_role: 'gaming', ready: !!gamingUri && !!gaming,
        uri: gamingUri, uri_ip: gamingUriIp, profile: gaming?.config || null, meta: gaming?.meta || null,
        link: gamingUri ? `shadowrocket://add/${gamingUri}` : null,
        link_ip: gamingUriIp ? `shadowrocket://add/${gamingUriIp}` : null }
    ],
    note: 'Hai node dùng chung UUID/endpoint; gaming chỉ đổi cấu hình client (xudp, IPv4, MTU, LAN direct). Không tạo server vật lý mới và không hứa tốc độ cố định.'
  });
});

async function publicIPv4ForEndpoint() {
  const ep = publicEndpoint();
  if (net.isIP(ep.host) === 4) return ep.host;
  try {
    const ips = await dns.promises.resolve4(ep.host);
    return ips.find((ip) => !isPrivateIPv4(ip)) || null;
  } catch { return null; }
}
function isPrivateIPv4(ip) {
  return /^127\./.test(ip) || /^10\./.test(ip) || /^192\.168\./.test(ip)
    || /^169\.254\./.test(ip) || /^0\./.test(ip)
    || (() => { const m = ip.match(/^172\.(\d+)\./); return !!m && Number(m[1]) >= 16 && Number(m[1]) <= 31; })();
}
async function resolvePublicIPv4(host) {
  if (!/^[A-Za-z0-9.-]{1,253}$/.test(host) || host.includes('..')) return null;
  if (net.isIP(host) === 4) return isPrivateIPv4(host) ? null : host;
  const ips = await dns.promises.resolve4(host);
  const safe = ips.filter((ip) => !isPrivateIPv4(ip));
  return safe.length ? safe[0] : null;
}
function tcpProbeIp(ip, port, timeout = 2000) {
  return new Promise((resolve) => {
    const t = process.hrtime.bigint();
    const s = net.connect(port, ip);
    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      try { s.destroy(); } catch {}
      resolve(ok ? +(Number(process.hrtime.bigint() - t) / 1e6).toFixed(2) : null);
    };
    s.setTimeout(timeout);
    s.once('connect', () => finish(true));
    s.once('timeout', () => finish(false));
    s.once('error', () => finish(false));
  });
}
app.get('/api/friend/game/ping', async (req, reply) => {
  const a = guard(req, reply, 'friend'); if (!a) return;
  if (rateLimited(req, 'game_ping', 20, 60000)) return reply.code(429).send({ ok: false, error: 'rate_limited' });
  const host = String(req.query.host || '').trim().toLowerCase();
  const port = Number(req.query.port);
  const samples = Math.min(8, Math.max(3, Number(req.query.samples) || 5));
  if (!host || !/^[A-Za-z0-9.-]{1,253}$/.test(host)) return reply.code(400).send({ ok: false, error: 'invalid_host' });
  if (!Number.isFinite(port) || port <= 0 || port >= 65536) return reply.code(400).send({ ok: false, error: 'invalid_port' });
  let ip;
  try { ip = await resolvePublicIPv4(host); } catch { ip = null; }
  if (!ip) return reply.code(400).send({ ok: false, error: 'host_not_public', note: 'Chỉ cho phép host công khai; localhost/private IP bị từ chối.' });
  const results = [];
  for (let i = 0; i < samples; i++) results.push(await tcpProbeIp(ip, port));
  const ok = results.filter((x) => x !== null);
  const sorted = [...ok].sort((x, y) => x - y);
  const avg = ok.length ? ok.reduce((a, b) => a + b, 0) / ok.length : null;
  const jitter = ok.length > 1 ? ok.slice(1).reduce((sum, x, i) => sum + Math.abs(x - ok[i]), 0) / (ok.length - 1) : 0;
  return reply.header('Cache-Control', 'no-store').send({
    ok: true, host, resolved_ip: ip, port, samples: results,
    min_ms: sorted[0] ?? null, max_ms: sorted.at(-1) ?? null,
    avg_ms: avg === null ? null : +avg.toFixed(2), jitter_ms: +jitter.toFixed(2),
    packet_loss_pct: +((results.length - ok.length) / results.length * 100).toFixed(1),
    note: 'TCP connect từ máy chủ tới host:port công khai. Không phải ping ICMP từ thiết bị và không đại diện cho đường client → VPN → game.'
  });
});
app.get('/api/sub/:token/profile', async (req, reply) => {
  if (!/^[A-Za-z0-9_-]{8,128}$/.test(req.params.token)) return reply.code(400).send({ ok: false, error: 'invalid_token' });
  const u = cdb.getUserByToken(req.params.token);
  if (!u || !accountReady(u)) return reply.code(404).send({ ok: false, error: 'not_found' });
  const profile = buildFullTunnelProfile(u, req.query.device, { tfo: req.query.tfo === '1' });
  if (!profile) return reply.code(404).send({ ok: false, error: 'not_found' });
  reply.header('Cache-Control', 'no-store');
  reply.header('Content-Disposition', `attachment; filename="tiktunnel-fulltunnel-${String(u.username).replace(/[^A-Za-z0-9_.-]/g, '_')}.json"`);
  return reply.send(profile.config);
});
app.get('/api/friend/vpn', async (req, reply) => {
  const a = guard(req, reply, 'friend'); if (!a) return;
  return reply.send({     ok: true, uri: vmessUri(a.user, req.query.device), experimental_uri: experimentalUri(a.user, req.query.device), experimental_enabled: experimentalEnabled(), mode: control.publicTransport, active: cdb.activeVpnUsers().some((u) => u.id === a.user.id) });
});

function parseVmessConfig(uri) {
  if (!uri || typeof uri !== 'string' || !uri.startsWith('vmess://')) return null;
  let parsed;
  try { parsed = JSON.parse(Buffer.from(uri.slice('vmess://'.length), 'base64').toString('utf8')); }
  catch { return null; }
  if (!parsed || typeof parsed !== 'object') return null;
  return {
    uuid: String(parsed.id || ''),
    address: String(parsed.add || ''),
    port: Number(parsed.port) || 443,
    network: String(parsed.net || 'tcp'),
    security: parsed.tls === 'tls' ? 'tls' : 'none',
    tls: parsed.tls === 'tls',
    sni: String(parsed.sni || ''),
    host: String(parsed.host || ''),
    alpn: String(parsed.alpn || ''),
    path: String(parsed.path || ''),
    alter_id: String(parsed.aid || '0'),
    cipher: String(parsed.scy || 'auto'),
    name: String(parsed.ps || ''),
    mtu: TUN_MTU
  };
}

app.get('/api/vpn/config', async (req, reply) => {
  const a = guard(req, reply, 'friend'); if (!a) return;
  const u = cdb.getUser(a.user.id) || a.user;
  const deviceId = cdb.validDeviceId(req.query.device) ? req.query.device : null;
  const requestedType = String(req.query.server_type || req.query.label || '').toLowerCase();
  const serverType = requestedType === 'gaming' ? 'gaming' : 'main';
  const serverLabel = serverType === 'gaming' ? SERVER_META.gaming.server_name : null;
  const ready = accountReady(u);
  const rawUri = vmessUri(u, deviceId, serverLabel ? { label: serverLabel } : {});
  const usable = ready && !!rawUri;
  const uri = usable ? rawUri : null;
  const sub = usable ? cdb.getSubscription(u.id) : null;
  const profile = usable ? buildFullTunnelProfile(u, deviceId, { tfo: req.query.tfo === '1' }) : null;
  reply.header('Cache-Control', 'no-store');
  return reply.send({
    ok: true,
    ready: usable,
    server_ready: processAlive(readPid('sing-box')),
    account_ready: ready,
    config_ready: !!rawUri,
    uri,
    subscription_url: sub ? `/api/sub/${sub.token}` : null,
    experimental_uri: usable ? experimentalUri(u, deviceId) : null,
    config: uri ? parseVmessConfig(uri) : null,
    server_name: serverLabel || SERVER_META.uset.server_name,
    server_type: serverType,
    protocol: 'vmess',
    full_tunnel: profile ? profile.config : null,
    profile_meta: profile ? profile.meta : null,
    connection_config: connectionConfigResponse(u.id, publicEndpoint(), {
      wsPath: sub?.path || publicEndpoint().path
    }),
    endpoint_check: sub ? await checkPublicEndpoint(sub.token, cdb.getVpnClient(u.id)?.uuid) : null,
    mode: control.publicTransport
  });
});

app.get('/api/vpn/status', async (req, reply) => {
  const s = sessionFor(req);
  if (!s) return reply.code(401).send({ ok: false, error: 'unauthorized' });
  if (s.role !== 'friend') return reply.code(403).send({ ok: false, error: 'forbidden' });
  const u = cdb.getUser(s.user_id);
  if (!u) return reply.code(404).send({ ok: false, error: 'not_found' });
  const stats = liveStats(u);
  const sub = cdb.getSubscription(u.id);
  const health = verifiedConnectionState(u);
  return reply.send({
    ok: true,
    server_ready: processAlive(readPid('sing-box')),
    account_ready: accountReady(u),
    config_ready: !!(vmessUri(u) && sub),
    tunnel_active: stats.active,
    connection_state: health,
    connection_health: health,
    dns_reachable: internetState.dns_ok,
    health_checked_at: internetState.checked_at,
    last_traffic_at: stats.last_traffic_at,
    transport_observed: stats.transport_observed,
    used_bytes: stats.used_bytes,
    remaining_bytes: stats.remaining_bytes,
    internet_reachable: internetState.ok,
    mode: control.publicTransport,
    public_endpoint: publicEndpointString(),
    server_time: new Date().toISOString()
  });
});

app.get('/api/vpn/metrics', async (req, reply) => {
  const a = guard(req, reply, 'friend'); if (!a) return;
  const u = cdb.getUser(a.user.id) || a.user;
  const stats = liveStats(u);
  const totals = cdb.trafficTotals(u.id);
  const rates = cdb.trafficRates(u.id, 6000);
  const usedUpload = Number(u.used_upload || 0);
  const usedDownload = Number(u.used_download || 0);
  const usedTotal = usedUpload + usedDownload;
  const sessions = cdb.sessionHistory(u.id, 10).map((r) => ({
    id: r.id,
    started_at: r.ts_start,
    ended_at: r.ts_end,
    upload_bytes: r.upload_bytes,
    download_bytes: r.download_bytes,
    status: r.status,
    device_id: r.device_id,
    last_traffic_at: r.last_traffic_at
  }));
  reply.header('Cache-Control', 'no-store');
  return reply.send({
    ok: true,
    generated_at: new Date().toISOString(),
    scope: 'server_observed',
    active: stats.active,
    tunnel_open: stats.tunnel_open,
    connection_state: verifiedConnectionState(u),
    connection_health: verifiedConnectionState(u),
    internet_reachable: internetState.ok,
    last_traffic_at: stats.last_traffic_at,
    used_upload: usedUpload,
    used_download: usedDownload,
    used_bytes: usedTotal,
    overhead_bytes: totals.overhead,
    quota_bytes: u.quota_bytes || 0,
    remaining_bytes: Math.max(0, (u.quota_bytes || 0) - usedTotal),
    up_bps: rates.up_bps,
    down_bps: rates.down_bps,
    up_bytes_per_sec: rates.up_bytes_per_sec,
    down_bytes_per_sec: rates.down_bytes_per_sec,
    total_bps: rates.up_bps + rates.down_bps,
    rate_window_ms: rates.window_ms,
    rate_source: 'traffic_usage',
    live_up_bps: stats.live_up_bps,
    live_down_bps: stats.live_down_bps,
    sessions,
    speedtests: cdb.speedTests(u.id, 5),
    server: {
      api_latency_ms: apiTimes.length ? +(apiTimes.reduce((x, y) => x + y, 0) / apiTimes.length).toFixed(2) : 0,
      reachable: true,
      mode: control.publicTransport
    },
    note: 'Server-side byte counts are authoritative for quota. Bitrate is measured from recorded traffic windows, not simulated. iOS tunnel CPU/memory and packet loss are not observable here; use local TunnelMetrics on the device.'
  });
});

app.get('/api/vpn/connection-config', async (req, reply) => {
  const a = guard(req, reply, 'friend'); if (!a) return;
  const sub = cdb.getSubscription(a.user.id);
  return reply.header('Cache-Control', 'no-store').send(
    connectionConfigResponse(a.user.id, publicEndpoint(), { wsPath: sub?.path || publicEndpoint().path }));
});

app.put('/api/vpn/connection-config', async (req, reply) => {
  const a = guard(req, reply, 'friend'); if (!a) return;
  if (!csrfOk(req, a)) return reply.code(403).send({ ok: false, error: 'csrf_failed' });
  if (rateLimited(req, 'connection_config_write', 20, 60000)) {
    return reply.code(429).send({ ok: false, error: 'rate_limited' });
  }
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const allowed = [...sniConfig.FIELDS, 'autoSync', 'sources'];
  const patch = {};
  for (const key of allowed) if (body[key] !== undefined) patch[key] = body[key];
  patch.tlsVerification = body.tlsVerification !== false;
  const merged = sniConfig.normalizeSaved({ ...cdb.getConnectionConfig(a.user.id), ...patch });
  const applied = sniConfig.applySync(merged, patch.autoSync === undefined ? {} : { autoSync: patch.autoSync !== false });
  const ep = publicEndpoint();
  const sub = cdb.getSubscription(a.user.id);
  const validation = sniConfig.validate(applied, { tls: ep.tls === true, network: ep.transport, protocol: 'vmess' });
  if (!validation.ok) return reply.code(400).send({ ok: false, error: 'invalid_connection_config', validation });
  cdb.setConnectionConfig(a.user.id, applied);
  return reply.header('Cache-Control', 'no-store').send({
    ok: true, validation,
    ...connectionConfigResponse(a.user.id, ep, { wsPath: sub?.path || ep.path }),
    applied_to: ['/api/vpn/config', '/api/vpn/config.full_tunnel', '/api/friend/servers', '/api/friend/profile'],
    note: 'Cấu hình có hiệu lực ngay khi client lấy cấu hình mới. Kết nối đang chạy không đổi cho đến khi client reconnect.'
  });
});

app.delete('/api/vpn/connection-config', async (req, reply) => {
  const a = guard(req, reply, 'friend'); if (!a) return;
  if (!csrfOk(req, a)) return reply.code(403).send({ ok: false, error: 'csrf_failed' });
  cdb.resetConnectionConfig(a.user.id);
  const ep = publicEndpoint();
  const sub = cdb.getSubscription(a.user.id);
  return reply.header('Cache-Control', 'no-store').send({
    ok: true, ...connectionConfigResponse(a.user.id, ep, { wsPath: sub?.path || ep.path })
  });
});

app.post('/api/vpn/diagnostics/ws-domain', async (req, reply) => {
  const a = guard(req, reply, 'friend'); if (!a) return;
  if (!csrfOk(req, a)) return reply.code(403).send({ ok: false, error: 'csrf_failed' });
  if (rateLimited(req, 'ws_domain_diagnostic', 6, 60000)) {
    return reply.code(429).send({ ok: false, error: 'rate_limited' });
  }
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const ep = publicEndpoint();
  const sub = cdb.getSubscription(a.user.id);
  const eff = effectiveConnectionConfig(a.user.id, ep, { wsPath: sub?.path || ep.path });
  const input = {
    domain: String(body.domain || eff.destinationDomain || '').trim().slice(0, 253),
    port: Number(body.port || ep.port) || ep.port,
    tls: body.tls === undefined ? ep.tls === true : body.tls !== false,
    sni: String(body.sni || eff.sni || '').trim().slice(0, 253),
    wsHost: String(body.wsHost || eff.wsHost || '').trim().slice(0, 253),
    httpHost: String(body.httpHost || eff.httpHost || '').trim().slice(0, 253),
    wsPath: String(body.wsPath || eff.wsPath || '/').trim().slice(0, 512),
    alpn: String(body.alpn || eff.alpn || '').trim().slice(0, 128),
    dnsServer: String(body.dnsServer || eff.dnsServer || '').trim().slice(0, 253),
    tlsVerification: true,
    timeoutMs: Math.max(500, Math.min(15000, Number(body.timeoutMs) || 6000))
  };
  const result = await probeWsDomain(input);
  cdb.securityEvent(a.role, 'ws_domain_diagnostic', String(a.user.id), clientIp(req),
    result.ok ? 'pass' : result.failure?.code || 'failed');
  return reply.header('Cache-Control', 'no-store').send({ ok: true, ...result });
});

app.get('/api/friend/import', async (req, reply) => {
  if (req.query && req.query.branch === 'experimental') return experimentalImportHandler(req, reply);
  const a = guard(req, reply, 'friend'); if (!a) return;
  const u = cdb.getUser(a.user.id) || a.user;
  const deviceId = cdb.validDeviceId(req.query.device) ? req.query.device : null;
  if (!accountReady(u)) {
    cdb.securityEvent('friend', 'import_denied', String(u.id), clientIp(req), 'account_not_ready');
    return reply.code(403).send({ ok: false, error: 'account_not_ready' });
  }
  const s = cdb.getSubscription(u.id);
  const uri = vmessUri(u, deviceId);
  if (!s || !uri) return reply.code(409).send({ ok: false, error: 'config_not_ready' });
  const tcpPublic = control.publicTransport === 'tcp';
  const origin = publicOrigin();
  const subUrl = `${origin}/api/sub/${s.token}${deviceId && !tcpPublic ? `?device=${deviceId}` : ''}`;
  const remark = String(u.display_name || u.username).replace(/[^\p{L}\p{N} ._-]/gu, '').slice(0, 40) || 'TikTunnel';
  const serverReady = processAlive(readPid('sing-box'));
  const endpointCheck = await checkPublicEndpoint(s.token, cdb.getVpnClient(u.id)?.uuid);
  const ipv4 = await publicIPv4ForEndpoint();
  cdb.securityEvent('friend', 'import_link_issued', String(u.id), clientIp(req), `mode=${control.vpn_mode} endpoint_ok=${endpointCheck.ok}`);
  return reply.header('Cache-Control', 'no-store').send({
    ok: true,
    server_ready: serverReady,
    endpoint_check: endpointCheck,
    account_ready: true,
    ready: serverReady && cdb.activeVpnUsers().some((x) => x.id === u.id),
    remaining_bytes: Math.max(0, (u.quota_bytes || 0) - (u.used_upload || 0) - (u.used_download || 0)),
    uri,
    uri_ip: ipv4 ? vmessUri(u, deviceId, { server: ipv4, label: `${SERVER_META.uset.server_name} (IP)` }) : null,
    subscription_url: subUrl,
    links: {
      node: `shadowrocket://add/${uri}`,
      subscription: `sub://${Buffer.from(subUrl, 'utf8').toString('base64')}#${encodeURIComponent(remark)}`
    },
    fallback: { copy_uri: true, open_url: subUrl, file_url: `/api/friend/export${deviceId ? `?device=${deviceId}` : ''}` },
    note: 'Chỉ coi là thành công sau khi bạn xác nhận thêm server trong Shadowrocket.'
  });
});
app.get('/api/friend/experimental', async (req, reply) => {
  const a = guard(req, reply, 'friend'); if (!a) return;
  const u = cdb.getUser(a.user.id) || a.user;
  return reply.send({ ok: true, uri: experimentalUri(u, req.query.device), enabled: experimentalEnabled(),
    config: experimentalConfig(), mode: experimentalConfig().network || 'ws' });
});
app.get('/api/experimental/status', async (req, reply) => {
  const s = sessionFor(req);
  if (!s) return reply.code(401).send({ ok: false, error: 'unauthorized' });
  return reply.send({ ok: true, enabled: experimentalEnabled(), config: experimentalConfig() });
});
function experimentalImportHandler(req, reply) {
  const a = guard(req, reply, 'friend'); if (!a) return;
  const u = cdb.getUser(a.user.id) || a.user;
  const deviceId = cdb.validDeviceId(req.query.device) ? req.query.device : null;
  if (!accountReady(u)) {
    cdb.securityEvent('friend', 'experimental_import_denied', String(u.id), clientIp(req), 'account_not_ready');
    return reply.code(403).send({ ok: false, error: 'account_not_ready' });
  }
  const cfg = experimentalConfig();
  if (!cfg.enabled) return reply.code(409).send({ ok: false, error: 'experimental_disabled' });
  const uri = experimentalUri(u, deviceId);
  if (!uri) return reply.code(409).send({ ok: false, error: 'experimental_config_not_ready' });
  // validate URI
  if (!/^vmess:\/\//.test(uri)) return reply.code(400).send({ ok: false, error: 'invalid_uri' });
  const s = cdb.getSubscription(u.id);
  const origin = cfg.server_address ? `${cfg.tls_mode === 'tls' ? 'https' : 'http'}://${cfg.server_address}:${cfg.server_port}` : publicOrigin();
  const subUrl = `${origin}/api/experimental/sub/${s.token}${deviceId ? `?device=${deviceId}` : ''}`;
  const remark = ((u.display_name || u.username) + ' Experimental').replace(/[^\p{L}\p{N} ._-]/gu, '').slice(0, 40);
  const serverReady = true;
  cdb.securityEvent('friend', 'experimental_import_link_issued', String(u.id), clientIp(req), `branch=experimental`);
  return reply.header('Cache-Control', 'no-store').send({
    ok: true, branch: 'experimental',
    server_ready: serverReady, account_ready: true, ready: true,
    remaining_bytes: Math.max(0, (u.quota_bytes || 0) - (u.used_upload || 0) - (u.used_download || 0)),
    uri, subscription_url: subUrl,
    links: { node: `shadowrocket://add/${uri}`, subscription: `sub://${Buffer.from(subUrl, 'utf8').toString('base64')}#${encodeURIComponent(remark)}` },
    fallback: { copy_uri: true, open_url: subUrl, file_url: `/api/friend/export?branch=experimental${deviceId ? `&device=${deviceId}` : ''}` },
    note: 'Experimental branch. Main config unchanged.'
  });
}
app.get('/api/friend/import/experimental', experimentalImportHandler);
app.get('/api/experimental/import', experimentalImportHandler);
app.get('/api/friend/experimental/import', experimentalImportHandler);
app.get('/api/experimental/import/friend', experimentalImportHandler);
// alias with query
app.get('/api/experimental/import/:unused', experimentalImportHandler);

app.get('/api/experimental/sub/:token', async (req, reply) => {
  const u = cdb.getUserByToken(req.params.token);
  if (!u || !accountReady(u)) return reply.code(404).send({ ok: false, error: 'not_found' });
  const uri = experimentalUri(u, req.query.device);
  if (!uri) return reply.code(404).send({ ok: false, error: 'not_found' });
  reply.header('Cache-Control', 'no-store');
  reply.type('text/plain; charset=utf-8');
  return reply.send(req.query.raw === '1' ? uri + '\n' : Buffer.from(uri + '\n').toString('base64'));
});
app.get('/api/experimental/export', async (req, reply) => {
  const a = guard(req, reply, 'friend'); if (!a) return;
  const u = cdb.getUser(a.user.id) || a.user;
  const uri = experimentalUri(u, req.query.device);
  if (!uri) return reply.code(404).send({ ok: false, error: 'not_found' });
  const name = String(u.username || 'tiktunnel').replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, 40);
  reply.header('Content-Disposition', `attachment; filename="tiktunnel-experimental-${name}.txt"`);
  reply.header('Cache-Control', 'no-store');
  reply.type('text/plain; charset=utf-8');
  return reply.send(uri + '\n');
});

// Admin experimental config endpoints
app.get('/api/admin/experimental', async (req, reply) => {
  if (!guard(req, reply, 'admin')) return;
  return reply.send({ ok: true, enabled: experimentalEnabled(), config: experimentalConfig() });
});
app.post('/api/admin/experimental', async (req, reply) => {
  const a = guard(req, reply, 'admin'); if (!a || !csrfOk(req, a)) return reply.code(401).send({ ok: false, error: 'unauthorized' });
  const b = req.body || {};
  const patch = {};
  if (b.enabled !== undefined) patch.enabled = !!b.enabled;
  if (b.server_address !== undefined) patch.server_address = String(b.server_address).trim().slice(0, 255);
  if (b.server_port !== undefined) { const p=Number(b.server_port); if (Number.isFinite(p)&&p>0&&p<65536) patch.server_port=p; }
  if (b.protocol !== undefined) {
    if (b.protocol !== 'vmess') return reply.code(400).send({ ok: false, error: 'unsupported_protocol', supported: ['vmess'] });
    patch.protocol = 'vmess';
  }
  if (b.network !== undefined && ['ws','tcp'].includes(b.network)) patch.network = b.network;
  if (b.tls_mode !== undefined && ['tls','none'].includes(b.tls_mode)) patch.tls_mode = b.tls_mode;
  if (b.sni !== undefined) patch.sni = String(b.sni).trim().slice(0, 255);
  if (b.host !== undefined) patch.host = String(b.host).trim().slice(0, 255);
  if (b.ws_path !== undefined) patch.ws_path = String(b.ws_path).trim().slice(0, 255) || '/vpn';
  if (b.uuid !== undefined && isUuid(b.uuid)) patch.uuid = b.uuid;
  if (b.uuid_mode !== undefined && ['per_user','shared'].includes(b.uuid_mode)) patch.uuid_mode = b.uuid_mode;
  // rollback backup
  try {
    const fs = require('node:fs'); const path = require('node:path');
    const ROOT = cdb.ROOT;
    const backupDir = path.join(ROOT, 'backups');
    fs.mkdirSync(backupDir, { recursive: true });
    fs.writeFileSync(path.join(backupDir, 'experimental-config.last.json'), JSON.stringify(experimentalConfig(), null, 2));
  } catch {}
  const next = cdb.setExperimentalConfig(patch);
  return reply.send({ ok: true, enabled: next.enabled === true, config: next });
});
app.post('/api/admin/experimental/rollback', async (req, reply) => {
  const a = guard(req, reply, 'admin'); if (!a || !csrfOk(req, a)) return reply.code(401).send({ ok: false, error: 'unauthorized' });
  try {
    const fs = require('node:fs'); const path = require('node:path');
    const ROOT = cdb.ROOT;
    const f = path.join(ROOT, 'backups', 'experimental-config.last.json');
    if (fs.existsSync(f)) {
      const prev = JSON.parse(fs.readFileSync(f, 'utf8'));
      cdb.setSetting('experimental_config', JSON.stringify(prev));
    } else {
      cdb.setSetting('experimental_config', JSON.stringify(cdb.DEFAULT_EXPERIMENTAL_CONFIG || {}));
    }
  } catch (e) { return reply.code(500).send({ ok: false, error: 'rollback_failed' }); }
  return reply.send({ ok: true, enabled: experimentalEnabled(), config: experimentalConfig() });
});

// Experimental analyzer (server-side real probes)
app.get('/api/experimental/analyze', async (req, reply) => {
  const s = sessionFor(req);
  if (!s) return reply.code(401).send({ ok: false, error: 'unauthorized' });
  const cfg = experimentalConfig();
  if (!cfg.enabled) return reply.send({ ok: true, enabled: false, results: [] });
  const host = cfg.server_address || control.publicTcpHost;
  const port = Number(cfg.server_port || control.publicTcpPort);
  const out = [];
  // DNS
  try {
    const dns = require('node:dns');
    const r = await new Promise((res, rej) => dns.lookup(host, (e, a) => e ? rej(e) : res(a)));
    out.push({ id: 'dns', label: 'DNS resolution', status: 'PASS', detail: r });
  } catch (e) { out.push({ id: 'dns', label: 'DNS resolution', status: 'FAIL', detail: String(e.message) }); }
  // TCP
  let tcpOk = false, tcpMs = null;
  try {
    const t = Date.now();
    await new Promise((res, rej) => {
      const sock = require('node:net').connect(port, host);
      sock.setTimeout(3000);
      sock.on('connect', () => { tcpMs = Date.now()-t; sock.destroy(); res(); });
      sock.on('error', rej);
      sock.on('timeout', () => { sock.destroy(); rej(new Error('timeout')); });
    });
    tcpOk = true;
    out.push({ id: 'tcp', label: 'TCP connectivity', status: 'PASS', detail: `${tcpMs} ms` });
  } catch (e) { out.push({ id: 'tcp', label: 'TCP connectivity', status: 'FAIL', detail: String(e.message) }); }
  // TLS
  if (cfg.tls_mode === 'tls') {
    try {
      const tls = require('node:tls');
      const t = Date.now();
      await new Promise((res, rej) => {
        const sock = tls.connect({ host, port, servername: cfg.sni || host, rejectUnauthorized: true }, () => {
          const cert = sock.getPeerCertificate();
          out.push({ id: 'tls', label: 'TLS handshake', status: 'PASS', detail: `${Date.now()-t} ms` });
          out.push({ id: 'certificate', label: 'Certificate validation', status: cert && cert.subject ? 'PASS' : 'FAIL', detail: `CN=${cert?.subject?.CN || ''}, issuer=${cert?.issuer?.CN || ''}, valid_to=${cert?.valid_to || ''}` });
          sock.destroy(); res();
        });
        sock.setTimeout(5000);
        sock.on('error', (e) => { out.push({ id: 'tls', label: 'TLS handshake', status: 'FAIL', detail: String(e.message) }); rej(e); });
        sock.on('timeout', () => { sock.destroy(); out.push({ id: 'tls', label: 'TLS handshake', status: 'FAIL', detail: 'timeout' }); rej(new Error('timeout')); });
      });
    } catch {}
  } else {
    out.push({ id: 'tls', label: 'TLS handshake', status: 'WARNING', detail: 'TLS disabled (none mode)' });
  }
  // SNI/Host info
  out.push({ id: 'sni', label: 'SNI configured', status: cfg.sni ? 'PASS' : 'WARNING', detail: cfg.sni || '(none)' });
  out.push({ id: 'host', label: 'Host header configured', status: cfg.host ? 'PASS' : 'WARNING', detail: cfg.host || '(none)' });
  // WebSocket handshake (best-effort HTTP upgrade)
  if (cfg.network === 'ws' && tcpOk) {
    try {
      const useTls = cfg.tls_mode === 'tls';
      const httpMod = useTls ? require('node:https') : require('node:http');
      const wsKey = require('node:crypto').randomBytes(16).toString('base64');
      const pathValue = cfg.ws_path || '/vpn';
      const res = await new Promise((resolve, reject) => {
        const req = httpMod.request({ host, port, path: pathValue, method: 'GET',
          servername: cfg.sni || host, rejectUnauthorized: useTls,
          headers: { 'Connection': 'Upgrade', 'Upgrade': 'websocket', 'Sec-WebSocket-Key': wsKey, 'Sec-WebSocket-Version': '13', 'Host': cfg.host || host } }, (r) => resolve(r));
        req.on('error', reject);
        req.setTimeout(5000, () => { req.destroy(); reject(new Error('timeout')); });
        req.end();
      });
      const status = res.statusCode;
      out.push({ id: 'ws', label: 'WebSocket handshake', status: status === 101 ? 'PASS' : 'WARNING',
        detail: `HTTP ${status}${useTls ? ' over TLS' : ''} · SNI=${cfg.sni || host} · Host=${cfg.host || host} · path=${pathValue}` });
    } catch (e) { out.push({ id: 'ws', label: 'WebSocket handshake', status: 'FAIL', detail: String(e.message) }); }
  }
  // repeated TCP probes for packet loss / latency
  const probeMs = [];
  let lost = 0;
  for (let i = 0; i < 6; i++) {
    try {
      const t = Date.now();
      await new Promise((res, rej) => {
        const sock = require('node:net').connect(port, host);
        sock.setTimeout(2000);
        sock.on('connect', () => { probeMs.push(Date.now() - t); sock.destroy(); res(); });
        sock.on('error', rej);
        sock.on('timeout', () => { sock.destroy(); rej(new Error('timeout')); });
      });
    } catch (e) { lost++; }
  }
  const avgProbe = probeMs.length ? probeMs.reduce((a,b)=>a+b,0)/probeMs.length : 0;
  const lossPct = (lost / 6) * 100;
  out.push({ id: 'ping', label: 'Ping/TCP latency', status: tcpOk ? 'PASS' : 'FAIL', detail: tcpOk ? `avg ${avgProbe.toFixed(1)} ms` : 'unreachable' });
  out.push({ id: 'packet_loss', label: 'Packet loss', status: lossPct === 0 ? 'PASS' : (lossPct < 50 ? 'WARNING' : 'FAIL'), detail: `${lossPct.toFixed(1)} % (${lost}/6)` });
  // HTTP Host header probe
  try {
    const mod = cfg.tls_mode === 'tls' ? require('node:https') : require('node:http');
    const t = Date.now();
    const r = await new Promise((res, rej) => {
      const rq = mod.request({ host, port, path: '/', method: 'GET', servername: cfg.sni || host,
        headers: { Host: cfg.host || host }, rejectUnauthorized: cfg.tls_mode === 'tls' }, (resp) => {
        let bytes = 0;
        resp.on('data', (c) => { bytes += c.length; });
        resp.on('end', () => res({ status: resp.statusCode, bytes, ms: Date.now() - t }));
      });
      rq.on('error', rej);
      rq.setTimeout(5000, () => { rq.destroy(); rej(new Error('timeout')); });
      rq.end();
    });
    out.push({ id: 'http_host', label: 'HTTP Host Header', status: r.status < 500 ? 'PASS' : 'WARNING', detail: `HTTP ${r.status}, ${r.bytes} B, ${r.ms} ms` });
    out.push({ id: 'response_time', label: 'Thời gian phản hồi', status: 'PASS', detail: `${r.ms} ms` });
  } catch (e) {
    out.push({ id: 'http_host', label: 'HTTP Host Header', status: 'WARNING', detail: String(e.message) });
    out.push({ id: 'response_time', label: 'Thời gian phản hồi', status: 'WARNING', detail: String(e.message) });
  }
  // throughput estimate
  out.push({ id: 'throughput', label: 'Download/Upload throughput', status: 'WARNING', detail: 'Thử nghiệm throughput cần endpoint dữ liệu trên server Experimental; chưa có endpoint, không giả lập.' });
  return reply.header('Cache-Control', 'no-store').send({
    ok: true, enabled: true, branch: 'experimental', host, port, results: out,
    identity: {
      server_address: host,
      http_host_header: cfg.host || host,
      tls_sni: cfg.tls_mode === 'tls' ? (cfg.sni || host) : null,
      websocket_path: cfg.network === 'ws' ? (cfg.ws_path || '/vpn') : null,
      dns_destination: (out.find((x) => x.id === 'dns')?.detail) || null,
      protocol: cfg.protocol, network: cfg.network
    },
    policy: 'Chỉ đo host do bạn cấu hình. Không giả mạo TikTok/api24, không né cước, không dùng làm outbound mặc định.',
    summary: { pass: out.filter(c=>c.status==='PASS').length, fail: out.filter(c=>c.status==='FAIL').length,
      warning: out.filter(c=>c.status==='WARNING').length }
  });
});
app.get('/api/friend/live', async (req, reply) => {
  const a = guard(req, reply, 'friend'); if (!a) return;
  const fresh = cdb.getUser(a.user.id) || a.user;
  const health = verifiedConnectionState(fresh);
  return reply.header('Cache-Control', 'no-store').send({ ok: true, ts: new Date().toISOString(),
    quota_bytes: fresh.quota_bytes, ...liveStats(fresh), connection_state: health, connection_health: health,
    dns_reachable: internetState.dns_ok });
});
app.get('/api/friend/subscription', async (req, reply) => {
  const a = guard(req, reply, 'friend'); if (!a) return;
  const s = cdb.getSubscription(a.user.id);
  return reply.send({
    ok: true,
    url: `/api/sub/${s.token}${cdb.validDeviceId(req.query.device) ? `?device=${req.query.device}` : ''}`,
    uri: vmessUri(a.user, req.query.device)
  });
});
app.get('/api/friend/export', async (req, reply) => {
  const a = guard(req, reply, 'friend'); if (!a) return;
  if (req.query && req.query.branch === 'experimental') {
    const u = cdb.getUser(a.user.id) || a.user;
    const uri = experimentalUri(u, req.query.device);
    if (!uri) return reply.code(404).send({ ok: false, error: 'not_found' });
    const name = String(u.username || 'tiktunnel').replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, 40);
    reply.header('Content-Disposition', `attachment; filename="tiktunnel-experimental-${name}.txt"`);
    reply.header('Cache-Control', 'no-store');
    reply.type('text/plain; charset=utf-8');
    return reply.send(uri + '\n');
  }
  return sendConfigFile(reply, cdb.getUser(a.user.id) || a.user, req.query.device);
});

function page(q, def = 20, max = 100) {
  return {
    limit: Math.min(max, Math.max(1, Number.parseInt(q.limit, 10) || def)),
    offset: Math.max(0, Number.parseInt(q.offset, 10) || 0)
  };
}
function deviceStatus(d, nowTs = Date.now()) {
  const last = deviceLastTraffic.get(d.id) || (d.last_traffic_at ? Date.parse(d.last_traffic_at) : 0);
  if (last > 0 && nowTs - last <= 60000) return 'active';
  if (d.open_sessions > 0) return 'idle';
  return d.last_seen ? 'offline' : 'unknown';
}
function withStatus(rows) {
  const t = Date.now();
  return rows.map((d) => ({ ...d, status: deviceStatus(d, t) }));
}

app.post('/api/friend/password', async (req, reply) => {
  const a = guard(req, reply, 'friend'); if (!a || !csrfOk(req, a)) return reply.code(401).send({ ok: false, error: 'unauthorized' });
  if (!validPassword(req.body?.password)) return reply.code(400).send({ ok: false, error: 'invalid_password' });
  cdb.setFriendPassword(a.user.id, bcrypt.hashSync(req.body.password, 12));
  const fresh = cdb.openSession(a.user.id, 'friend');
  setSessionCookie(reply, fresh);
  cdb.securityEvent('friend', 'password_changed', clientIp(req));
  cdb.notify({ userId: a.user.id, role: 'friend', type: 'security',
    title: 'Mật khẩu tài khoản đã đổi', body: 'Nếu không phải bạn, hãy đổi mật khẩu ngay.' });
  const body = { ok: true };
  if (a.session.bearer) {
    const t = cdb.issueApiTokens(a.user.id, 'friend');
    body.token = t.token;
    body.refresh_token = t.refresh_token;
    body.expires_in = t.expires_in;
  }
  return reply.send(body);
});

app.delete('/api/friend/account', async (req, reply) => {
  const a = guard(req, reply, 'friend'); if (!a || !csrfOk(req, a)) return reply.code(401).send({ ok: false, error: 'unauthorized' });
  if (!a.user.password_hash || !await bcrypt.compare(String(req.body?.password || ''), a.user.password_hash)) {
    return reply.code(401).send({ ok: false, error: 'invalid_password' });
  }
  if (req.body?.confirm !== true) return reply.code(400).send({ ok: false, error: 'confirmation_required' });
  closeUserConnections(a.user.id);
  cdb.deleteFriend(a.user.id, a.user.username);
  await applyConfig().catch(() => {});
  clearSessionCookie(reply);
  cdb.securityEvent('friend', 'account_self_deleted', clientIp(req), 'permanent_delete');
  return reply.send({ ok: true, deleted: { id: a.user.id, username: a.user.username } });
});

app.get('/api/friend/devices', async (req, reply) => {
  const a = guard(req, reply, 'friend'); if (!a) return;
  const p = page(req.query, 20, 50);
  return reply.send({ ok: true, devices: withStatus(cdb.listDevices(a.user.id, p.limit, p.offset)), ...p });
});
app.patch('/api/friend/devices/:id', async (req, reply) => {
  const a = guard(req, reply, 'friend'); if (!a || !csrfOk(req, a)) return reply.code(401).send({ ok: false, error: 'unauthorized' });
  const id = String(req.params.id);
  if (!cdb.validDeviceId(id) || !cdb.getDevice(a.user.id, id)) return reply.code(404).send({ ok: false, error: 'not_found' });
  cdb.setDeviceName(a.user.id, id, req.body?.name);
  cdb.audit('friend', 'device_renamed', id);
  return reply.send({ ok: true });
});
app.post('/api/friend/devices/register', async (req, reply) => {
  const a = guard(req, reply, 'friend'); if (!a || !csrfOk(req, a)) return reply.code(401).send({ ok: false, error: 'unauthorized' });
  if (rateLimited(req, 'device_register', 30, 60000)) return reply.code(429).send({ ok: false, error: 'rate_limited' });
  const id = String(req.body?.id || '');
  if (!cdb.validDeviceId(id)) return reply.code(400).send({ ok: false, error: 'invalid_device_id' });
  const b = req.body || {};
  const m = {
    name: typeof b.name === 'string' ? b.name : '',
    platform: typeof b.platform === 'string' ? b.platform : '',
    kind: ['mobile', 'tablet', 'desktop', 'unknown'].includes(b.kind) ? b.kind : 'unknown',
    agent_hash: typeof b.agent_hash === 'string' ? b.agent_hash : '',
    client_version: typeof b.client_version === 'string' ? b.client_version : ''
  };
  const known = cdb.getDevice(a.user.id, id);
  const device = cdb.registerDevice(a.user.id, id, m);
  if (!device) return reply.code(400).send({ ok: false, error: 'invalid_device_id' });
  if (!known) {
    cdb.audit('friend', 'device_registered', id, `${m.kind}/${m.platform}`);
    cdb.notify({ userId: a.user.id, role: 'friend', type: 'device',
      title: 'Thiết bị được đăng ký', body: `${m.platform || m.kind || 'Thiết bị mới'} đã đăng ký trong dashboard.` });
  }
  return reply.send({ ok: true, device });
});
app.get('/api/admin/devices', async (req, reply) => {
  if (!guard(req, reply, 'admin')) return;
  const p = page(req.query, 20, 100);
  return reply.send({ ok: true, devices: withStatus(cdb.adminDevices(p.limit, p.offset)), ...p });
});

const downloadBlock = Buffer.alloc(64 * 1024, 0x5a);
const downloadCache = new Map();
const DOWNLOAD_CACHE_MAX = 16 * 1024 * 1024;
const DOWNLOAD_CACHE_TTL = 60000;
let downloadCacheBytes = 0;
let downloadCacheSweep = 0;
function downloadPayload(n) {
  const t = Date.now();
  if (t - downloadCacheSweep > DOWNLOAD_CACHE_TTL) {
    for (const [size, entry] of downloadCache) {
      if (t - entry.t > DOWNLOAD_CACHE_TTL) {
        downloadCache.delete(size);
        downloadCacheBytes -= entry.buf.length;
      }
    }
    downloadCacheSweep = t;
  }
  const hit = downloadCache.get(n);
  if (hit && t - hit.t <= DOWNLOAD_CACHE_TTL) return hit.buf;
  const buf = Buffer.allocUnsafe(n);
  for (let i = 0; i < n; i += downloadBlock.length) {
    downloadBlock.copy(buf, i, 0, Math.min(downloadBlock.length, n - i));
  }
  if (hit) downloadCacheBytes -= hit.buf.length;
  if (downloadCacheBytes + n > DOWNLOAD_CACHE_MAX) {
    downloadCache.clear();
    downloadCacheBytes = 0;
  }
  downloadCache.set(n, { buf, t });
  downloadCacheBytes += n;
  return buf;
}
app.get('/api/net/ping', async (req, reply) => {
  const a = guard(req, reply, 'friend'); if (!a) return;
  if (rateLimited(req, 'ping', 120, 60000)) return reply.code(429).send({ ok: false, error: 'rate_limited' });
  return reply.header('Cache-Control', 'no-store').send({ ok: true, t: Date.now(), ip: clientIp(req) });
});
app.get('/api/net/download', async (req, reply) => {
  const a = guard(req, reply, 'friend'); if (!a) return;
  if (rateLimited(req, 'download', 30, 60000)) return reply.code(429).send({ ok: false, error: 'rate_limited' });
  let n = Number.parseInt(req.query.bytes, 10);
  if (!Number.isFinite(n) || n < 1024) n = 1024 * 1024;
  n = Math.min(n, 8 * 1024 * 1024);
  const buf = downloadPayload(n);
  reply.header('Cache-Control', 'no-store');
  reply.header('Content-Length', String(n));
  reply.header('X-Payload-Bytes', String(n));
  return reply.type('application/octet-stream').send(buf);
});
app.post('/api/net/upload', { bodyLimit: 2 * 1024 * 1024 }, async (req, reply) => {
  const a = guard(req, reply, 'friend'); if (!a) return;
  if (rateLimited(req, 'upload', 30, 60000)) return reply.code(429).send({ ok: false, error: 'rate_limited' });
  const received = Buffer.isBuffer(req.body) ? req.body.length : 0;
  return reply.send({ ok: true, received });
});
app.post('/api/friend/speedtest', async (req, reply) => {
  const a = guard(req, reply, 'friend'); if (!a || !csrfOk(req, a)) return reply.code(401).send({ ok: false, error: 'unauthorized' });
  if (rateLimited(req, 'speedtest', 20, 60000)) return reply.code(429).send({ ok: false, error: 'rate_limited' });
  const b = req.body || {};
  const num = (v, max) => { const x = Number(v); return Number.isFinite(x) && x >= 0 && x <= max ? x : null; };
  const mode = b.mode === 'vpn' ? 'vpn' : b.mode === 'direct' ? 'direct' : null;
  const ping = num(b.ping_ms, 10000), jitter = num(b.jitter_ms, 10000);
  const loss = num(b.packet_loss_pct, 100), down = num(b.download_mbps, 10000), up = num(b.upload_mbps, 10000);
  const used = num(b.bytes_used, 100 * 1024 * 1024), dur = num(b.duration_s, 600);
  if (!mode || ping === null || jitter === null || loss === null || down === null || up === null || used === null || dur === null) {
    return reply.code(400).send({ ok: false, error: 'invalid_input' });
  }
  const id = cdb.addSpeedTest({ user_id: a.user.id, mode, verified: b.verified === true, ping_ms: ping,
    jitter_ms: jitter, packet_loss_pct: loss, download_mbps: down, upload_mbps: up,
    bytes_used: used, duration_s: dur, server: String(b.server || '').slice(0, 120) });
  cdb.purgeSpeedTests(100);
  cdb.audit('friend', 'speed_test_saved', String(a.user.id), `mode=${mode}`);
  return reply.code(201).send({ ok: true, id });
});
app.get('/api/friend/speedtests', async (req, reply) => {
  const a = guard(req, reply, 'friend'); if (!a) return;
  const p = page(req.query, 20, 50);
  return reply.send({ ok: true, tests: cdb.speedTests(a.user.id, p.limit, p.offset), ...p });
});
app.get('/api/admin/speedtests', async (req, reply) => {
  if (!guard(req, reply, 'admin')) return;
  return reply.send({ ok: true, tests: cdb.adminSpeedTests(50) });
});
app.get('/api/monitor/latency', async (req, reply) => {
  if (!guard(req, reply, 'admin')) return;
  const [host, port] = (control.probe_endpoints[0] || '1.1.1.1:443').split(':');
  const results = await Promise.all(Array.from({ length: 6 }, () => probe(host, Number(port), 1500)));
  const samples = results.map((r) => (r.ok ? r.ms : null));
  const ok = samples.filter((x) => x !== null);
  const avg = ok.length ? ok.reduce((a, b) => a + b, 0) / ok.length : 0;
  const peak = ok.length ? Math.max(...ok) : 0;
  const jitter = ok.length > 1 ? ok.reduce((a, b) => a + Math.abs(b - avg), 0) / ok.length : 0;
  return reply.send({ ok: true, current: ok.at(-1) || 0, average: +avg.toFixed(1), peak: +peak.toFixed(1),
    jitter: +jitter.toFixed(1), packet_loss_pct: +((samples.length - ok.length) / samples.length * 100).toFixed(1),
    target: `${host}:${port}`, samples, note: 'TCP connect probes from this host; not client-side latency.' });
});

app.get('/api/sub/:token', async (req, reply) => {
  const u = cdb.getUserByToken(req.params.token);
  if (!u || !accountReady(u)) return reply.code(404).send({ ok: false, error: 'not_found' });
  const uri = vmessUri(u, req.query.device);
  if (!uri) return reply.code(404).send({ ok: false, error: 'not_found' });
  reply.header('Cache-Control', 'no-store');
  reply.type('text/plain; charset=utf-8');
  return reply.send(req.query.raw === '1' ? uri + '\n' : Buffer.from(uri + '\n').toString('base64'));
});

let cpuPrev = readCpu(), netPrev = readNet();
function readCpu() {
  const a = fs.readFileSync('/proc/stat', 'utf8').split('\n')[0].split(/\s+/).slice(1).map(Number);
  return { idle: a[3], total: a.slice(0, 4).reduce((x, y) => x + y, 0) };
}
function cpuPct() {
  const c = readCpu();
  const d = c.total - cpuPrev.total;
  const v = d > 0 ? +(((d - (c.idle - cpuPrev.idle)) / d) * 100).toFixed(2) : 0;
  cpuPrev = c;
  return v;
}
function readNet() {
  const out = { rx: 0, tx: 0 };
  for (const line of fs.readFileSync('/proc/net/dev', 'utf8').split('\n').slice(2)) {
    const p = line.trim().split(/\s+/);
    if (p.length < 10) continue;
    if (p[0].startsWith('lo:')) continue;
    out.rx += Number(p[1]); out.tx += Number(p[9]);
  }
  return out;
}
function netRates() {
  const n = readNet();
  const r = { rx_bps: Math.max(0, n.rx - netPrev.rx), tx_bps: Math.max(0, n.tx - netPrev.tx) };
  netPrev = n;
  return r;
}
function ram() {
  const s = fs.readFileSync('/proc/meminfo', 'utf8');
  const g = (k) => Number(s.match(new RegExp(k + ':\\s+(\\d+)'))[1]);
  return { total_kb: g('MemTotal'), available_kb: g('MemAvailable'), used_kb: g('MemTotal') - g('MemAvailable') };
}
function disk() {
  const s = fs.statfsSync(ROOT);
  return { total: s.blocks * s.bsize, free: s.bavail * s.bsize };
}
function processAlive(pid) {
  // pid 0 signals the whole process group and makes a missing PID file look
  // like a healthy daemon. Reject it (and PID 1) before probing.
  if (!Number.isSafeInteger(pid) || pid <= 1) return false;
  try { process.kill(pid, 0); return true; } catch { return false; }
}
function readPid(name) {
  const file = String(name).endsWith('.pid') ? String(name).slice(0, -4) : String(name);
  try {
    const pid = Number(fs.readFileSync(path.join(ROOT, 'logs', `${file}.pid`), 'utf8').trim());
    return Number.isSafeInteger(pid) && pid > 1 ? pid : 0;
  } catch { return 0; }
}
function fdCount() {
  try { return fs.readdirSync('/proc/self/fd').length; } catch { return null; }
}
function procRssKb() {
  try {
    const m = fs.readFileSync('/proc/self/status', 'utf8').match(/VmRSS:\s+(\d+)\s+kB/);
    return m ? Number(m[1]) : null;
  } catch { return null; }
}
function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}
function tlsStatus() {
  if (!control.tls_enabled) return { enabled: false, reason: 'no_certificate_configured' };
  try {
    const certPem = fs.readFileSync(control.tls_cert, 'utf8');
    const keyPem = fs.readFileSync(control.tls_key, 'utf8');
    const cert = new crypto.X509Certificate(certPem);
    const key = crypto.createPrivateKey(keyPem);
    const info = certificateInfo(cert, key, { hostnames: control.tls_hostnames || [] });
    return {
      enabled: true,
      cert_file: control.tls_cert,
      hostnames: control.tls_hostnames,
      valid_from: info.valid_from,
      valid_to: info.valid_to,
      days_left: info.days_left,
      expired: info.expired,
      key_matches: info.key_matches,
      subject: info.subject,
      issuer: info.issuer,
      san: info.san,
      fingerprint256: info.fingerprint256,
      min_version: control.tls_min_version,
      max_version: control.tls_max_version,
      mux: readJson(path.join(ROOT, 'logs', 'mux-status.json'))?.tls || null
    };
  } catch (e) {
    return { enabled: true, error: e.message };
  }
}
// A single sampler owns the /proc delta state. Previously the SSE tick,
// several endpoints and the 60s metrics writer all called cpuPct()/netRates(),
// so each consumer measured a different (often tiny) interval.
const systemRateCache = { cpu_pct: 0, net_rx_bps: 0, net_tx_bps: 0, t: 0, available: false };
function sampleSystemRates() {
  try {
    systemRateCache.cpu_pct = cpuPct();
    const n = netRates();
    systemRateCache.net_rx_bps = n.rx_bps;
    systemRateCache.net_tx_bps = n.tx_bps;
    systemRateCache.t = Date.now();
    systemRateCache.available = true;
  } catch { systemRateCache.available = false; }
}
const systemRateTimer = setInterval(sampleSystemRates, 2000);
systemRateTimer.unref();

function systemStats() {
  const r = ram();
  const dbSize = (() => { try { return fs.statSync(cdb.DB_PATH).size; } catch { return null; } })();
  return {
    cpu_pct: systemRateCache.cpu_pct,
    rates_available: systemRateCache.available,
    rates_at: systemRateCache.t > 0 ? new Date(systemRateCache.t).toISOString() : null,
    ram_used_kb: r.used_kb, ram_total_kb: r.total_kb,
    disk_total: disk().total, disk_free: disk().free,
    uptime_s: Math.floor(process.uptime()),
    process_rss_kb: procRssKb(),
    fd_count: fdCount(),
    db_size_bytes: dbSize,
    eligible_vpn_users: cdb.activeVpnUsers().length,
    ws: wsStats(),
    api_latency_ms: apiTimes.length ? +(apiTimes.reduce((a, b) => a + b, 0) / apiTimes.length).toFixed(2) : 0
  };
}

function probe(host, port, timeout = 3000) {
  return new Promise((resolve) => {
    const t = Date.now();
    const s = net.connect(port, host);
    s.setTimeout(timeout);
    s.on('connect', () => { const ms = Date.now() - t; s.destroy(); resolve({ host, port, ok: true, ms }); });
    s.on('error', () => resolve({ host, port, ok: false, ms: null }));
    s.on('timeout', () => { s.destroy(); resolve({ host, port, ok: false, ms: null }); });
  });
}

app.get('/api/monitor/server', async (req, reply) => {
  if (!guard(req, reply, 'admin')) return;
  const connections = cdb.db.prepare('SELECT COUNT(*) AS n FROM connection_sessions WHERE ts_end IS NULL').get();
  return reply.header('Cache-Control', 'no-store').send({
    ok: true,
    ts: new Date().toISOString(),
    ...systemStats(),
    observed_total_bytes: cdb.trafficTotalsAll(),
    sing_box: processAlive(readPid('sing-box')),
    open_connections: Number(connections?.n || 0),
    friends: cdb.listUsers().filter((u) => !u.revoked_at).length
  });
});
app.get('/api/monitor/network', async (req, reply) => {
  if (!guard(req, reply, 'admin')) return;
  const probes = await Promise.all(control.probe_endpoints.map((e) => {
    const [h, p] = e.split(':');
    return probe(h, Number(p));
  }));
  const lost = probes.filter((p) => !p.ok).length;
  return reply.send({
    ok: true, rates: { rx_bps: systemRateCache.net_rx_bps, tx_bps: systemRateCache.net_tx_bps,
      sampled_at: systemRateCache.t > 0 ? new Date(systemRateCache.t).toISOString() : null }, probes,
    packet_loss_pct: +(lost / probes.length * 100).toFixed(1),
    note: 'TCP connect probes from this host; not a substitute for client-side ICMP or remote website latency.'
  });
});
app.get('/api/monitor/performance', async (req, reply) => {
  if (!guard(req, reply, 'admin')) return;
  return reply.send({ ok: true, metrics: cdb.metrics(120), note: 'Observed values from this host only.' });
});

function sseSession(req, reply, role) {
  const s = sessionFor(req);
  if (!s || s.role !== role || !sessionUsable(s)) {
    reply.code(401).send({ ok: false, error: 'unauthorized' });
    return null;
  }
  return s;
}
// Hijacked SSE responses are not tracked by Fastify. Without an explicit
// registry, app.close() waits forever for an open event stream on shutdown.
const sseClients = new Set();
function startSse(req, reply, s, intervalMs, producer) {
  reply.hijack();
  const raw = reply.raw;
  raw.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no'
  });
  raw.write('retry: 3000\n\n');
  let closed = false, backpressure = false, timer = null, heartbeat = null;
  const close = () => {
    if (closed) return;
    closed = true;
    if (timer) clearInterval(timer);
    if (heartbeat) clearInterval(heartbeat);
    sseClients.delete(close);
    try { raw.end(); } catch {}
  };
  sseClients.add(close);
  const send = (event, data) => {
    if (closed || raw.destroyed || backpressure) return;
    try {
      if (!raw.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)) {
        backpressure = true;
        raw.once('drain', () => { backpressure = false; });
      }
    } catch { close(); }
  };
  const tick = () => {
    if (closed || raw.destroyed) return;
    try {
      const payload = producer(s);
      if (payload?.gone) { send('gone', payload); close(); return; }
      send('update', payload);
    } catch (e) {
      send('stream_error', { message: e.message });
    }
  };
  send('ready', { ts: new Date().toISOString(), interval_ms: intervalMs });
  timer = setInterval(tick, intervalMs);
  timer.unref();
  heartbeat = setInterval(() => {
    if (closed || raw.destroyed || backpressure) return;
    try {
      if (!raw.write(': keep-alive\n\n')) {
        backpressure = true;
        raw.once('drain', () => { backpressure = false; });
      }
    } catch { close(); }
  }, control.sseHeartbeatMs);
  heartbeat.unref();
  req.raw.on('close', close);
  raw.on('error', close);
}
app.get('/api/friend/stream', async (req, reply) => {
  const s = sseSession(req, reply, 'friend'); if (!s) return;
  return startSse(req, reply, s, 1000, (sesh) => {
    const u = cdb.getUser(sesh.user_id);
    if (!u || u.revoked_at || u.enabled !== 1) return { gone: true, reason: 'account_unavailable' };
    const live = liveStats(u);
    live.connection_state = verifiedConnectionState(u);
    return {
      ts: new Date().toISOString(),
      live,
      account: {
        enabled: u.enabled === 1, exhausted: u.exhausted === 1,
        quota_bytes: u.quota_bytes || 0, used_upload: u.used_upload || 0, used_download: u.used_download || 0,
        expires_at: u.expires_at || null
      }
    };
  });
});
app.get('/api/admin/stream', async (req, reply) => {
  const s = sseSession(req, reply, 'admin'); if (!s) return;
  return startSse(req, reply, s, 2000, () => {
    const fresh = sessionFor(req);
    if (!fresh || fresh.role !== 'admin' || !sessionUsable(fresh)) return { gone: true, reason: 'session_unavailable' };
    const connections = cdb.db.prepare('SELECT COUNT(*) AS n FROM connection_sessions WHERE ts_end IS NULL').get();
    return {
      ts: new Date().toISOString(),
      server: systemStats(),
      sing_box: processAlive(readPid('sing-box')),
      open_connections: Number(connections?.n || 0),
      friends: cdb.listUsers().filter((u) => !u.revoked_at).length
    };
  });
});

app.get('/api/transport', async (req, reply) => {
  const ep = publicEndpoint();
  const tls = tlsStatus();
  return reply.header('Cache-Control', 'no-store').send({
    ok: true,
    transport: ep.transport,
    tls: ep.tls,
    host: ep.host,
    port: ep.port,
    sni: ep.sni,
    ws_path: control.ws_path,
    alpn: ep.tls ? ['http/1.1'] : [],
    tls_min_version: control.tls_min_version,
    tls_max_version: control.tls_max_version,
    certificate_valid: tls.enabled ? (tls.error ? false : !tls.expired) : false,
    certificate_expires: tls.valid_to || null,
    certificate_days_left: tls.days_left ?? null,
    note: 'Client VPN URIs are issued by authenticated endpoints. This discovery endpoint contains no secret.'
  });
});

// Allow-listed destinations for server-side path discovery. Only hosts that
// already exist in the probe/research configuration are accepted; the client
// cannot add a target. User input never reaches a shell.
function pathTargets() {
  const map = new Map();
  const add = (raw, label, port = 443) => {
    const host = networkPath.normalizeHost(String(raw || '').split(':')[0]);
    if (!host || map.has(host)) return;
    map.set(host, { id: host, host, port, label: label || host });
  };
  for (const entry of control.probe_endpoints || []) {
    const [h, p] = String(entry).split(':');
    add(h, `Probe ${h}`, Number(p) || 443);
  }
  if (control.tiktok_probe_host) add(control.tiktok_probe_host, 'TikTok CDN', 443);
  for (const t of RESEARCH_TARGETS) add(t.host, t.label, 443);
  for (const entry of control.path_targets || []) {
    const [h, p] = String(entry).split(':');
    add(h, `Configured ${h}`, Number(p) || 443);
  }
  return [...map.values()].sort((a, b) => a.label.localeCompare(b.label));
}

app.get('/api/network/path', async (req, reply) => {
  const session = sessionFor(req);
  if (!session) return reply.code(401).send({ ok: false, error: 'unauthorized' });
  if (rateLimited(req, 'network_path', 6, 60000)) return reply.code(429).send({ ok: false, error: 'rate_limited' });
  const targets = pathTargets();
  if (!targets.length) {
    return reply.header('Cache-Control', 'no-store').send({
      ok: false, error: 'no_targets_allowed', targets: [],
      note: 'No path target is configured. Add TIKTUNNEL_PATH_TARGETS to enable discovery.'
    });
  }
  const requested = String(req.query.target || '').trim().toLowerCase();
  const target = targets.find((t) => t.id === requested) || targets[0];
  const result = await networkPath.discoverPath({
    host: target.host, port: target.port,
    allowlist: targets.map((t) => t.host),
    maxHops: Math.min(24, Math.max(1, Number(control.path_max_hops) || 16)),
    timeoutMs: 1200
  });
  const visible = { ...result };
  if (session.role !== 'admin' && result.ok) {
    visible.gateway = null;
    visible.hops = result.hops.map((hop) => hop.ip && !networkPath.isPublicIp(hop.ip)
      ? { ...hop, ip: null, ip_redacted: true }
      : hop);
  }
  return reply.header('Cache-Control', 'no-store').code(result.ok ? 200 : 400).send({
    ...visible,
    targets,
    note: 'Observed from the cloud VPN server. Client device and tunnel state are reported separately by the authenticated session.'
  });
});

const LIVE_WINDOW_MS = 60000;
const IDLE_WINDOW_MS = 10 * 60000;
const OFFLINE_WINDOW_MS = 30 * 86400 * 1000;
function liveUserStatus(row, now) {
  const lastTraffic = row.last_traffic_ms || 0;
  const lastActivity = row.last_activity_ms || 0;
  const lastSeen = row.last_seen_ms || 0;
  if ((lastTraffic && now - lastTraffic <= LIVE_WINDOW_MS)
    || (lastActivity && now - lastActivity <= LIVE_WINDOW_MS)) return 'online';
  if (row.open_sessions > 0 || row.open_pairs > 0) return 'idle';
  if (lastSeen && now - lastSeen <= OFFLINE_WINDOW_MS) return 'offline';
  return 'unknown';
}
function liveUsersSnapshot(now = Date.now()) {
  const byUser = new Map();
  const touch = (userId) => {
    if (!byUser.has(userId)) {
      byUser.set(userId, {
        last_traffic_ms: 0, last_activity_ms: 0, open_sessions: 0, open_pairs: 0,
        connected_at_ms: 0, up_bytes: 0, down_bytes: 0, devices: new Set()
      });
    }
    return byUser.get(userId);
  };
  const open = cdb.db.prepare(`SELECT s.id, s.user_id, s.device_id, s.ts_start, s.last_traffic_at,
      s.upload_bytes, s.download_bytes FROM connection_sessions s WHERE s.ts_end IS NULL`).all();
  for (const s of open) {
    const row = touch(s.user_id);
    row.open_sessions++;
    if (s.device_id) row.devices.add(s.device_id);
    const start = Date.parse(s.ts_start || '') || 0;
    if (start && (!row.connected_at_ms || start < row.connected_at_ms)) row.connected_at_ms = start;
    const traffic = Date.parse(s.last_traffic_at || '') || 0;
    if (traffic > row.last_traffic_ms) row.last_traffic_ms = traffic;
    row.up_bytes += Number(s.upload_bytes || 0);
    row.down_bytes += Number(s.download_bytes || 0);
  }
  for (const p of wsPairs) {
    const row = touch(p.user.id);
    row.open_pairs++;
    if (p.deviceId) row.devices.add(p.deviceId);
    const start = Number(p.startedAt) || 0;
    if (start && (!row.connected_at_ms || start < row.connected_at_ms)) row.connected_at_ms = start;
    if (Number(p.lastActivity) > row.last_activity_ms) row.last_activity_ms = Number(p.lastActivity);
    row.up_bytes += Number(p.upBytes || 0);
    row.down_bytes += Number(p.downBytes || 0);
  }
  const users = cdb.listUsers().filter((u) => !u.revoked_at).map((u) => {
    const row = byUser.get(u.id) || {
      last_traffic_ms: 0, last_activity_ms: 0, open_sessions: 0, open_pairs: 0,
      connected_at_ms: 0, up_bytes: 0, down_bytes: 0, devices: new Set()
    };
    const lastSeen = Date.parse(u.last_seen || '') || 0;
    const status = liveUserStatus({ ...row, last_seen_ms: lastSeen }, now);
    const connectedAt = row.connected_at_ms ? new Date(row.connected_at_ms).toISOString() : null;
    const nowIso = new Date(now).toISOString();
    return {
      id: u.id,
      username: u.username,
      display_name: u.display_name,
      role: 'Friend',
      account_type: Number(u.quota_bytes || 0) > 0 ? 'Metered' : 'Unlimited',
      status,
      enabled: u.enabled === 1,
      exhausted: u.exhausted === 1,
      server: null,
      server_note: 'Per-session cloud server name is not stored by this build.',
      connected_at: connectedAt,
      uptime_seconds: connectedAt ? Math.max(0, Math.floor((now - Date.parse(connectedAt)) / 1000)) : null,
      last_traffic_at: row.last_traffic_ms ? new Date(row.last_traffic_ms).toISOString() : null,
      last_seen: u.last_seen || null,
      updated_at: nowIso,
      session_bytes: { up: row.up_bytes, down: row.down_bytes },
      active_sessions: row.open_sessions,
      active_tunnels: row.open_pairs,
      devices: [...row.devices].slice(0, 8),
      privileged: false
    };
  });
  const admin = {
    id: 'privileged-admin', username: null, display_name: 'Administrator',
    role: 'Administrator', account_type: 'Privileged', status: 'unknown',
    enabled: true, exhausted: false, server: null,
    server_note: 'Administrator identity and credentials are intentionally not listed.',
    connected_at: null, uptime_seconds: null, last_traffic_at: null, last_seen: null,
    updated_at: new Date(now).toISOString(), session_bytes: { up: 0, down: 0 },
    active_sessions: 0, active_tunnels: 0, devices: [], privileged: true
  };
  return { users, admin };
}
app.get('/api/admin/live-users', async (req, reply) => {
  const a = guard(req, reply, 'admin'); if (!a) return;
  const now = Date.now();
  const { users, admin } = liveUsersSnapshot(now);
  const q = String(req.query.q || '').trim().toLowerCase().slice(0, 64);
  const status = String(req.query.status || 'all').toLowerCase();
  const includePrivileged = req.query.include_privileged === '1';
  const pageSize = Math.min(50, Math.max(5, Number.parseInt(req.query.page_size, 10) || 10));
  const pageNo = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
  let rows = users;
  if (q) rows = rows.filter((u) => String(u.display_name || '').toLowerCase().includes(q)
    || String(u.username || '').toLowerCase().includes(q));
  if (['online', 'idle', 'offline', 'unknown'].includes(status)) rows = rows.filter((u) => u.status === status);
  const counts = { all: users.length, online: 0, idle: 0, offline: 0, unknown: 0 };
  for (const u of users) counts[u.status] = (counts[u.status] || 0) + 1;
  if (includePrivileged && !q && (status === 'all' || status === admin.status)) rows = [admin, ...rows];
  const total = rows.length;
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const safePage = Math.min(pageNo, pages);
  const slice = rows.slice((safePage - 1) * pageSize, safePage * pageSize);
  return reply.header('Cache-Control', 'no-store').send({
    ok: true,
    updated_at: new Date(now).toISOString(),
    users: slice,
    counts,
    page: safePage,
    page_size: pageSize,
    pages,
    total,
    filters: { q, status },
    heartbeat: { live_window_ms: LIVE_WINDOW_MS, idle_window_ms: IDLE_WINDOW_MS },
    note: 'Status is derived from open VPN sessions/tunnels and observed traffic, never from a past login. Administrator rows contain no credentials.'
  });
});

app.get('/api/admin/connections', async (req, reply) => {
  if (!guard(req, reply, 'admin')) return;
  const open = cdb.db.prepare(`SELECT s.id, s.user_id, u.username, s.device_id, s.ts_start, s.last_traffic_at,
      s.upload_bytes, s.download_bytes, s.remote
    FROM connection_sessions s JOIN users u ON u.id=s.user_id
    WHERE s.ts_end IS NULL ORDER BY s.id DESC LIMIT 500`).all();
  const pairs = [...wsPairs].map((p) => ({
    id: p.id, user_id: p.user.id, username: p.user.username, device_id: p.deviceId,
    started_at: new Date(p.startedAt).toISOString(), remote: p.remote,
    up_bytes: p.upBytes, down_bytes: p.downBytes,
    last_activity: new Date(p.lastActivity).toISOString()
  }));
  return reply.header('Cache-Control', 'no-store').send({ ok: true, ws: wsStats(), open_sessions: open, pairs });
});

app.get('/api/admin/tls', async (req, reply) => {
  if (!guard(req, reply, 'admin')) return;
  return reply.header('Cache-Control', 'no-store').send({ ok: true, ...tlsStatus() });
});

app.get('/api/admin/health', async (req, reply) => {
  if (!guard(req, reply, 'admin')) return;
  let dbIntegrity = null;
  try { dbIntegrity = cdb.db.prepare('PRAGMA integrity_check').get(); } catch (e) { dbIntegrity = { integrity_check: e.message }; }
  const sbPid = readPid('sing-box');
  const tls = tlsStatus();
  const checks = {
    api: true,
    sing_box_process: processAlive(sbPid),
    sing_box_config: (() => { try { return fs.existsSync(path.join(ROOT, 'config', 'sing-box.json')); } catch { return false; } })(),
    db_integrity: String(dbIntegrity?.integrity_check || '').toLowerCase() === 'ok',
    tls_configured: !!control.tls_enabled,
    tls_valid: !control.tls_enabled || (!!tls.enabled && !tls.error && !tls.expired && tls.key_matches !== false),
    ws_proxy: processAlive(readPid('port-mux')),
    quota_worker: true
  };
  const ok = checks.api && checks.sing_box_process && checks.db_integrity && checks.tls_valid;
  return reply.code(ok ? 200 : 503).send({
    ok, checks, db_integrity: dbIntegrity, tls, ws: wsStats(),
    process: { pid: process.pid, rss_kb: procRssKb(), fd_count: fdCount(), uptime_s: Math.floor(process.uptime()) },
    server_time: new Date().toISOString()
  });
});

// VPN Core lifecycle. The control website and the VPN core run on the same
// VPS after deployment; these endpoints only call the existing fixed scripts.
// No SSH keys, firewall rules or network settings are touched.
const VPN_SCRIPTS = {
  start: 'scripts/start.sh', stop: 'scripts/stop.sh',
  restart: 'scripts/restart.sh', health: 'scripts/health-check.sh'
};
let vpnActionPending = false;
function vpnCoreStatus() {
  const ep = publicEndpoint();
  const sbPid = readPid('sing-box');
  const muxPid = readPid('port-mux');
  return {
    ts: new Date().toISOString(),
    vpn_core: {
      sing_box: processAlive(sbPid), port_mux: processAlive(muxPid),
      control: processAlive(process.pid),
      pids: { sing_box: sbPid || null, port_mux: muxPid || null, control: process.pid }
    },
    public_endpoint: { ...ep, string: publicEndpointString(),
      private_host: isPrivateOrLocalHost(ep.host),
      strict_public: control.require_public_endpoint === true },
    watchdog: processAlive(readPid('watchdog')),
    mode: control.publicTransport,
    tls: control.tls_enabled === true,
    // Lifecycle buttons are development tooling. Production clients should
    // treat the VPN core as remote cloud infrastructure and only observe it.
    dev_controls: vpnDevControlsEnabled()
  };
}
function vpnDevControlsEnabled() {
  return control.dev_controls === true && isPrivateOrLocalHost(publicEndpoint().host);
}
function runVpnScript(action) {
  const script = VPN_SCRIPTS[action];
  if (!script) return Promise.resolve({ ok: false, error: 'invalid_action' });
  return new Promise((resolve) => {
    execFile('bash', [path.join(ROOT, script)], { timeout: 90000, maxBuffer: 64 * 1024 },
      (err, stdout, stderr) => resolve({
        ok: !err,
        action,
        exit_code: err ? (Number(err.code) || 1) : 0,
        output: String(stdout || '').slice(-4000),
        error: err ? String(stderr || err.message).slice(-1000) : ''
      }));
  });
}
app.get('/api/admin/vpn/status', async (req, reply) => {
  if (!guard(req, reply, 'admin')) return;
  return reply.header('Cache-Control', 'no-store').send({ ok: true, ...vpnCoreStatus() });
});
app.get('/api/admin/vpn/health', async (req, reply) => {
  if (!guard(req, reply, 'admin')) return;
  if (!vpnDevControlsEnabled()) return reply.code(404).send({ ok: false, error: 'dev_controls_disabled' });
  if (rateLimited(req, 'vpn_health', 10, 60000)) return reply.code(429).send({ ok: false, error: 'rate_limited' });
  const r = await runVpnScript('health');
  const checks = r.output.split('\n').filter((l) => /^(PASS|FAIL)\s/.test(l)).map((l) => ({ ok: l.startsWith('PASS'), label: l.slice(5).trim() }));
  return reply.header('Cache-Control', 'no-store').code(r.ok ? 200 : 503).send({
    ok: r.ok, checks, failure_count: checks.filter((c) => !c.ok).length,
    output: r.output, error: r.error || null, server_time: new Date().toISOString()
  });
});
app.post('/api/admin/vpn/:action', async (req, reply) => {
  const a = guard(req, reply, 'admin'); if (!a || !csrfOk(req, a)) return reply.code(401).send({ ok: false, error: 'unauthorized' });
  const action = String(req.params.action || '').toLowerCase();
  if (!Object.hasOwn(VPN_SCRIPTS, action) || action === 'health') {
    return reply.code(400).send({ ok: false, error: 'invalid_action' });
  }
  if (!vpnDevControlsEnabled()) return reply.code(404).send({ ok: false, error: 'dev_controls_disabled' });
  if (rateLimited(req, 'vpn_action', 10, 60000)) return reply.code(429).send({ ok: false, error: 'rate_limited' });
  cdb.audit(a.user?.username || 'admin', `vpn_core_${action}`, 'vpn-core', `ip=${clientIp(req)}`);
  // stop/restart kill this very process; acknowledge first, then run the
  // script detached so the browser still receives a response.
  if (action === 'stop' || action === 'restart') {
    if (vpnActionPending) return reply.code(409).send({ ok: false, error: 'vpn_action_in_progress' });
    vpnActionPending = true;
    setTimeout(() => {
      try {
        const child = spawn('bash', [path.join(ROOT, VPN_SCRIPTS[action])], { detached: true, stdio: 'ignore' });
        child.unref();
        child.once('exit', () => { vpnActionPending = false; });
      } catch { vpnActionPending = false; }
    }, 300).unref();
    return reply.send({ ok: true, scheduled: true, action,
      note: 'Lệnh đã được lên lịch; VPN core sẽ ngắt kết nối trong vài giây. Kiểm tra lại bằng /api/admin/vpn/status.' });
  }
  const r = await runVpnScript(action);
  return reply.code(r.ok ? 200 : 500).send({ ok: r.ok, action, ...r });
});

app.get('/api/admin/metrics', async (req, reply) => {
  if (!guard(req, reply, 'admin')) return;
  const users = cdb.listUsers().filter((u) => !u.revoked_at);
  const total = cdb.db.prepare('SELECT COALESCE(SUM(upload_bytes),0) AS up, COALESCE(SUM(download_bytes),0) AS down FROM traffic_usage').get();
  const stats = systemStats();
  return reply.header('Cache-Control', 'no-store').send({
    ok: true,
    ts: new Date().toISOString(),
    process: { pid: process.pid, rss_kb: procRssKb(), fd_count: fdCount(), uptime_s: Math.floor(process.uptime()), cpu_pct: stats.cpu_pct },
    host: { ram_used_kb: stats.ram_used_kb, ram_total_kb: stats.ram_total_kb, disk_free: stats.disk_free, disk_total: stats.disk_total },
    db: { size_bytes: stats.db_size_bytes, integrity: (() => { try { return cdb.db.prepare('PRAGMA quick_check').get(); } catch (e) { return { error: e.message }; } })() },
    ws: wsStats(),
    tls: tlsStatus(),
    traffic: { up: Number(total.up), down: Number(total.down), total: Number(total.up) + Number(total.down) },
    accounts: { friends: users.length, max_friends: envcfg.maxUsers }
  });
});

app.get('/api/admin/ledger', async (req, reply) => {
  if (!guard(req, reply, 'admin')) return;
  return reply.header('Cache-Control', 'no-store').send({ ok: true, ...cdb.ledgerStatus(),
    note: 'Read-only reconciliation of quota counters against traffic_usage. No data is reset or synthesised.' });
});
app.get('/api/admin/report', async (req, reply) => {
  if (!guard(req, reply, 'admin')) return;
  const users = cdb.listUsers().filter((u) => !u.revoked_at);
  const stats = systemStats();
  const tls = tlsStatus();
  const sbPid = readPid('sing-box');
  const api24Cfg = api24.getConfig();
  const researchRuns = cdb.listResearchRuns(30).map((r) => ({
    ts: r.ts, branch: r.branch, target: r.target, kind: r.kind, status: r.status, verdict: r.verdict
  }));
  const report = {
    schema: 'tiktunnel.optimization-report.v1',
    generated_at: new Date().toISOString(),
    product: { name: 'TikTunnl', version: packageVersion },
    uptime_s: Math.floor((Date.now() - startedAt) / 1000),
    runtime: {
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      vpn_mode: control.vpn_mode || 'ws',
      public_endpoint: publicEndpointString(),
      ws_path: control.ws_path,
      web_enabled: control.webEnabled
    },
    tcp_fast_open: tfo.status(control.tfo_mode),
    api24: {
      ...api24Cfg,
      latest: api24.publicSummary(api24.latestRun()),
      bench: api24.publicSummary(api24.latestBench()),
      policy: 'Research-only. Never selected as the VPN outbound; no traffic is forwarded and no application identity is spoofed.'
    },
    accounting: { ...cdb.ledgerStatus(),
      note: 'account = authoritative quota counters, measured = traffic_usage rows. Drift is reported, not rewritten.' },
    health: {
      api: processAlive(process.pid),
      sing_box_process: processAlive(sbPid),
      sing_box_config: (() => { try { return fs.existsSync(path.join(ROOT, 'config', 'sing-box.json')); } catch { return false; } })(),
      db_integrity: (() => { try { return String(cdb.db.prepare('PRAGMA quick_check').get()?.quick_check || '').toLowerCase() === 'ok'; } catch { return false; } })(),
      tls_configured: !!control.tls_enabled,
      tls_valid: !control.tls_enabled || (!!tls.enabled && !tls.error && !tls.expired && tls.key_matches !== false),
      ws_proxy: processAlive(readPid('port-mux'))
    },
    process: { pid: process.pid, rss_kb: procRssKb(), fd_count: fdCount(), uptime_s: Math.floor(process.uptime()), cpu_pct: stats.cpu_pct },
    host: { ram_used_kb: stats.ram_used_kb, ram_total_kb: stats.ram_total_kb, disk_free: stats.disk_free, disk_total: stats.disk_total },
    ws: wsStats(),
    traffic: (() => {
      const total = cdb.db.prepare('SELECT COALESCE(SUM(upload_bytes),0) AS up, COALESCE(SUM(download_bytes),0) AS down FROM traffic_usage').get();
      return { up: Number(total.up), down: Number(total.down), total: Number(total.up) + Number(total.down) };
    })(),
    accounts: { friends: users.length, max_friends: envcfg.maxUsers },
    research_runs: researchRuns,
    notes: [
      'All numbers are measured live from this server; no benchmark result is inferred.',
      'Client OS capability and carrier classification cannot be measured from the server and are not claimed.',
      'API24 is a CDN/API research target only; see TIKTUNNL_OPTIMIZATION_REPORT.md for interpretation.'
    ]
  };
  try {
    const dir = path.join(ROOT, 'reports', 'runtime');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'control-report.json');
    fs.writeFileSync(file, JSON.stringify(report, null, 2) + '\n', { mode: 0o600 });
    fs.chmodSync(file, 0o600);
  } catch {}
  return reply.header('Cache-Control', 'no-store').send({ ok: true, report });
});

const wss = new WebSocketServer({
  noServer: true,
  maxPayload: Number(control.ws_max_payload || 1024 * 1024),
  perMessageDeflate: false,
  clientTracking: false
});
const wsPairs = new Set();
const wsPerUser = new Map();
let wsSeq = 0;
let wsTotalConnections = 0;
let wsHandshakeOk = 0;
let wsHandshakeFailure = 0;
const wsHandshakeSamples = [];
let wsRejected = 0;
const wsRejectReasons = new Map();
const wsCloseReasons = new Map();
const userLastError = new Map();

function rejectReason(reason) {
  wsRejected++;
  wsHandshakeFailure++;
  wsRejectReasons.set(reason, (wsRejectReasons.get(reason) || 0) + 1);
}

function wsStats() {
  let up = 0, down = 0;
  const users = new Map();
  for (const p of wsPairs) {
    up += p.upBytes;
    down += p.downBytes;
    users.set(p.user.id, (users.get(p.user.id) || 0) + 1);
  }
  return {
    active_connections: wsPairs.size,
    total_connections: wsTotalConnections,
    handshake_success: wsHandshakeOk,
    handshake_failure: wsHandshakeFailure,
    handshake_last_ms: wsHandshakeSamples.length ? wsHandshakeSamples[wsHandshakeSamples.length - 1] : null,
    handshake_avg_ms: wsHandshakeSamples.length
      ? +(wsHandshakeSamples.reduce((a, b) => a + b, 0) / wsHandshakeSamples.length).toFixed(2)
      : null,
    rejected: wsRejected,
    reject_reasons: Object.fromEntries(wsRejectReasons),
    close_reasons: Object.fromEntries(wsCloseReasons),
    users: users.size,
    // Gauge of bytes held by currently open pairs. It can shrink when a pair
    // closes — charts must use observed_total_bytes instead.
    bytes: { up, down, total: up + down },
    observed_total_bytes: cdb.trafficTotalsAll(),
    max_connections: Number(control.ws_max_connections || 2000),
    max_connections_per_user: Number(control.ws_max_connections_per_user || 8),
    max_payload: Number(control.ws_max_payload || 1024 * 1024),
    heartbeat_ms: WS_HEARTBEAT_MS,
    idle_timeout_ms: WS_IDLE_MS,
    tcp_keepalive_ms: control.tcpKeepAliveMs
  };
}

function queueLimits() {
  return {
    bytes: Number(control.ws_queue_bytes || 1024 * 1024),
    items: Number(control.ws_queue_limit || 64),
    low: Math.floor(Number(control.ws_queue_bytes || 1024 * 1024) / 2)
  };
}
function stopQueuePump(queue) {
  if (queue.pump) { clearTimeout(queue.pump); queue.pump = null; }
}
function scheduleQueuePump(sock, queue) {
  if (queue.pump || sock.readyState !== WebSocket.OPEN) return;
  queue.pump = setTimeout(() => {
    queue.pump = null;
    if (sock.readyState !== WebSocket.OPEN) return;
    const drained = drainQueue(sock, queue);
    if (!drained) scheduleQueuePump(sock, queue);
  }, 1);
  if (queue.pump?.unref) queue.pump.unref();
}
function queueSend(sock, queue, data) {
  const { bytes: high, items: maxItems } = queueLimits();
  if (sock.readyState === WebSocket.OPEN && queue.items.length === 0) {
    if (sock.bufferedAmount > high) {
      const size = Buffer.isBuffer(data) ? data.length : Buffer.byteLength(String(data));
      if (queue.items.length >= maxItems || queue.bytes + size > high) return false;
      queue.items.push(data);
      queue.bytes += size;
      scheduleQueuePump(sock, queue);
      return true;
    }
    try { sock.send(data, { binary: true }); } catch { return false; }
    return true;
  }
  const size = Buffer.isBuffer(data) ? data.length : Buffer.byteLength(String(data));
  if (queue.items.length >= maxItems || queue.bytes + size > high) return false;
  queue.items.push(data);
  queue.bytes += size;
  scheduleQueuePump(sock, queue);
  return true;
}
function drainQueue(sock, queue) {
  const { high } = queueLimits();
  while (queue.items.length && sock.readyState === WebSocket.OPEN) {
    const data = queue.items.shift();
    queue.bytes -= Buffer.isBuffer(data) ? data.length : Buffer.byteLength(String(data));
    try { sock.send(data, { binary: true }); } catch { return false; }
    if (sock.bufferedAmount > high) break;
  }
  return queue.items.length === 0;
}

// A burst on one leg must not kill the tunnel. Hold the frame, pause the
// source socket, and replay in order once the destination queue drains.
function holdFrame(pair, src, queue, data, side) {
  if (src.readyState !== WebSocket.OPEN) { closePair(pair, 1006, `${side}_closed`); return; }
  pair.heldFrames = pair.heldFrames || [];
  pair.heldBytes = pair.heldBytes || 0;
  const size = Buffer.isBuffer(data) ? data.length : Buffer.byteLength(String(data));
  if (pair.heldBytes + size > 8 * queueLimits().bytes) {
    closePair(pair, 1013, `${side}_backpressure_overflow`);
    return;
  }
  pair.heldFrames.push({ src, queue, data });
  pair.heldBytes += size;
  const sock = src._socket;
  if (sock && sock.pause && !sock.isPaused()) sock.pause();
  if (pair.bpTimer) return;
  pair.bpTimer = setInterval(() => {
    if (pair.closed) { clearInterval(pair.bpTimer); pair.bpTimer = null; return; }
    const low = queueLimits().low;
    if (pair.heldFrames.some((h) => h.queue.bytes > low)) return;
    const held = pair.heldFrames.splice(0);
    for (const h of held) {
      if (!queueSend(h.src, h.queue, h.data)) { pair.heldFrames.unshift(h); break; }
      pair.heldBytes -= Buffer.isBuffer(h.data) ? h.data.length : Buffer.byteLength(String(h.data));
    }
    if (pair.heldFrames.length) return;
    clearInterval(pair.bpTimer); pair.bpTimer = null;
    const s = held[0]?.src?._socket;
    if (s && s.resume && !s.destroyed) s.resume();
  }, 10);
  if (pair.bpTimer.unref) pair.bpTimer.unref();
}

function flushPair(pair, final = false) {
  if (!pair || pair.closed && !final) return;
  const du = pair.upBytes - pair.countedUp;
  const dd = pair.downBytes - pair.countedDown;
  // Attribute traffic to the time the bytes flowed, not to the flush tick.
  const iso = pair.lastTrafficAt ? new Date(pair.lastTrafficAt).toISOString() : cdb.now();
  if (du > 0 || dd > 0) {
    try {
      cdb.recordTraffic(pair.user.id, du, dd, 'ws-proxy', iso);
      pair.countedUp = pair.upBytes;
      pair.countedDown = pair.downBytes;
    } catch (e) {
      process.stderr.write(`ws traffic flush failed: ${e.message}\n`);
    }
    if (pair.deviceId) {
      try {
        cdb.addDeviceTraffic(pair.deviceId, du, dd, iso);
        deviceLastTraffic.set(pair.deviceId, Date.now());
      } catch {}
    }
  }
  if (pair.sid) {
    try {
      cdb.db.prepare('UPDATE connection_sessions SET upload_bytes=?, download_bytes=?, last_traffic_at=? WHERE id=?')
        .run(pair.upBytes, pair.downBytes, iso, pair.sid);
    } catch {}
  }
}

function closePair(pair, code = 1000, reason = 'normal') {
  if (!pair || pair.closed) return;
  wsCloseReasons.set(`${code}:${reason}`, (wsCloseReasons.get(`${code}:${reason}`) || 0) + 1);
  if (code !== 1000 && pair.user?.id) {
    userLastError.set(pair.user.id, { reason, code, at: Date.now() });
  }
  pair.closed = true;
  if (pair.flushTimer) clearTimeout(pair.flushTimer);
  pair.flushTimer = null;
  if (pair.bpTimer) clearInterval(pair.bpTimer);
  pair.bpTimer = null;
  pair.heldFrames = [];
  pair.heldBytes = 0;
  stopQueuePump(pair.clientQueue);
  stopQueuePump(pair.upQueue);
  try { flushPair(pair, true); } catch {}
  try {
    cdb.db.prepare('UPDATE connection_sessions SET ts_end=?, upload_bytes=?, download_bytes=?, status=? WHERE id=?')
      .run(cdb.now(), pair.upBytes, pair.downBytes, code === 1000 ? 'closed' : `closed_${code}`, pair.sid);
  } catch {}
  const set = activeWs.get(pair.user.id);
  if (set) {
    set.delete(pair);
    if (set.size === 0) activeWs.delete(pair.user.id);
  }
  wsPairs.delete(pair);
  const n = (wsPerUser.get(pair.user.id) || 1) - 1;
  if (n > 0) wsPerUser.set(pair.user.id, n); else wsPerUser.delete(pair.user.id);
  bumpLiveTraffic(pair.user.id, -pair.upBytes, -pair.downBytes);
  if (!activeWs.has(pair.user.id)) {
    liveTraffic.delete(pair.user.id);
    lastTrafficSeen.delete(pair.user.id);
    speedPrev.delete(pair.user.id);
    liveRateCache.delete(pair.user.id);
  }
  try { pair.client.close(code, String(reason).slice(0, 120)); } catch {}
  try { pair.upstream.close(code, String(reason).slice(0, 120)); } catch {}
  setTimeout(() => {
    try { if (pair.client.readyState !== WebSocket.CLOSED) pair.client.terminate(); } catch {}
    try { if (pair.upstream.readyState !== WebSocket.CLOSED) pair.upstream.terminate(); } catch {}
  }, 1000).unref();
}

function closeUserConnections(userId, reason = 'account_disabled') {
  const set = activeWs.get(userId);
  if (!set) return;
  for (const pair of [...set]) closePair(pair, 1008, reason);
}
function closeAllWs(reason = 'server_shutdown') {
  for (const pair of [...wsPairs]) closePair(pair, 1001, reason);
}

const WS_HEARTBEAT_MS = Math.max(1000, Number(control.ws_heartbeat_ms) || 20000);
// Never let a misconfigured idle timeout kill a healthy connection before it
// has had a chance to answer two heartbeats.
const WS_IDLE_MS = Math.max(WS_HEARTBEAT_MS * 3, Number(control.ws_idle_timeout_ms) || 120000);
const wsHeartbeat = setInterval(() => {
  const now = Date.now();
  for (const pair of [...wsPairs]) {
    if (pair.closed) continue;
    if (now - pair.lastActivity > WS_IDLE_MS) {
      closePair(pair, 1001, 'idle_timeout');
      continue;
    }
    // Real traffic on EITHER leg proves the tunnel is alive, even when one
    // side never answers WS control frames (common on iOS).
    if (now - (pair.lastLiveness || 0) <= WS_HEARTBEAT_MS * 1.5) {
      pair.clientMisses = 0;
      pair.upMisses = 0;
    } else {
      pair.clientMisses = pair.alive ? 0 : (pair.clientMisses || 0) + 1;
      pair.upMisses = pair.upAlive ? 0 : (pair.upMisses || 0) + 1;
      if (pair.clientMisses > 2 || pair.upMisses > 2) {
        closePair(pair, 1001, 'heartbeat_timeout');
        continue;
      }
    }
    pair.alive = false;
    pair.upAlive = false;
    // Always probe an OPEN leg, including one whose previous pong is missing:
    // these client->server frames refresh the NAT binding.
    try { if (pair.client.readyState === WebSocket.OPEN) pair.client.ping(); } catch {}
    try { if (pair.upstream.readyState === WebSocket.OPEN) pair.upstream.ping(); } catch {}
  }
}, WS_HEARTBEAT_MS);
wsHeartbeat.unref();

function bumpLiveTraffic(userId, up, down) {
  const cur = liveTraffic.get(userId) || { up: 0, down: 0 };
  cur.up += up;
  cur.down += down;
  liveTraffic.set(userId, cur);
  if (up + down > 0) lastTrafficSeen.set(userId, Date.now());
}

// One sampler owns speedPrev and liveRateCache. Previously every endpoint
// calling liveStats() overwrote speedPrev, so rate samples from different
// callers (SSE 1s, poll 2s, app API) stole each other's deltas.
const LIVE_RATE_INTERVAL_MS = 1000;
const liveRateCache = new Map();
function sampleLiveRates() {
  const now = Date.now();
  for (const [id, cur] of liveTraffic) {
    const prev = speedPrev.get(id);
    speedPrev.set(id, { t: now, up: cur.up, down: cur.down });
    if (!prev) continue;
    const dt = (now - prev.t) / 1000;
    if (dt <= 0) continue;
    liveRateCache.set(id, {
      t: now,
      up_bps: Math.max(0, (cur.up - prev.up) / dt),
      down_bps: Math.max(0, (cur.down - prev.down) / dt)
    });
  }
  for (const [id, v] of liveRateCache) if (now - v.t > 10000) liveRateCache.delete(id);
}
const liveRateTimer = setInterval(sampleLiveRates, LIVE_RATE_INTERVAL_MS);
liveRateTimer.unref();

function liveStats(user) {
  const u = cdb.getUser(user?.id) || user;
  let totals, measured, dataAvailable = true;
  try {
    measured = cdb.trafficTotals(u.id);
    // users.used_* is the authoritative quota counter (it is what
    // enforceQuota uses). traffic_usage is the history ledger. They can
    // diverge if rows are removed by tooling, so expose the drift instead of
    // silently presenting a different "used" value on the dashboard.
    const up = Number(u.used_upload || 0);
    const down = Number(u.used_download || 0);
    totals = { up, down, total: up + down, overhead: measured.overhead };
  } catch { dataAvailable = false; totals = { up: 0, down: 0, total: 0, overhead: 0 }; measured = totals; }
  const now = Date.now();
  const sample = liveRateCache.get(u.id);
  const rateAvailable = !!sample && now - sample.t <= 5000;
  const upBps = rateAvailable ? sample.up_bps : 0;
  const downBps = rateAvailable ? sample.down_bps : 0;
  const wsLast = lastTrafficSeen.get(u.id) || 0;
  const dbLast = u.last_seen ? Date.parse(u.last_seen) : 0;
  const lastData = Math.max(wsLast, Number.isFinite(dbLast) ? dbLast : 0);
  const active = lastData > 0 && now - lastData <= 60000;
  const wsOpen = activeWs.has(u.id);
  // Keepalive liveness of the live sockets, independent of payload traffic.
  // Without this an idle-but-healthy tunnel is indistinguishable from a dead
  // one and gets reported as NO_TRAFFIC, which makes clients reconnect for no
  // reason.
  let lastLiveness = 0;
  const pairs = activeWs.get(u.id);
  if (pairs) for (const p of pairs) lastLiveness = Math.max(lastLiveness, Number(p.lastLiveness) || 0);
  return {
    active,
    tunnel_open: wsOpen,
    last_liveness_at: lastLiveness > 0 ? new Date(lastLiveness).toISOString() : null,
    transport_observed: active && !wsOpen ? (control.publicTransport === 'tcp' ? 'tcp' : 'tls') : (wsOpen ? 'ws' : null),
    last_traffic_at: lastData > 0 ? new Date(lastData).toISOString() : null,
    // Bytes per second. liveTraffic is a cumulative counter of all bytes
    // (flushed and unflushed), so its delta alone is the complete live rate.
    // Adding it to cdb.trafficRates() double-counted the same bytes.
    up_bps: Math.round(upBps),
    down_bps: Math.round(downBps),
    total_bps: Math.round(upBps + downBps),
    up_bytes_per_sec: Math.round(upBps),
    down_bytes_per_sec: Math.round(downBps),
    total_bytes_per_sec: Math.round(upBps + downBps),
    rate_window_ms: LIVE_RATE_INTERVAL_MS,
    rate_source: rateAvailable ? 'ws-live-sampler' : 'unavailable',
    rate_available: rateAvailable,
    data_available: dataAvailable,
    ledger_measured_bytes: measured.total,
    ledger_drift_bytes: Math.max(0, totals.total - measured.total),
    live_up_bps: Math.round(upBps),
    live_down_bps: Math.round(downBps),
    used_upload: dataAvailable ? totals.up : null,
    used_download: dataAvailable ? totals.down : null,
    used_bytes: dataAvailable ? totals.total : null,
    remaining_bytes: dataAvailable ? Math.max(0, (u.quota_bytes || 0) - totals.total) : null
  };
}

app.server.on('upgrade', (req, socket, head) => {
  const remote = req.socket?.remoteAddress || '';
  if (rateLimited(req, 'ws_upgrade', 120, 60000)) {
    rejectReason('rate_limited');
    try { socket.destroy(); } catch {}
    return;
  }
  let u;
  try { u = new URL(req.url || '/', 'http://localhost'); } catch {
    rejectReason('bad_url');
    try { socket.destroy(); } catch {}
    return;
  }
  // Accept the legacy /vpn prefix and any configured TIKTUNNEL_WS_PATH so a
  // path override does not silently break every WS client.
  const wsPrefixes = ['/vpn/', `${String(control.ws_path || '/vpn').replace(/\/+$/, '')}/`];
  if (!wsPrefixes.some((p) => u.pathname.startsWith(p))) {
    rejectReason('bad_path');
    try { socket.destroy(); } catch {}
    return;
  }
  const matchedPrefix = wsPrefixes.find((p) => u.pathname.startsWith(p));
  // The token is always the LAST path segment. This keeps the legacy
  // /vpn/<token> form working while allowing a configured wrapper prefix
  // (/vpn/wrapped/vpn/<token>) without breaking authentication.
  let token = u.pathname.slice(matchedPrefix.length);
  if (token.includes('/')) token = token.slice(token.lastIndexOf('/') + 1);
  let deviceId = null;
  const dot = token.lastIndexOf('.');
  if (dot > 0) {
    const candidate = token.slice(dot + 1);
    if (cdb.validDeviceId(candidate)) { token = token.slice(0, dot); deviceId = candidate; }
  }
  const user = cdb.getUserByToken(token);
  if (!user || !accountReady(user)) {
    rejectReason('unauthorized');
    try { socket.destroy(); } catch {}
    return;
  }
  if (wsPairs.size >= Number(control.ws_max_connections || 2000)) {
    rejectReason('server_connection_limit');
    try { socket.destroy(); } catch {}
    return;
  }
  if ((wsPerUser.get(user.id) || 0) >= Number(control.ws_max_connections_per_user || 8)) {
    rejectReason('user_connection_limit');
    try { socket.destroy(); } catch {}
    return;
  }
  if (deviceId) {
    const known = cdb.getDevice(user.id, deviceId);
    cdb.upsertDevice(user.id, deviceId);
    if (!known) cdb.notify({ userId: user.id, role: 'friend', type: 'device',
      title: 'Thiết bị mới đã kết nối VPN', body: `Device ID: ${deviceId}` });
  }
  const handshakeStart = Date.now();
  const handshakeTimer = setTimeout(() => {
    rejectReason('handshake_timeout');
    try { socket.destroy(); } catch {}
  }, Number(control.ws_handshake_timeout_ms || 10000));
  wss.handleUpgrade(req, socket, head, (ws) => {
    clearTimeout(handshakeTimer);
    wsHandshakeOk++;
    wsHandshakeSamples.push(Date.now() - handshakeStart);
    if (wsHandshakeSamples.length > 100) wsHandshakeSamples.shift();
    let up;
    try {
      up = new WebSocket(`ws://${control.singbox_ws_host}:${control.singbox_ws_port}${control.ws_path}`, {
        perMessageDeflate: false,
        maxPayload: Number(control.ws_max_payload || 1024 * 1024),
        handshakeTimeout: Number(control.ws_handshake_timeout_ms || 10000),
        headers: { 'X-Tiktunnel-User': String(user.id) }
      });
    } catch {
      rejectReason('upstream_error');
      try { ws.close(1011, 'upstream_error'); } catch {}
      return;
    }
    wsTotalConnections++;
    let sid = null;
    try {
      sid = Number(cdb.db.prepare('INSERT INTO connection_sessions (user_id, ts_start, remote, device_id) VALUES (?, ?, ?, ?)')
        .run(user.id, cdb.now(), remote, deviceId).lastInsertRowid);
    } catch {}
    const pair = {
      id: ++wsSeq, client: ws, upstream: up, user, deviceId, sid,
      upBytes: 0, downBytes: 0, countedUp: 0, countedDown: 0,
      alive: true, upAlive: true, closed: false, clientMisses: 0, upMisses: 0,
      lastActivity: Date.now(), lastLiveness: Date.now(),
      lastFlush: Date.now(), lastTrafficAt: 0,
      clientQueue: { items: [], bytes: 0 }, upQueue: { items: [], bytes: 0 },
      flushTimer: null, startedAt: Date.now(), remote
    };
    wsPairs.add(pair);
    wsPerUser.set(user.id, (wsPerUser.get(user.id) || 0) + 1);
    if (!activeWs.has(user.id)) activeWs.set(user.id, new Set());
    activeWs.get(user.id).add(pair);
    try {
      ws._socket?.setNoDelay(true); up._socket?.setNoDelay(true);
      // Only the NAT-facing client socket needs keepalive; upstream is loopback.
      ws._socket?.setKeepAlive(true, control.tcpKeepAliveMs);
    } catch {}

    const scheduleFlush = () => {
      if (pair.closed || pair.flushTimer) return;
      pair.flushTimer = setTimeout(() => {
        pair.flushTimer = null;
        if (!pair.closed) flushPair(pair, false);
      }, Number(control.ws_flush_ms || 2000));
      pair.flushTimer.unref();
    };

    ws.on('pong', () => { pair.alive = true; pair.lastLiveness = Date.now(); pair.lastActivity = Date.now(); });
    up.on('pong', () => { pair.upAlive = true; pair.lastLiveness = Date.now(); pair.lastActivity = Date.now(); });
    ws.on('message', (d) => {
      if (pair.closed) return;
      const n = Buffer.isBuffer(d) ? d.length : Buffer.byteLength(String(d));
      pair.upBytes += n;
      // Real traffic is liveness too; some clients do not answer WS pings.
      pair.alive = true;
      pair.lastActivity = Date.now();
      pair.lastLiveness = Date.now();
      pair.lastTrafficAt = Date.now();
      bumpLiveTraffic(user.id, n, 0);
      if (!queueSend(up, pair.clientQueue, d)) { holdFrame(pair, up, pair.clientQueue, d, 'upstream'); }
      scheduleFlush();
    });
    up.on('message', (d) => {
      if (pair.closed) return;
      const n = Buffer.isBuffer(d) ? d.length : Buffer.byteLength(String(d));
      pair.downBytes += n;
      pair.upAlive = true;
      pair.lastActivity = Date.now();
      pair.lastLiveness = Date.now();
      pair.lastTrafficAt = Date.now();
      bumpLiveTraffic(user.id, 0, n);
      if (!queueSend(ws, pair.upQueue, d)) { holdFrame(pair, ws, pair.upQueue, d, 'client'); }
      scheduleFlush();
    });
    up.on('open', () => {
      pair.upAlive = true;
      pair.lastLiveness = Date.now();
      pair.lastActivity = Date.now();
      drainQueue(up, pair.clientQueue);
    });
    ws.on('open', () => { pair.alive = true; pair.lastLiveness = Date.now(); pair.lastActivity = Date.now(); drainQueue(ws, pair.upQueue); });
    ws.on('close', () => closePair(pair, 1000, 'client_closed'));
    up.on('close', () => closePair(pair, 1000, 'upstream_closed'));
    ws.on('error', () => closePair(pair, 1011, 'client_error'));
    up.on('error', () => closePair(pair, 1011, 'upstream_error'));
    ws.on('unexpected-response', () => closePair(pair, 1011, 'unexpected_response'));
  });
});

// A process restart can orphan connection_sessions with ts_end=NULL. Left
// alone they inflate open_connections forever and hide real outages.
function reconcileSessions() {
  const live = new Set([...wsPairs].map((p) => p.sid));
  const cutoff = Date.now() - 10 * 60 * 1000;
  let fixed = 0;
  for (const row of cdb.db.prepare('SELECT id, ts_start FROM connection_sessions WHERE ts_end IS NULL').all()) {
    if (live.has(row.id) || Date.parse(row.ts_start) >= cutoff) continue;
    try {
      cdb.db.prepare('UPDATE connection_sessions SET ts_end=?, status=? WHERE id=?')
        .run(cdb.now(), 'reconciled_stale', row.id);
      fixed++;
    } catch {}
  }
  if (fixed) cdb.audit('session-reconciler', 'stale_sessions_closed', 'system', `count=${fixed}`);
}

function enforceQuota() {
  for (const u of cdb.listUsers()) {
    if (u.revoked_at) continue;
    const used = u.used_upload + u.used_download;
    const over = u.quota_bytes > 0 && used >= u.quota_bytes;
    if (over && (!u.exhausted || u.enabled)) {
      const fresh = !u.exhausted;
      cdb.setUserState(u.id, { exhausted: 1, enabled: 0 }, 'quota-worker');
      if (fresh) {
        cdb.db.prepare('INSERT INTO quota_history (user_id, ts, action, delta_bytes, quota_before, quota_after, actor, note) VALUES (?, ?, ?, 0, ?, ?, ?, ?)')
          .run(u.id, cdb.now(), 'exhausted', u.quota_bytes, u.quota_bytes, 'quota-worker', 'quota reached; VPN access revoked');
        cdb.audit('quota-worker', 'quota_exhausted', u.username, `used=${used} quota=${u.quota_bytes}`);
        cdb.notify({ userId: u.id, role: 'friend', type: 'quota',
          title: 'Đã hết dung lượng', body: 'VPN đã bị tạm ngưng vì đạt hạn mức. Liên hệ admin để cấp thêm.' });
        cdb.notify({ userId: 0, role: 'admin', type: 'quota',
          title: 'Account exhausted', body: `${u.username} reached its quota` });
      }
      closeUserConnections(u.id);
      applyConfig().catch(() => {});
    } else if (u.expires_at && Date.parse(u.expires_at) <= Date.now() && u.enabled) {
      cdb.setUserState(u.id, { enabled: 0 }, 'quota-worker');
      closeUserConnections(u.id);
      applyConfig().catch(() => {});
    }
  }
  reconcileSessions();
  cdb.purgeSessions();
  cdb.purgeApiTokens();
  const t = Date.now();
  for (const [k, v] of loginFailures) if (v.until <= t) loginFailures.delete(k);
  for (const [k, v] of rateBuckets) if (v.reset <= t) rateBuckets.delete(k);
  for (const [k, v] of deviceLastTraffic) if (t - v > 10 * 60 * 1000) deviceLastTraffic.delete(k);
  for (const [k, v] of mfaPending) if (!v || v.expires <= t || v.attempts >= 5) mfaPending.delete(k);
}

async function main() {
  const adminUser = String(envcfg.adminUsername || '').trim();
  const adminPass = String(envcfg.adminPassword || '');
  if (!adminUser || adminPass.length < 8 || /^CHANGE_ME/i.test(adminPass)) {
    process.stderr.write('control failed: set ADMIN_USERNAME and a real ADMIN_PASSWORD (>= 8 chars, not CHANGE_ME) in .env\n');
    process.exit(1);
  }
  try {
    cdb.seedAdminFromEnv(adminUser, bcrypt.hashSync(adminPass, 12));
  } catch (e) {
    process.stderr.write(`control failed: could not seed admin from .env: ${e.message}\n`);
    process.exit(1);
  }
  // The upgrade probe must run AFTER the listener is up: in plain WS mode the
  // public mux forwards the handshake to this app, which is not listening yet.
  await app.listen({ host: control.appHost, port: control.internalPort });
  await refreshWsCapability();
  await refreshInternetState();
  setInterval(() => { refreshInternetState().catch(() => {}); }, 30000).unref();
  if (wsCapability.ok === false) {
    process.stdout.write(`public WS upgrade unavailable (${wsCapability.reason}); client configs will use VMess TCP\n`);
  }
  setTimeout(() => { refreshWsCapability().catch(() => {}); }, 3000).unref();
  setInterval(() => { refreshWsCapability().catch(() => {}); }, 60000).unref();
  process.stdout.write(`tiktunnel-control listening on ${control.appHost}:${control.internalPort} public=${control.appPort} mode=${control.publicTransport}\n`);
  sampleSystemRates();
  sampleLiveRates();
  reconcileSessions();
  setInterval(enforceQuota, Number(control.quota_check_ms || 10000)).unref();
  setInterval(() => {
    const s = systemStats();
    cdb.addMetric({ cpu_pct: s.cpu_pct, ram_used_kb: s.ram_used_kb, ram_total_kb: s.ram_total_kb,
      net_rx_bytes: systemRateCache.net_rx_bps, net_tx_bytes: systemRateCache.net_tx_bps,
      active_vpn: wsPairs.size, api_latency_ms: s.api_latency_ms });
    cdb.purgeNotifications(200);
    cdb.purgeSpeedTests(100);
  }, 60000).unref();
  const shutdown = async () => {
    clearInterval(wsHeartbeat);
    clearInterval(liveRateTimer);
    clearInterval(systemRateTimer);
    try { closeAllWs('server_shutdown'); } catch {}
    for (const close of [...sseClients]) { try { close(); } catch {} }
    await new Promise((r) => setTimeout(r, 150));
    try {
      await Promise.race([
        app.close(),
        new Promise((r) => setTimeout(r, 2000))
      ]);
    } finally { process.exit(0); }
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}
main().catch((e) => { process.stderr.write(`control failed: ${e.message}\n`); process.exit(1); });
