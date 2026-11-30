'use strict';

/*
 * Public port multiplexer.
 *
 * One TCP listener serves:
 *   - TLS (HTTPS + WSS) when a certificate is configured;
 *   - plain HTTP for loopback health checks (and optionally remote, opt-in);
 *   - plain VMess TCP (AEAD alterId=0);
 *   - VMess-over-TLS (TLS is terminated here, decrypted VMess is forwarded to
 *     the loopback sing-box TCP inbound).
 *
 * TLS is never "faked": a missing/expired/mismatched certificate stops the
 * listener instead of silently falling back to plaintext for remote clients.
 */

const net = require('node:net');
const fs = require('node:fs');
const path = require('node:path');
const cdb = require('./db');
const runtime = require('../config/runtime');
const { loadTlsManager } = require('./tls');

const cfg = runtime.control;
const listenHost = cfg.app_host === '0.0.0.0' ? '0.0.0.0' : (cfg.app_host || '0.0.0.0');
const listenPort = Number(cfg.app_port || 23952);
const httpPort = Number(cfg.app_internal_port || 23950);
const vmessPort = Number(cfg.vmess_tcp_port || 23955);
const HTTP_METHOD = /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s/;
const MAX_CONNECTIONS = Number(cfg.mux_max_connections || 4000);
const CLASSIFY_TIMEOUT = Number(cfg.mux_classify_timeout_ms || 5000);
const IDLE_TIMEOUT = Number(cfg.mux_idle_timeout_ms || 0);
const FLUSH_MS = 2000;
const KEEPALIVE_MS = Number(cfg.tcp_keepalive_ms || 20000);
const SOCKET_HWM = Number(cfg.mux_socket_high_water_mark || 64 * 1024);
const STATUS_FILE = path.join(cdb.ROOT, 'logs', 'mux-status.json');

const tlsManager = loadTlsManager(cfg);
const tlsEnabled = !!tlsManager;

let connections = 0;
let active = 0;
let httpCount = 0;
let vmessCount = 0;
let unknownCount = 0;
let tlsCount = 0;
let tlsRejected = 0;
let rejected = 0;
let vmessOpen = 0;
const activeByUser = new Map();
let lastReload = 0;
let shuttingDown = false;
const tlsSamples = [];
let vmessUsers = [];
const pendingFlushes = new Set();

const { userKey, identifyUser, parseVmessHeader, vmessDestination } = require('./vmess-header');

function reloadUsers() {
  lastReload = Date.now();
  try {
    vmessUsers = cdb.db.prepare(`SELECT v.uuid, u.id FROM vpn_clients v
      JOIN users u ON u.id=v.user_id WHERE u.revoked_at IS NULL AND u.enabled=1 AND u.exhausted=0`).all()
      .map((r) => {
        const uuid = String(r.uuid);
        return { id: Number(r.id), uuid, key: userKey(uuid) };
      });
  } catch (e) { process.stderr.write(`port-mux user reload failed: ${e.message}\n`); }
}

function identify(head) {
  const identity = identifyUser(head, vmessUsers);
  if (identity) return identity;
  // Accounts can be created/rotated after the periodic reload; refresh on a
  // miss (throttled so unauthenticated handshake floods cannot hammer SQLite).
  if (Date.now() - lastReload > 250) reloadUsers();
  return identifyUser(head, vmessUsers);
}

reloadUsers();
const userReloadTimer = setInterval(reloadUsers, 5000);
userReloadTimer.unref();

const DEST_LOG = path.join(cdb.ROOT, 'logs', 'destination.log');
function logDestination(userId, dest, via) {
  if (cfg.destination_log_enabled === false || !dest) return;
  const line = `${new Date().toISOString()} user=${userId || '-'} dest=${dest.host}:${dest.port} type=${dest.kind} via=${via}\n`;
  try {
    fs.appendFileSync(DEST_LOG, line, { mode: 0o600 });
    fs.chmodSync(DEST_LOG, 0o600);
  } catch {}
  process.stdout.write(line);
}

function withClientIp(first, ip, extra = '') {
  if (!ip || !first) return first;
  let text = first.toString('latin1').replace(/\r\nX-Tiktunnel-Client-IP:[^\r\n]*/gi, '');
  const at = text.indexOf('\r\n\r\n');
  if (at < 0) return Buffer.from(text, 'latin1');
  text = text.slice(0, at) + `\r\nX-Tiktunnel-Client-IP: ${ip}` + extra + text.slice(at);
  return Buffer.from(text, 'latin1');
}

