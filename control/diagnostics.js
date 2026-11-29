'use strict';

const net = require('node:net');
const dns = require('node:dns');
const fs = require('node:fs');
const path = require('node:path');
const tls = require('node:tls');
const crypto = require('node:crypto');

function item(id, label, status, detail = '', cause = '', fix = '', durationMs = 0) {
  return { id, label, status, checked_at: new Date().toISOString(), duration_ms: Math.round(durationMs), detail, cause, fix };
}
function timed(fn, timeoutMs = 4000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timeout_after_${timeoutMs}ms`)), timeoutMs);
    Promise.resolve().then(fn).then(
      (value) => { clearTimeout(timer); resolve(value); },
      (err) => { clearTimeout(timer); reject(err); }
    );
  });
}
function tcpConnect(host, port, timeout = 3000) {
  return new Promise((resolve, reject) => {
    const t = Date.now();
    const s = net.connect(port, host);
    const done = (err) => { s.destroy(); err ? reject(err) : resolve(Date.now() - t); };
    s.setTimeout(timeout);
    s.once('connect', () => done(null));
    s.once('timeout', () => done(new Error('tcp_timeout')));
    s.once('error', done);
  });
}
function rawRequest(host, port, payload, timeout = 3000) {
  return new Promise((resolve, reject) => {
    const s = net.connect(port, host);
    let buf = Buffer.alloc(0);
    let settled = false;
    const timer = setTimeout(() => finish(new Error('no_response')), timeout);
    const finish = (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      s.destroy();
      err ? reject(err) : resolve(buf.toString('latin1'));
    };
    s.setTimeout(timeout);
    s.once('connect', () => s.write(payload));
    s.on('data', (d) => { buf = Buffer.concat([buf, d]); if (buf.length >= 200 || buf.includes('\r\n\r\n')) finish(null); });
    s.once('end', () => finish(null));
    s.once('timeout', () => finish(new Error('no_response')));
    s.once('error', finish);
  });
}
function vlessHeader(uuid, port = 443, host = '1.1.1.1') {
  const u = Buffer.from(uuid.replace(/-/g, ''), 'hex');
  const addr = host.split('.').map(Number);
  return Buffer.concat([Buffer.from([0]), u, Buffer.from([0, 1]),
    Buffer.from([(port >> 8) & 255, port & 255]), Buffer.from([1]), Buffer.from(addr)]);
}
function vlessAuthProbe(port, uuid, { host = '127.0.0.1', tls: useTls = false, servername = '', timeout = 2500 } = {}) {
  return new Promise((resolve) => {
    const raw = net.connect(port, host);
    let s = raw;
    if (useTls) {
      s = tls.connect({ socket: raw, servername, rejectUnauthorized: true });
    }
    let opened = false;
    let settled = false;
    const timer = setTimeout(() => finish(opened, opened ? 'connection_stayed_open' : 'no_connect'), timeout);
    const finish = (ok, detail) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (!s.destroyed) s.destroy();
      resolve({ ok, detail });
    };
    s.setTimeout(timeout);
    const send = () => { opened = true; s.write(vlessHeader(uuid)); };
    if (useTls) s.once('secureConnect', send); else s.once('connect', send);
    s.once('data', () => finish(false, 'unexpected_response_bytes'));
    s.once('close', () => finish(false, opened ? 'closed_after_handshake' : 'cannot_connect'));
    s.once('error', (e) => finish(false, e.message));
  });
}
function tlsProbe(host, port, servername) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, host);
    const t0 = Date.now();
    socket.setTimeout(3500);
    const finish = (err, value) => { socket.destroy(); err ? reject(err) : resolve(value); };
    const tlsSocket = tls.connect({ socket, servername, rejectUnauthorized: true }, () => {
      const cert = tlsSocket.getPeerCertificate();
      finish(null, { ms: Date.now() - t0, subject: cert.subject?.CN || '', issuer: cert.issuer?.O || '',
        valid_from: cert.valid_from, valid_to: cert.valid_to, authorized: tlsSocket.authorized, protocol: tlsSocket.getProtocol() });
    });
    tlsSocket.once('error', finish);
    socket.once('timeout', () => finish(new Error('tls_timeout')));
  });
}

function httpTlsProbe(host, port = 443, requestPath = '/', timeout = 5000) {
  return new Promise((resolve, reject) => {
    const t0 = Date.now();
    const socket = net.connect(port, host);
    let tlsSocket = null;
    let cert = {};
    let settled = false;
    const finish = (err, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { tlsSocket?.destroy(); } catch {}
      try { socket.destroy(); } catch {}
      err ? reject(err) : resolve(value);
    };
    const timer = setTimeout(() => finish(new Error('http_timeout')), timeout);
    socket.setTimeout(timeout);
    socket.once('timeout', () => finish(new Error('tcp_timeout')));
    socket.once('error', finish);
    try {
      tlsSocket = tls.connect({ socket, servername: host, rejectUnauthorized: true }, () => {
        cert = tlsSocket.getPeerCertificate() || {};
        tlsSocket.write(`GET ${requestPath} HTTP/1.1\r\nHost: ${host}\r\nUser-Agent: tiktunnel-diagnostic/1.0\r\nAccept: */*\r\nConnection: close\r\n\r\n`);
      });
    } catch (e) { finish(e); return; }
    tlsSocket.setTimeout(timeout);
    tlsSocket.once('timeout', () => finish(new Error('tls_timeout')));
    tlsSocket.once('error', finish);
    let buf = '';
    tlsSocket.on('data', (d) => {
      buf += d.toString('latin1');
      if (buf.includes('\r\n\r\n') || buf.length > 8192) {
        const match = buf.match(/^HTTP\/\d(?:\.\d)?\s+(\d{3})/);
        finish(null, { ms: Date.now() - t0, status: match ? Number(match[1]) : 0,
          authorized: tlsSocket.authorized, protocol: tlsSocket.getProtocol(),
          cn: cert.subject?.CN || '', valid_to: cert.valid_to || '' });
      }
    });
    tlsSocket.once('end', () => finish(null, { ms: Date.now() - t0, status: 0,
      authorized: tlsSocket.authorized, protocol: tlsSocket.getProtocol(),
      cn: cert.subject?.CN || '', valid_to: cert.valid_to || '' }));
  });
}

function wsUpgradeProbe(host, port, requestPath, { tls: useTls = false, servername = host, timeout = 5000 } = {}) {
  return new Promise((resolve, reject) => {
    const t0 = Date.now();
    const raw = net.connect(port, host);
    let socket = raw;
    let settled = false;
    const finish = (err, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { socket.destroy(); } catch {}
      try { raw.destroy(); } catch {}
      err ? reject(err) : resolve(value);
    };
    const timer = setTimeout(() => finish(new Error('ws_timeout')), timeout);
    raw.setTimeout(timeout);
    raw.once('timeout', () => finish(new Error('tcp_timeout')));
    raw.once('error', finish);
    const send = () => {
      const key = crypto.randomBytes(16).toString('base64');
      socket.write(`GET ${requestPath} HTTP/1.1\r\nHost: ${host}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`);
      let buf = '';
      socket.on('data', (d) => {
        buf += d.toString('latin1');
        if (buf.includes('\r\n\r\n')) {
          const m = buf.match(/^HTTP\/\d(?:\.\d)?\s+(\d{3})/);
          finish(null, { status: m ? Number(m[1]) : 0, ms: Date.now() - t0, authorized: useTls ? socket.authorized : null, protocol: useTls ? socket.getProtocol() : null });
        }
      });
    };
    if (useTls) {
      socket = tls.connect({ socket: raw, servername, rejectUnauthorized: true }, send);
      socket.setTimeout(timeout);
      socket.once('timeout', () => finish(new Error('tls_timeout')));
      socket.once('error', finish);
    } else {
      raw.once('connect', send);
    }
  });
}

async function runDiagnostics({ control, user, cdb, internalHealthUrl }) {
  const out = [];
  const wsMode = control.publicTransport === 'ws';
  const host = wsMode ? (control.public_https_host || control.tls_hostname) : control.publicTcpHost;
  const port = wsMode ? Number(control.public_https_port || control.app_port) : Number(control.publicTcpPort || control.app_port);
  const useTls = wsMode && control.tls_enabled === true;
  const sni = control.tls_hostname || host;
  const httpsHost = host;
  const sub = user ? cdb.getSubscription(user.id) : null;
  const vpn = user ? cdb.getVpnClient(user.id) : null;
  const token = sub?.token || '';
  const uuid = vpn?.uuid || '';

  let t = Date.now();
  try {
    const r = await timed(() => new Promise((res, rej) => dns.lookup(host, { family: 4 }, (e, a) => e ? rej(e) : res(a))), 4000);
    out.push(item('dns', 'DNS Resolution', 'PASS', `${host} -> ${r}`, '', '', Date.now() - t));
  } catch (e) {
    out.push(item('dns', 'DNS Resolution', 'FAIL', `${host}: ${e.message}`, 'DNS trả về lỗi hoặc chỉ có IPv6', 'Kiểm tra DNS của Cloudcode/host', Date.now() - t));
  }

  t = Date.now();
  try {
    const ms = await tcpConnect(host, port);
    out.push(item('tcp', 'TCP Connectivity', 'PASS', `${host}:${port} connected in ${ms} ms`, '', '', Date.now() - t));
  } catch (e) {
    out.push(item('tcp', 'TCP Connectivity', 'FAIL', `${host}:${port} ${e.message}`, 'Port public không mở hoặc forward sai', 'Kiểm tra port mapping trên Cloudcode', Date.now() - t));
  }

  t = Date.now();
  if (useTls) {
    try {
      const r = await tlsProbe(host, port, sni);
      out.push(item('tls', 'TLS Handshake', r.authorized ? 'PASS' : 'FAIL',
        `${host}:${port} ${r.protocol} SNI=${sni} CN=${r.subject} expires=${r.valid_to} authorized=${r.authorized}`,
        r.authorized ? '' : 'Certificate verification failed',
        r.authorized ? '' : 'Install a valid certificate for this hostname (config/tls/ or TIKTUNNEL_TLS_CERT/KEY)', Date.now() - t));
    } catch (e) {
      out.push(item('tls', 'TLS Handshake', 'FAIL', `${host}:${port} ${e.message}`, 'TLS handshake failed', 'Check certificate, SNI and port mux logs', Date.now() - t));
    }
  } else {
    out.push(item('tls', 'TLS Handshake', 'WARNING', 'TLS is not configured; public transport is plain TCP',
      'No certificate installed', 'Install a valid certificate and set public_transport=ws', Date.now() - t));
  }

  t = Date.now();
  const tiktokHost = control.tiktok_probe_host || 'tiktokv.com';
  try {
    const ips = await timed(() => new Promise((res, rej) => dns.lookup(tiktokHost, { all: true }, (e, a) => e ? rej(e) : res(a))), 4000);
    const r = await httpTlsProbe(tiktokHost, 443, '/', 5000);
    const reachable = r.status > 0;
    out.push(item('tiktok_reachability', 'TikTok CDN (tiktokv.com)', reachable ? 'PASS' : 'WARNING',
      `${tiktokHost} -> ${ips.map((x) => x.address).slice(0, 3).join(', ')}; TLS=${r.protocol} cert=${r.authorized ? 'valid' : 'invalid'} CN=${r.cn} HTTP ${r.status || 'no_response'} in ${r.ms} ms`,
      reachable ? '' : 'Có DNS/TLS nhưng không nhận được HTTP response từ CDN',
      reachable ? '' : 'Kiểm tra route/mạng tới TikTok CDN (không phải lỗi của TikTunnel)', Date.now() - t));
  } catch (e) {
    out.push(item('tiktok_reachability', 'TikTok CDN (tiktokv.com)', 'FAIL', `${tiktokHost}:443 ${e.message}`,
      'Không phân giải/TLS/HTTP được tới tiktokv.com từ máy chủ này', 'Kiểm tra DNS và outbound 443 của host', Date.now() - t));
  }

  t = Date.now();
  if (token && wsMode) {
    try {
      const r = await wsUpgradeProbe(host, port, `/vpn/${token}`, { tls: useTls, servername: sni });
      const ok = r.status === 101;
      out.push(item('ws', 'WebSocket Handshake', ok ? 'PASS' : 'FAIL',
        `HTTP ${r.status} in ${r.ms} ms${r.protocol ? ` (${r.protocol})` : ''}`,
        ok ? '' : 'WebSocket upgrade was not accepted',
        ok ? '' : 'Check ws_path, token validity, reverse proxy/firewall and port mux logs', Date.now() - t));
    } catch (e) {
      out.push(item('ws', 'WebSocket Handshake', 'FAIL', e.message,
        'No WebSocket upgrade response from the public endpoint',
        'Check TLS/SNI, ws_path and port mux logs', Date.now() - t));
    }
  } else if (token) {
    out.push(item('ws', 'WebSocket Handshake', 'WARNING', 'Public transport is plain TCP; WebSocket is not the public transport', '', '', Date.now() - t));
  } else {
    out.push(item('ws', 'WebSocket Handshake', 'UNKNOWN', 'No subscription token available', '', '', Date.now() - t));
  }

  t = Date.now();
  try {
    const cfgPath = path.join(cdb.ROOT, 'config', 'sing-box.json');
    const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    const tcpIn = cfg.inbounds.find((x) => x.tag === 'vless-tcp-in');
    const wsIn = cfg.inbounds.find((x) => x.tag === 'vless-ws-in');
    const hasUuid = !!tcpIn && tcpIn.users.some((u) => u.uuid === uuid);
    await tcpConnect('127.0.0.1', control.vless_tcp_port || Number(tcpIn?.listen_port || 23955));
    await tcpConnect('127.0.0.1', control.singbox_ws_port || Number(wsIn?.listen_port || 23954));
    out.push(item('vless_inbound', 'VLESS Inbound', hasUuid ? 'PASS' : 'FAIL',
      `sing-box TCP+WS inbounds listening, user configured=${hasUuid}`, '', '', Date.now() - t));
  } catch (e) {
    out.push(item('vless_inbound', 'VLESS Inbound', 'FAIL', e.message,
      'sing-box TCP inbound không chạy hoặc thiếu UUID người dùng', 'Khởi động lại sing-box: bash scripts/restart.sh', Date.now() - t));
  }

  t = Date.now();
  try {
    const good = await vlessAuthProbe(port, uuid, { host, tls: useTls, servername: sni });
    const bad = await vlessAuthProbe(port, crypto.randomUUID(), { host, tls: useTls, servername: sni });
    const ok = good.ok && !bad.ok;
    out.push(item('auth', 'Authentication', ok ? 'PASS' : 'FAIL',
      `valid_uuid_stays_open=${good.ok} (${good.detail}), random_uuid_rejected=${!bad.ok} (${bad.detail})`,
      ok ? '' : 'Không chứng minh được UUID được kiểm tra khi nhận VLESS',
      ok ? '' : 'Kiểm tra sing-box users và UUID trong DB', Date.now() - t));
  } catch (e) {
    out.push(item('auth', 'Authentication', 'UNKNOWN', e.message, '', '', Date.now() - t));
  }

  t = Date.now();
  if (token) {
    const url = `${useTls ? 'https' : 'http'}://${host}:${port}/api/sub/${token}?raw=1`;
    try {
      const res = await timed(() => fetch(url, { signal: AbortSignal.timeout(4000) }), 5000);
      const body = await res.text();
      const ok = res.ok && body.trim().startsWith('vless://') && body.includes(uuid);
      out.push(item('subscription', 'Subscription Availability', ok ? 'PASS' : 'FAIL',
        `HTTP ${res.status} from ${host}:${port}, vless_uri=${body.trim().startsWith('vless://')}, uuid_match=${body.includes(uuid)}`,
        ok ? '' : 'Endpoint public trả về subscription của instance/deployment khác hoặc account bị từ chối; UUID local không tồn tại ở endpoint đó',
        ok ? '' : 'Deploy code + DB/account này lên đúng host public, hoặc đổi hostname/port tới instance chứa tài khoản', Date.now() - t));
    } catch (e) {
      out.push(item('subscription', 'Subscription Availability', 'FAIL', e.message,
        'Không tải được subscription từ endpoint public', 'Kiểm tra TCP forwarding và DB của endpoint public', Date.now() - t));
    }
  } else {
    out.push(item('subscription', 'Subscription Availability', 'UNKNOWN', 'Không có token', '', '', Date.now() - t));
  }

  t = Date.now();
  try {
    const res = await timed(() => fetch(internalHealthUrl, { signal: AbortSignal.timeout(3000) }), 4000);
    const j = await res.json();
    const alive = !!j.ok;
    const integrity = cdb.checkIntegrity ? cdb.checkIntegrity() : { ok: true };
    out.push(item('server_health', 'Server Health', alive && integrity.ok ? 'PASS' : 'FAIL',
      `local health=${res.status}, sqlite_integrity=${integrity.ok}`, '', '', Date.now() - t));
  } catch (e) {
    out.push(item('server_health', 'Server Health', 'FAIL', e.message, 'Control app hoặc DB không phản hồi', 'Xem logs/api.log', Date.now() - t));
  }

  out.push(item('client_connectivity', 'Client Connectivity', 'UNKNOWN',
    'Không thể xác minh từ máy chủ: cần kiểm tra trong Shadowrocket trên thiết bị (import, connect, Safari test)',
    'Server-side probe không đại diện cho đường client → VPN → Internet',
    'Mở Shadowrocket, import URI/subscription, bật VPN và truy cập https://www.apple.com'));

  return out;
}

module.exports = { runDiagnostics };
