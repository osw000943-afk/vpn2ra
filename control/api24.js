'use strict';

/*
 * API24 Research Profile.
 *
 * This module only measures what the named hostname actually does on the wire:
 * DNS, TCP reachability, TLS/ALPN, HTTP/1.1, HTTP/2 and a WebSocket upgrade
 * request. It never treats the hostname as a VPN relay, never forwards user
 * traffic to it, and never spoofs another application's identity.
 *
 * A VMess/VLESS client profile needs four independent values:
 *   server_address  = the IP/hostname the TCP connection is made to
 *   HTTP Host       = the Host header sent after the connection is established
 *   TLS SNI         = the name sent in the TLS ClientHello
 *   WebSocket path  = the HTTP path requested during the upgrade
 * The DNS destination is whatever the resolver returns for server_address.
 * This module reports all of them separately so they cannot be conflated.
 */

const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const dns = require('node:dns');
const tls = require('node:tls');
const http2 = require('node:http2');
const crypto = require('node:crypto');
const cdb = require('./db');
const runtime = require('../config/runtime');

const BRANCH = 'api24';
const DEFAULT_CONFIG = {
  enabled: runtime.control.api24_enabled === true,
  host: runtime.control.api24_host || 'api24-normal-alisg.tiktokv.com',
  port: Number(runtime.control.api24_port || 443),
  timeout_ms: Number(runtime.control.api24_timeout_ms || 8000)
};