function classify(head) {
  if (HTTP_METHOD.test(head.toString('latin1', 0, Math.min(head.length, 16)))) {
    if (!head.includes('\r\n\r\n')) return null;
    return { kind: 'http', first: head };
  }
  const identity = identify(head);
  if (!identity) return head.length >= 16 ? { kind: 'unknown', first: head } : null;
  // Wait until the whole VMess AEAD header is buffered. Deciding at the auth
  // block left headerBytes=0, so VMess framing was billed as user payload.
  const parsed = parseVmessHeader(head, identity);
  if (!parsed) return null;
  return { kind: 'vmess', first: head, userId: identity.userId, headerBytes: parsed.headerBytes,
    destination: { host: parsed.host, port: parsed.port, kind: parsed.kind } };
}

function pipe(client, decision, meta = {}) {
  const { kind, userId, headerBytes = 0 } = decision;
  const tlsExtra = meta.tls
    ? `\r\nX-Forwarded-Proto: https\r\nX-Tiktunnel-TLS: 1\r\nX-Tiktunnel-SNI: ${meta.servername || ''}`
    : '';
  const first = kind === 'http'
    ? withClientIp(decision.first, client.remoteAddress, tlsExtra)
    : decision.first;
  const targetPort = kind === 'http' ? httpPort : vmessPort;
  if (kind === 'vmess' && userId) {
    logDestination(userId, decision.destination, meta.tls ? 'vmess-tls' : 'vmess-tcp');
    // Real, in-process connection evidence. Traffic alone cannot prove that
    // a tunnel exists; the health API needs the actual socket lifecycle.
    vmessOpen++;
    activeByUser.set(userId, (activeByUser.get(userId) || 0) + 1);
    let closed = false;
    const release = () => {
      if (closed) return;
      closed = true;
      vmessOpen = Math.max(0, vmessOpen - 1);
      const n = (activeByUser.get(userId) || 1) - 1;
      if (n > 0) activeByUser.set(userId, n); else activeByUser.delete(userId);
      writeStatus();
    };
    client.once('close', release);
    client.once('error', release);
    writeStatus();
  }
  let stats = null;
  if (userId && first && first.length > headerBytes) {
    const initialUp = first.length - headerBytes;
    stats = { up: initialUp, down: 0, flushedUp: 0, flushedDown: 0, overhead: headerBytes,
      flushedOverhead: 0, flushed: false, lastTrafficAt: 0 };
  }
  const flush = () => {
    if (!stats || stats.flushed) return;
    const du = stats.up - stats.flushedUp;
    const dd = stats.down - stats.flushedDown;
    const dov = stats.overhead - stats.flushedOverhead;
    if (du > 0 || dd > 0 || dov > 0) {
      try {
        const ts = stats.lastTrafficAt ? new Date(stats.lastTrafficAt).toISOString() : undefined;
        cdb.recordTraffic(userId, du, dd, meta.tls ? 'vmess-tls-mux' : 'vmess-tcp-mux', ts, dov);
        stats.flushedUp = stats.up;
        stats.flushedDown = stats.down;
        stats.flushedOverhead = stats.overhead;
      } catch (e) {
        process.stderr.write(`traffic flush failed: ${e.message}\n`);
      }
    }
  };
  const flushTimer = stats ? setInterval(flush, FLUSH_MS) : null;
  if (flushTimer) flushTimer.unref();
  const finish = () => {
    if (!stats || stats.flushed) return;
    if (flushTimer) clearInterval(flushTimer);
    flush();
    stats.flushed = true;
    pendingFlushes.delete(finish);
  };
  if (stats) {
    pendingFlushes.add(finish);
    client.once('close', finish);
    client.once('error', finish);
  }
  const target = net.connect(targetPort, '127.0.0.1', () => {
    if (first && first.length) target.write(first);
    client.pipe(target);
    target.pipe(client);
    if (stats) client.on('data', (d) => { stats.up += d.length; stats.lastTrafficAt = Date.now(); });
  });
  if (stats) {
    target.on('data', (d) => { stats.down += d.length; stats.lastTrafficAt = Date.now(); });
    target.once('close', finish);
    target.once('error', finish);
  }
  target.setNoDelay(true);
  client.setNoDelay(true);
  target.setKeepAlive(true, KEEPALIVE_MS);
  client.setKeepAlive(true, KEEPALIVE_MS);
  if (IDLE_TIMEOUT > 0) {
    client.setTimeout(IDLE_TIMEOUT, () => { try { client.destroy(); } catch {} });
    target.setTimeout(IDLE_TIMEOUT, () => { try { target.destroy(); } catch {} });
  }
  const done = () => { try { target.destroy(); } catch {} };
  client.once('close', done);
  client.once('error', done);
  const doneClient = () => { try { client.destroy(); } catch {} };
  target.once('close', doneClient);
  target.once('error', doneClient);
  if (kind === 'http') httpCount++;
  else if (kind === 'vmess') vmessCount++;
  else unknownCount++;
}

function handleStream(stream, meta = {}) {
  let head = Buffer.alloc(0);
  let settled = false;
  const timer = setTimeout(() => { try { stream.destroy(); } catch {} }, CLASSIFY_TIMEOUT);
  const cleanup = () => { clearTimeout(timer); };
  const onReadable = () => {
    let chunk;
    while ((chunk = stream.read()) !== null) {
      head = head.length ? Buffer.concat([head, chunk]) : chunk;
      const decision = classify(head);
      if (decision) {
        settled = true;
        stream.removeListener('readable', onReadable);
        cleanup();
        if (decision.kind === 'http' && !meta.tls && tlsEnabled && cfg.tls_redirect_http && !isLoopback(stream.remoteAddress)) {
          const host = cfg.public_https_host || cfg.tls_hostname || 'localhost';
          const port = Number(cfg.public_https_port || cfg.app_port);
          const pathMatch = head.toString('latin1', 0, Math.min(head.length, 8192)).match(/^[A-Z]+\s+(\S+)/);
          const location = `https://${host}${port && port !== 443 ? `:${port}` : ''}${pathMatch ? pathMatch[1] : '/'}`;
          stream.end(`HTTP/1.1 301 Moved Permanently\r\nLocation: ${location}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`);
          return;
        }
        pipe(stream, decision, meta);
        return;
      }
      const cap = HTTP_METHOD.test(head.toString('latin1', 0, Math.min(head.length, 16))) ? 8192 : 1024;
      if (head.length >= cap) {
        settled = true;
        stream.removeListener('readable', onReadable);
        cleanup();
        // Even a header we cannot parse fully must keep its account
        // attribution; otherwise the session forwards traffic with zero
        // billing. An authenticated VMess auth block is enough to identify it.
        const identity = identify(head);
        if (identity) {
          pipe(stream, { kind: 'vmess', first: head, userId: identity.userId, headerBytes: 0,
            destination: vmessDestination(identity, head) }, meta);
        } else {
          pipe(stream, { kind: 'unknown', first: head }, meta);
        }
        return;
      }
    }
  };
  stream.on('readable', onReadable);
  stream.once('close', cleanup);
  stream.once('error', cleanup);
  return { settled: () => settled };
}