function withTimeout(promise, ms, label) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${label}_timeout`)), ms);
      if (timer.unref) timer.unref();
    })
  ]).finally(() => clearTimeout(timer));
}

function validHost(host) {
  if (typeof host !== 'string') return false;
  const h = host.trim().toLowerCase();
  if (h.length < 1 || h.length > 253) return false;
  if (h.includes('/') || h.includes(':') || h.includes('@') || h.includes(' ')) return false;
  return /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(h) || net.isIP(h) !== 0;
}

function normalizeConfig(raw, base = DEFAULT_CONFIG) {
  const cfg = { ...base, ...(raw || {}) };
  return {
    enabled: cfg.enabled === true,
    host: validHost(cfg.host) ? String(cfg.host).trim().toLowerCase() : base.host,
    port: Number.isFinite(Number(cfg.port)) && Number(cfg.port) > 0 && Number(cfg.port) < 65536 ? Number(cfg.port) : base.port,
    timeout_ms: Number.isFinite(Number(cfg.timeout_ms)) && Number(cfg.timeout_ms) >= 1000 && Number(cfg.timeout_ms) <= 30000
      ? Number(cfg.timeout_ms) : base.timeout_ms
  };
}

function getConfig() {
  let stored = null;
  try {
    const raw = cdb.getSetting('api24_config', null);
    if (raw) stored = JSON.parse(raw);
  } catch {}
  return normalizeConfig(stored);
}

function setConfig(patch = {}) {
  const cur = getConfig();
  const next = normalizeConfig({
    ...cur,
    ...(patch.enabled !== undefined ? { enabled: patch.enabled === true } : {}),
    ...(patch.host !== undefined ? { host: patch.host } : {}),
    ...(patch.port !== undefined ? { port: patch.port } : {}),
    ...(patch.timeout_ms !== undefined ? { timeout_ms: patch.timeout_ms } : {})
  }, cur);
  cdb.setSetting('api24_config', JSON.stringify(next));
  cdb.audit('admin', 'api24_config_updated', next.host, `enabled=${next.enabled} port=${next.port}`);
  return next;
}

function latestRun() {
  try {
    const row = cdb.db.prepare("SELECT * FROM research_runs WHERE branch=? ORDER BY id DESC LIMIT 1").get(BRANCH);
    if (!row) return null;
    let detail = null;
    try { detail = JSON.parse(row.detail); } catch {}
    return {
      id: row.id,
      ts: row.ts,
      target: row.target,
      status: row.status,
      verdict: row.verdict,
      detail
    };
  } catch {
    return null;
  }
}

function dnsLookup(host, timeoutMs) {
  const run = (fn) => withTimeout(fn(), timeoutMs, 'dns')
    .then((v) => ({ ok: true, value: v }))
    .catch((e) => ({ ok: false, error: e.code || e.message }));
  return Promise.all([
    run(() => dns.promises.resolve4(host)),
    run(() => dns.promises.resolve6(host)),
    run(() => dns.promises.resolveCname(host))
  ]).then(([a, aaaa, cname]) => ({
    a: a.ok ? a.value : [],
    aaaa: aaaa.ok ? aaaa.value : [],
    cname: cname.ok ? cname.value : [],
    errors: {
      a: a.ok ? null : a.error,
      aaaa: aaaa.ok ? null : aaaa.error,
      cname: cname.ok ? null : cname.error
    }
  }));
}

function tcpProbe(host, port, timeoutMs) {
  return new Promise((resolve) => {
    const t = process.hrtime.bigint();
    const s = net.connect(port, host);
    let settled = false;
    const finish = (ok, error) => {
      if (settled) return;
      settled = true;
      try { s.destroy(); } catch {}
      resolve({ ok, port, ms: ok ? +(Number(process.hrtime.bigint() - t) / 1e6).toFixed(2) : null, error: error || null });
    };
    s.setTimeout(timeoutMs);
    s.once('connect', () => finish(true));
    s.once('timeout', () => finish(false, 'tcp_timeout'));
    s.once('error', (e) => finish(false, e.code || e.message));
  });
}

function asnLookup(ip, timeoutMs) {
  if (net.isIP(ip) !== 4) return Promise.resolve({ ip, asn: null, note: 'IPv6 ASN lookup skipped' });
  const name = `${ip.split('.').reverse().join('.')}.origin.asn.cymru.com`;
  return withTimeout(dns.promises.resolveTxt(name), timeoutMs, 'asn')
    .then((rows) => {
      const text = rows.map((r) => r.join('')).join(' ');
      const first = text.split('\n')[0] || '';
      const [asn, prefix, country, registry, allocated] = first.split('|').map((x) => x.trim());
      return { ip, asn: asn || null, prefix: prefix || null, country: country || null, registry: registry || null, allocated: allocated || null };
    })
    .catch((e) => ({ ip, asn: null, error: e.code || e.message }));
}

function tlsHandshake(host, port, timeoutMs) {
  return new Promise((resolve) => {
    const t = process.hrtime.bigint();
    const raw = net.connect(port, host);
    let settled = false;
    let socket;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      try { socket?.destroy(); } catch {}
      try { raw.destroy(); } catch {}
      resolve(value);
    };
    const timer = setTimeout(() => finish({ ok: false, error: 'tls_timeout' }), timeoutMs);
    raw.setTimeout(timeoutMs);
    raw.once('timeout', () => finish({ ok: false, error: 'tcp_timeout' }));
    raw.once('error', (e) => finish({ ok: false, error: e.code || e.message }));
    raw.once('connect', () => {
      socket = tls.connect({
        socket: raw,
        servername: host,
        ALPNProtocols: ['h2', 'http/1.1'],
        rejectUnauthorized: true
      }, () => {
        clearTimeout(timer);
        const cert = socket.getPeerCertificate() || {};
        finish({
          ok: true,
          ms: +(Number(process.hrtime.bigint() - t) / 1e6).toFixed(2),
          protocol: socket.getProtocol(),
          alpn: socket.alpnProtocol || null,
          authorized: socket.authorized === true,
          authorization_error: socket.authorizationError || null,
          cert: {
            subject: cert.subject || null,
            issuer: cert.issuer || null,
            san: cert.subjectaltname || '',
            valid_from: cert.valid_from || '',
            valid_to: cert.valid_to || '',
            fingerprint256: cert.fingerprint256 || ''
          }
        });
      });
      socket.setTimeout(timeoutMs);
      socket.once('timeout', () => finish({ ok: false, error: 'tls_timeout' }));
      socket.once('error', (e) => finish({ ok: false, error: e.code || e.message }));
    });
  });
}

function parseHttpHead(buf) {
  const head = buf.toString('latin1');
  const end = head.indexOf('\r\n\r\n');
  const lines = (end >= 0 ? head.slice(0, end) : head).split('\r\n');
  const m = (lines[0] || '').match(/^HTTP\/(\d(?:\.\d)?)\s+(\d{3})/);
  const headers = {};
  for (const line of lines.slice(1)) {
    const i = line.indexOf(':');
    if (i > 0) headers[line.slice(0, i).trim().toLowerCase()] = line.slice(i + 1).trim();
  }
  return { http_version: m ? m[1] : null, status: m ? Number(m[2]) : 0, headers };
}

function http1Probe(host, port, requestPath, timeoutMs) {
  return new Promise((resolve) => {
    const t = process.hrtime.bigint();
    const raw = net.connect(port, host);
    let socket;
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      try { socket?.destroy(); } catch {}
      try { raw.destroy(); } catch {}
      resolve(value);
    };
    const timer = setTimeout(() => finish({ ok: false, error: 'http_timeout' }), timeoutMs);
    raw.setTimeout(timeoutMs);
    raw.once('timeout', () => finish({ ok: false, error: 'tcp_timeout' }));
    raw.once('error', (e) => finish({ ok: false, error: e.code || e.message }));
    raw.once('connect', () => {
      socket = tls.connect({ socket: raw, servername: host, ALPNProtocols: ['http/1.1'], rejectUnauthorized: true }, () => {
        socket.write(`HEAD ${requestPath} HTTP/1.1\r\nHost: ${host}\r\nUser-Agent: tiktunnel-api24-research/1.0\r\nAccept: */*\r\nConnection: close\r\n\r\n`);
      });
      socket.setTimeout(timeoutMs);
      socket.once('timeout', () => finish({ ok: false, error: 'http_timeout' }));
      socket.once('error', (e) => finish({ ok: false, error: e.code || e.message }));
      let buf = Buffer.alloc(0);
      socket.on('data', (d) => {
        buf = Buffer.concat([buf, d]);
        if (buf.includes('\r\n\r\n') || buf.length > 16384) {
          clearTimeout(timer);
          const parsed = parseHttpHead(buf);
          finish({
            ok: true,
            ms: +(Number(process.hrtime.bigint() - t) / 1e6).toFixed(2),
            path: requestPath,
            http_version: parsed.http_version,
            status: parsed.status,
            server: parsed.headers.server || null,
            cf_ray: parsed.headers['cf-ray'] || null,
            content_type: parsed.headers['content-type'] || null,
            alt_svc: parsed.headers['alt-svc'] || null
          });
        }
      });
      socket.once('end', () => {
        clearTimeout(timer);
        const parsed = parseHttpHead(buf);
        finish({ ok: true, ms: +(Number(process.hrtime.bigint() - t) / 1e6).toFixed(2), path: requestPath, http_version: parsed.http_version, status: parsed.status, server: parsed.headers.server || null, cf_ray: parsed.headers['cf-ray'] || null });
      });
    });
  });
}

function http2Probe(host, port, requestPath, timeoutMs) {
  return new Promise((resolve) => {
    const t = process.hrtime.bigint();
    let client;
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      try { client?.close(); } catch {}
      resolve(value);
    };
    const timer = setTimeout(() => finish({ ok: false, error: 'http2_timeout' }), timeoutMs);
    try {
      client = http2.connect(`https://${host}:${port}`, { servername: host, ALPNProtocols: ['h2'] });
    } catch (e) {
      clearTimeout(timer);
      return finish({ ok: false, error: e.code || e.message });
    }
    client.once('error', (e) => { clearTimeout(timer); finish({ ok: false, error: e.code || e.message }); });
    client.once('connect', () => {
      let req;
      try {
        req = client.request({ ':method': 'HEAD', ':path': requestPath, ':authority': host, 'user-agent': 'tiktunnel-api24-research/1.0' });
      } catch (e) {
        clearTimeout(timer);
        return finish({ ok: false, error: e.code || e.message });
      }
      req.once('response', (headers) => {
        clearTimeout(timer);
        finish({
          ok: true,
          ms: +(Number(process.hrtime.bigint() - t) / 1e6).toFixed(2),
          path: requestPath,
          status: Number(headers[':status']) || 0,
          server: headers.server || null,
          cf_ray: headers['cf-ray'] || null,
          content_type: headers['content-type'] || null,
          alt_svc: headers['alt-svc'] || null
        });
        try { req.close(); } catch {}
      });
      req.once('error', (e) => { clearTimeout(timer); finish({ ok: false, error: e.code || e.message }); });
      req.end();
    });
  });
}

function wsProbe(host, port, requestPath, timeoutMs) {
  return new Promise((resolve) => {
    const t = process.hrtime.bigint();
    const key = crypto.randomBytes(16).toString('base64');
    const raw = net.connect(port, host);
    let socket;
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      try { socket?.destroy(); } catch {}
      try { raw.destroy(); } catch {}
      resolve(value);
    };
    const timer = setTimeout(() => finish({ ok: false, error: 'ws_timeout' }), timeoutMs);
    raw.setTimeout(timeoutMs);
    raw.once('timeout', () => finish({ ok: false, error: 'tcp_timeout' }));
    raw.once('error', (e) => finish({ ok: false, error: e.code || e.message }));
    raw.once('connect', () => {
      socket = tls.connect({ socket: raw, servername: host, ALPNProtocols: ['http/1.1'], rejectUnauthorized: true }, () => {
        socket.write(`GET ${requestPath} HTTP/1.1\r\nHost: ${host}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\nUser-Agent: tiktunnel-api24-research/1.0\r\n\r\n`);
      });
      socket.setTimeout(timeoutMs);
      socket.once('timeout', () => finish({ ok: false, error: 'ws_timeout' }));
      socket.once('error', (e) => finish({ ok: false, error: e.code || e.message }));
      let buf = Buffer.alloc(0);
      socket.on('data', (d) => {
        buf = Buffer.concat([buf, d]);
        if (buf.includes('\r\n\r\n') || buf.length > 16384) {
          clearTimeout(timer);
          const parsed = parseHttpHead(buf);
          finish({
            ok: true,
            ms: +(Number(process.hrtime.bigint() - t) / 1e6).toFixed(2),
            path: requestPath,
            status: parsed.status,
            upgraded: parsed.status === 101,
            server: parsed.headers.server || null,
            cf_ray: parsed.headers['cf-ray'] || null
          });
        }
      });
    });
  });
}

async function research(config = getConfig()) {
  const started = Date.now();
  const host = config.host;
  const port = config.port;
  const timeout = config.timeout_ms;
  const dnsResult = await dnsLookup(host, timeout);
  const asn = await Promise.all(dnsResult.a.slice(0, 4).map((ip) => asnLookup(ip, timeout)));
  const [tcp80, tcp443] = await Promise.all([
    tcpProbe(host, 80, timeout),
    tcpProbe(host, port, timeout)
  ]);
  const [tlsResult, http1, http2Result, wsRoot, wsVpn] = await Promise.all([
    tlsHandshake(host, port, timeout),
    http1Probe(host, port, '/', timeout),
    http2Probe(host, port, '/', timeout),
    wsProbe(host, port, '/', timeout),
    wsProbe(host, port, '/vpn', timeout)
  ]);

  const asnNumbers = asn.map((a) => a.asn).filter(Boolean);
  const cloudflare = (http1.server || '').toLowerCase().includes('cloudflare')
    || !!http1.cf_ray
    || !!http2Result.cf_ray
    || asnNumbers.includes('13335')
    || dnsResult.cname.some((c) => /cloudflare/i.test(c));
  const wsAccepted = wsRoot.upgraded || wsVpn.upgraded;
  const role = cloudflare ? 'cloudflare_cdn_edge' : 'unclassified_remote_host';
  const verdict = wsAccepted
    ? 'WEBSOCKET_UPGRADE_ACCEPTED_RESEARCH_ONLY'
    : 'CDN_EDGE_NO_WEBSOCKET_RELAY';

  const interpretation = {
    server_address: host,
    http_host_header: host,
    tls_sni: host,
    websocket_path_probed: ['/', '/vpn'],
    dns_destination: {
      a: dnsResult.a,
      aaaa: dnsResult.aaaa,
      cname: dnsResult.cname
    },
    asn,
    role,
    vpn_relay_capability: wsAccepted
      ? 'A WebSocket upgrade was accepted. That proves an HTTP upgrade, not that arbitrary VPN payloads are forwarded or permitted.'
      : 'No WebSocket upgrade was accepted. This hostname is not a generic VPN relay; it is a CDN/API edge for TikTok.',
    policy: 'No application-identity spoofing, no traffic faking, no carrier billing evasion. Only the target hostname is probed.'
  };

  const result = {
    branch: BRANCH,
    measured_at: new Date().toISOString(),
    duration_ms: Date.now() - started,
    config,
    dns: dnsResult,
    tcp: { port_80: tcp80, [port]: tcp443 },
    tls: tlsResult,
    http1,
    http2: http2Result,
    websocket: { root: wsRoot, vpn_path: wsVpn },
    classification: { cloudflare, role, ws_accepted: wsAccepted, verdict },
    interpretation
  };

  try {
    const dir = path.join(cdb.ROOT, 'reports', 'runtime');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'api24-research.json');
    fs.writeFileSync(file, JSON.stringify(result, null, 2) + '\n', { mode: 0o600 });
    fs.chmodSync(file, 0o600);
  } catch (e) {
    result.report_write_error = e.message;
  }
  return result;
}

function stats(values) {
  const v = values.filter((x) => Number.isFinite(x) && x >= 0).sort((a, b) => a - b);
  if (!v.length) return { samples: 0, min: null, median: null, avg: null, p90: null, max: null };
  const sum = v.reduce((a, b) => a + b, 0);
  return {
    samples: v.length,
    min: +v[0].toFixed(2),
    median: +v[Math.floor(v.length / 2)].toFixed(2),
    avg: +(sum / v.length).toFixed(2),
    p90: +v[Math.min(v.length - 1, Math.ceil(v.length * 0.9) - 1)].toFixed(2),
    max: +v[v.length - 1].toFixed(2)
  };
}

function errorKind(e) {
  const s = String(e || '').toLowerCase();
  if (/enotfound|eai_again|dns/.test(s)) return 'dns';
  if (/cert|tls|ssl|wrong version|handshake/.test(s)) return 'tls';
  if (/econnrefused|econnreset|etimedout|timeout|tcp_unavailable/.test(s)) return 'tcp';
  if (/http|socket hang up|404/.test(s)) return 'http';
  return 'other';
}

function errorCounts(list) {
  const out = {};
  for (const e of list) { const k = errorKind(e); out[k] = (out[k] || 0) + 1; }
  return out;
}

// Repeated-trial benchmark. Reuses the same bounded, honest probes as
// research(); it does not add a new transport or forward any VPN traffic.
async function benchTarget(config = getConfig(), { trials = 5, requestPath = '/', writeReport = true } = {}) {
  const cfg = normalizeConfig(config);
  const n = Math.max(1, Math.min(10, Math.floor(Number(trials) || 5)));
  const host = cfg.host, port = cfg.port, timeout = cfg.timeout_ms;
  const started = Date.now();
  const dnsMs = [], dnsOk = [], dnsErr = [];
  const tcpMs = [], tcpOk = [], tcpErr = [];
  const tlsMs = [], tlsOk = [], tlsErr = [];
  const httpMs = [], httpOk = [], httpErr = [], statusCodes = {};
  let lastDns = null, lastTls = null;

  for (let i = 0; i < n; i++) {
    const t0 = process.hrtime.bigint();
    try {
      const d = await withTimeout(dnsLookup(host, timeout), timeout, 'dns_lookup');
      dnsMs.push(Number(process.hrtime.bigint() - t0) / 1e6);
      lastDns = d;
      dnsOk.push((d.a?.length || 0) > 0 || (d.aaaa?.length || 0) > 0);
      if (!dnsOk[dnsOk.length - 1]) dnsErr.push('dns_no_answer');
      for (const [k, v] of Object.entries(d.errors || {})) if (v) dnsErr.push(`dns:${k}:${v}`);
    } catch (e) { dnsOk.push(false); dnsErr.push(e.message); }

    const t1 = process.hrtime.bigint();
    const tcp = await tcpProbe(host, port, timeout);
    if (tcp.ok) { tcpMs.push(tcp.ms); tcpOk.push(true); } else { tcpOk.push(false); tcpErr.push(tcp.error || 'tcp_failed'); }

    if (!tcp.ok) { tlsOk.push(false); tlsErr.push('tcp_unavailable'); httpOk.push(false); httpErr.push('tcp_unavailable'); continue; }

    const t2 = process.hrtime.bigint();
    const tls = await tlsHandshake(host, port, timeout);
    if (tls.ok) { tlsMs.push(tls.ms); tlsOk.push(true); lastTls = tls; } else { tlsOk.push(false); tlsErr.push(tls.error || 'tls_failed'); }

    const h = await http1Probe(host, port, requestPath, timeout);
    if (h.status) {
      httpMs.push(h.ms ?? Number(process.hrtime.bigint() - t2) / 1e6);
      httpOk.push(true);
      const key = String(h.status);
      statusCodes[key] = (statusCodes[key] || 0) + 1;
    } else { httpOk.push(false); httpErr.push(h.error || 'http_failed'); }
  }

  const pct = (arr) => arr.length ? +(arr.filter(Boolean).length / arr.length * 100).toFixed(1) : 0;
  const result = {
    branch: BRANCH,
    kind: 'api24_bench',
    measured_at: new Date().toISOString(),
    duration_ms: Date.now() - started,
    config: { host, port, timeout_ms: timeout, trials: n, path: requestPath },
    dns: { success_pct: pct(dnsOk), latency_ms: stats(dnsMs), errors: errorCounts(dnsErr),
      answers: lastDns ? { a: lastDns.a, aaaa: lastDns.aaaa, cname: lastDns.cname } : null },
    tcp: { success_pct: pct(tcpOk), connect_ms: stats(tcpMs), errors: errorCounts(tcpErr) },
    tls: { success_pct: pct(tlsOk), handshake_ms: stats(tlsMs), errors: errorCounts(tlsErr),
      last: lastTls ? { protocol: lastTls.protocol, alpn: lastTls.alpn,
        authorized: lastTls.authorized, cert: lastTls.cert } : null },
    http1: { success_pct: pct(httpOk), response_ms: stats(httpMs), status_codes: statusCodes,
      errors: errorCounts(httpErr) },
    interpretation: {
      note: 'Repeated measurements of one permitted hostname from this host. Latency is DNS lookup, TCP connect, TCP+TLS handshake and HTTP HEAD response time respectively.',
      limitations: 'Server-side probes cannot prove carrier zero-rating, app classification or client-side routing. No application identity is spoofed.'
    },
    policy: 'Research only. No traffic forwarding, no authentication bypass, no billing evasion.'
  };

  if (writeReport) {
    try {
      const dir = path.join(cdb.ROOT, 'reports', 'runtime');
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, 'api24-benchmark.json');
      fs.writeFileSync(file, JSON.stringify(result, null, 2) + '\n', { mode: 0o600 });
      fs.chmodSync(file, 0o600);
    } catch (e) { result.report_write_error = e.message; }
  }
  return result;
}

function latestBench() {
  const row = stmtRun();
  if (!row) return null;
  try { row.detail = JSON.parse(row.detail); } catch {}
  return row;
}
function stmtRun() {
  return cdb.db.prepare("SELECT * FROM research_runs WHERE branch=? AND kind='api24_bench' ORDER BY id DESC LIMIT 1").get(BRANCH);
}

function publicSummary(run) {
  if (!run) return null;
  return {
    id: run.id,
    ts: run.ts,
    target: run.target,
    status: run.status,
    verdict: run.verdict,
    measured_at: run.detail?.measured_at || null,
    duration_ms: run.detail?.duration_ms ?? null,
    classification: run.detail?.classification || null,
    dns: run.detail?.dns || null,
    tls: run.detail?.tls ? {
      ok: run.detail.tls.ok,
      protocol: run.detail.tls.protocol,
      alpn: run.detail.tls.alpn,
      authorized: run.detail.tls.authorized,
      cert: run.detail.tls.cert
    } : null,
    http1: run.detail?.http1 || null,
    http2: run.detail?.http2 || null,
    websocket: run.detail?.websocket || null,
    bench: run.detail?.kind === 'api24_bench' ? {
      config: run.detail.config,
      dns: run.detail.dns, tcp: run.detail.tcp,
      tls: run.detail.tls && { success_pct: run.detail.tls.success_pct,
        handshake_ms: run.detail.tls.handshake_ms, last: run.detail.tls.last },
      http1: run.detail.http1
    } : null
  };
}

module.exports = {
  BRANCH,
  DEFAULT_CONFIG,
  validHost,
  normalizeConfig,
  getConfig,
  setConfig,
  latestRun,
  latestBench,
  publicSummary,
  research,
  benchTarget,
  stats,
  dnsLookup,
  tcpProbe,
  asnLookup,
  tlsHandshake,
  http1Probe,
  http2Probe,
  wsProbe
};