function isLoopback(addr) {
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

function startTls(client, head) {
  const started = process.hrtime.bigint();
  const socket = new (require('node:tls').TLSSocket)(client, {
    isServer: true,
    secureContext: tlsManager.context,
    SNICallback: (name, cb) => tlsManager.sniCallback(name, cb),
    ALPNProtocols: ['http/1.1'],
    minVersion: cfg.tls_min_version || 'TLSv1.2',
    maxVersion: cfg.tls_max_version || 'TLSv1.3',
    requestCert: false,
    rejectUnauthorized: false
  });
  socket.pause();
  const handshakeTimer = setTimeout(() => {
    tlsRejected++;
    try { socket.destroy(new Error('tls_handshake_timeout')); } catch {}
  }, Math.max(2000, Number(cfg.ws_handshake_timeout_ms || 10000)));
  socket.once('secure', () => {
    clearTimeout(handshakeTimer);
    const ms = Number(process.hrtime.bigint() - started) / 1e6;
    tlsSamples.push(ms);
    if (tlsSamples.length > 200) tlsSamples.shift();
    const servername = socket.servername || '';
    if (!servername && cfg.tls_require_sni !== false && cfg.tls_allow_no_sni !== true) {
      tlsRejected++;
      socket.destroy();
      return;
    }
    if (!tlsManager.hostnameAllowed(servername)) {
      tlsRejected++;
      socket.destroy();
      return;
    }
    tlsCount++;
    socket.resume();
    handleStream(socket, { tls: true, servername, handshake_ms: ms });
  });
  socket.once('error', () => { clearTimeout(handshakeTimer); tlsRejected++; });
  socket.once('close', () => clearTimeout(handshakeTimer));
  return socket;
}

const server = net.createServer({ pauseOnConnect: true, highWaterMark: SOCKET_HWM }, (client) => {
  if (shuttingDown || connections >= MAX_CONNECTIONS) { rejected++; client.destroy(); return; }
  connections++;
  active++;
  const cleanup = () => {
    if (client._tiktunnelCleaned) return;
    client._tiktunnelCleaned = true;
    connections = Math.max(0, connections - 1);
    active = Math.max(0, active - 1);
  };
  client.once('close', cleanup);
  client.once('error', cleanup);
  const timer = setTimeout(() => client.destroy(), CLASSIFY_TIMEOUT);
  let head = Buffer.alloc(0);
  const onReadable = () => {
    let chunk;
    while ((chunk = client.read()) !== null) {
      head = head.length ? Buffer.concat([head, chunk]) : chunk;
      if (head.length >= 1) {
        client.removeListener('readable', onReadable);
        clearTimeout(timer);
        if (head[0] === 0x16) {
          if (!tlsEnabled) { client.destroy(); return; }
          client.unshift(head);
          startTls(client, head);
          return;
        }
        if (tlsEnabled) {
          const remote = client.remoteAddress;
          const allowPlain = cfg.tls_allow_plain === true || isLoopback(remote);
          if (!allowPlain) { tlsRejected++; client.destroy(); return; }
        }
        handleStream(client, { tls: false });
        client.unshift(head);
        return;
      }
    }
  };
  client.on('readable', onReadable);
});

let listenRetries = 0;
server.on('error', (e) => {
  if (e.code === 'EADDRINUSE' && listenRetries < 6 && !shuttingDown) {
    listenRetries++;
    process.stderr.write(`port-mux: ${e.message}; retry ${listenRetries}/6 in 5s\n`);
    const retry = setTimeout(() => { if (!shuttingDown) server.listen(listenPort, listenHost, 511); }, 5000);
    retry.unref();
    return;
  }
  process.stderr.write(`port-mux failed: ${e.message}\n`);
  process.exit(1);
});

function statusSnapshot() {
  const samples = tlsSamples.slice();
  const avg = samples.length ? samples.reduce((a, b) => a + b, 0) / samples.length : 0;
  return {
    ts: new Date().toISOString(),
    pid: process.pid,
    listen: `${listenHost}:${listenPort}`,
    tls: tlsEnabled ? {
      enabled: true,
      handshakes: tlsCount,
      rejected: tlsRejected,
      avg_handshake_ms: +avg.toFixed(2),
      p95_handshake_ms: samples.length ? +samples.slice().sort((a, b) => a - b)[Math.floor(samples.length * 0.95)].toFixed(2) : 0,
      cert: tlsManager.status()
    } : { enabled: false },
    connections: { active, total: connections, http: httpCount, vmess: vmessCount,
      vmess_open: vmessOpen, by_user: Object.fromEntries(activeByUser), unknown: unknownCount, rejected },
    limits: { max_connections: MAX_CONNECTIONS, classify_timeout_ms: CLASSIFY_TIMEOUT, idle_timeout_ms: IDLE_TIMEOUT, keepalive_ms: KEEPALIVE_MS }
  };
}

function writeStatus() {
  try {
    fs.mkdirSync(path.dirname(STATUS_FILE), { recursive: true });
    const tmp = STATUS_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(statusSnapshot(), null, 2) + '\n', { mode: 0o600 });
    fs.renameSync(tmp, STATUS_FILE);
    fs.chmodSync(STATUS_FILE, 0o600);
  } catch {}
}
const statusTimer = setInterval(writeStatus, 5000);
statusTimer.unref();
writeStatus();

server.listen(listenPort, listenHost, 511, () => {
  const tlsText = tlsEnabled ? ` tls=on(${cfg.tls_hostname || cfg.tls_hostnames.join(',') || 'sni-check'})` : ' tls=off';
  process.stdout.write(`tiktunnel-port-mux listening on ${listenHost}:${listenPort} http=${httpPort} vmess=${vmessPort}${tlsText}\n`);
  if (tlsEnabled) process.stdout.write(`tls certificate valid until ${tlsManager.info.valid_to}\n`);
});

function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  clearInterval(statusTimer);
  clearInterval(userReloadTimer);
  for (const finish of [...pendingFlushes]) { try { finish(); } catch {} }
  if (tlsManager) tlsManager.close();
  writeStatus();
  const force = setTimeout(() => process.exit(0), 5000);
  force.unref();
  server.close(() => process.exit(0));
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
process.on('SIGHUP', () => {
  if (tlsManager) {
    const info = tlsManager.reload();
    if (info && !tlsManager.error) process.stdout.write(`tls certificate reloaded via SIGHUP (expires ${info.valid_to})\n`);
  }
});

process.on('message', (msg) => {
  if (msg && msg.type === 'stats' && process.send) {
    process.send({ ...statusSnapshot(), tlsSamples: undefined });
  }
});
