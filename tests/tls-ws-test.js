'use strict';

/* Real TLS + WSS + VMess end-to-end checks. TEST CERTIFICATES ONLY. */

const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const tls = require('node:tls');
const dgram = require('node:dgram');
const https = require('node:https');
const crypto = require('node:crypto');
const { spawn, spawnSync } = require('node:child_process');
const WebSocket = require('ws');
const cdb = require('../control/db');
const envcfg = require('../config/runtime');
const { certificateInfo } = require('../control/tls');
const C = envcfg.control;
const ROOT = cdb.ROOT;
const RUNTIME = path.join(ROOT, 'tests', 'runtime');
const CA_FILE = process.env.TIKTUNNEL_TEST_CA || path.join(RUNTIME, 'tls', 'ca.pem');
const CA = fs.existsSync(CA_FILE) ? fs.readFileSync(CA_FILE) : null;
const SNI = process.env.TIKTUNNEL_TEST_SNI || C.tls_hostname || C.public_https_host || 'localhost';
const HOST = C.public_https_host || C.public_tcp_host || 'localhost';
const PORT = Number(C.public_https_port || C.public_tcp_port || C.app_port);
const BASE_PATH = '';
const results = [];
const children = [];
let blobPid = 0;
let clientPid = 0;

function rec(name, status, detail = '') {
  results.push({ name, status, detail });
  console.log(`${status.padEnd(6)} ${name}${detail ? ' - ' + detail : ''}`);
}
function check(name, cond, detail = '') { rec(name, cond ? 'PASS' : 'FAIL', detail); return !!cond; }
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

function httpsJson(method, urlPath, { headers = {}, body, cookie } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? null : JSON.stringify(body);
    const req = https.request({
      host: '127.0.0.1', port: PORT, servername: SNI, ca: CA, rejectUnauthorized: true,
      method, path: urlPath,
      headers: {
        host: SNI,
        ...(payload ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) } : {}),
        ...(cookie ? { cookie } : {}),
        ...headers
      }
    }, (res) => {
      const chunks = [];
      res.on('data', (d) => chunks.push(d));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let data = {};
        try { data = JSON.parse(text); } catch {}
        const sc = res.headers['set-cookie'];
        resolve({ status: res.statusCode, data, text, cookie: sc ? String(sc[0]).split(';')[0] : cookie });
      });
    });
    req.setTimeout(10000, () => req.destroy(new Error('https_timeout')));
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function tlsProbe(servername, expectOk = true) {
  return new Promise((resolve) => {
    const s = tls.connect({ host: '127.0.0.1', port: PORT, servername, ca: CA, rejectUnauthorized: true });
    const timer = setTimeout(() => { s.destroy(); resolve({ ok: false, error: 'timeout' }); }, 6000);
    s.once('secureConnect', () => {
      clearTimeout(timer);
      const cert = s.getPeerCertificate();
      const out = { ok: true, authorized: s.authorized, protocol: s.getProtocol(), cn: cert.subject?.CN, valid_to: cert.valid_to };
      s.end();
      resolve(out);
    });
    s.once('error', (e) => { clearTimeout(timer); resolve({ ok: false, error: e.code || e.message }); });
  });
}

function wssHandshake(wsPath, timeout = 8000) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const ws = new WebSocket(`wss://${SNI}:${PORT}${wsPath}`, {
      ca: CA, servername: SNI, rejectUnauthorized: true, perMessageDeflate: false, handshakeTimeout: timeout
    });
    let settled = false;
    const finish = (ok, detail) => {
      if (settled) return;
      settled = true;
      try { ws.close(); } catch {}
      resolve({ ok, detail, ms: Date.now() - t0 });
    };
    const timer = setTimeout(() => finish(false, 'timeout'), timeout + 1000);
    ws.once('open', () => { clearTimeout(timer); finish(true, '101 Switching Protocols'); });
    ws.once('unexpected-response', (_req, res) => { clearTimeout(timer); finish(false, `HTTP ${res.statusCode}`); });
    ws.once('error', (e) => { clearTimeout(timer); finish(false, e.code || e.message); });
  });
}

function waitPort(port, tries = 50) {
  return new Promise((resolve) => {
    let i = 0;
    const timer = setInterval(() => {
      const s = net.connect(port, '127.0.0.1');
      s.once('connect', () => { s.destroy(); clearInterval(timer); resolve(true); });
      s.once('error', () => {
        s.destroy();
        if (++i >= tries) { clearInterval(timer); resolve(false); }
      });
    }, 150);
  });
}

function curlVia(socksPort, url, timeout = 25) {
  const t = Date.now();
  const r = spawnSync('curl', ['-sS', '-m', String(timeout), '-o', '/tmp/tls-ws-blob.bin', '-w', '%{http_code} %{size_download}',
    '--socks5', `127.0.0.1:${socksPort}`, url], { encoding: 'utf8' });
  return { ok: r.status === 0 && (r.stdout || '').trim().startsWith('200'), out: (r.stdout || '').trim(), ms: Date.now() - t, status: r.status };
}

function socksUdp(port) {
  return new Promise((resolve, reject) => {
    const c = net.connect(port, '127.0.0.1');
    let stage = 0;
    let buf = Buffer.alloc(0);
    c.on('connect', () => c.write(Buffer.from([5, 1, 0])));
    c.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      if (stage === 0) {
        if (buf.length < 2) return;
        if (buf[0] !== 5 || buf[1] !== 0) return reject(new Error('socks_auth_failed'));
        buf = buf.subarray(2); stage = 1;
        c.write(Buffer.from([5, 3, 0, 1, 0, 0, 0, 0, 0, 0]));
      }
      if (stage === 1) {
        if (buf.length < 10) return;
        if (buf[0] !== 5 || buf[1] !== 0) return reject(new Error(`socks_associate_failed_${buf[1]}`));
        const atyp = buf[3];
        let host, off;
        if (atyp === 1) { host = [...buf.subarray(4, 8)].join('.'); off = 8; }
        else if (atyp === 3) { const l = buf[4]; host = buf.subarray(5, 5 + l).toString(); off = 5 + l; }
        else { host = '::1'; off = 20; }
        stage = 2;
        resolve({ control: c, relay: { host, port: buf.readUInt16BE(off) } });
      }
    });
    c.on('error', reject);
    setTimeout(() => reject(new Error('socks_timeout')), 5000);
  });
}

async function udpProbe(socksPort) {
  const { control, relay } = await socksUdp(socksPort);
  const query = Buffer.from('abcd01000001000000000000076578616d706c6503636f6d0000010001', 'hex');
  const packet = Buffer.concat([Buffer.from([0, 0, 0, 1, 1, 1, 1, 1, 0, 53]), query]);
  const sock = dgram.createSocket('udp4');
  try {
    const reply = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('udp_timeout')), 6000);
      sock.once('message', (m) => { clearTimeout(timer); resolve(m); });
      sock.once('error', (e) => { clearTimeout(timer); reject(e); });
      sock.send(packet, relay.port, relay.host, (e) => { if (e) { clearTimeout(timer); reject(e); } });
    });
    const dns = reply.subarray(10);
    return { ok: reply.length > 20 && dns.readUInt16BE(0) === 0xabcd && dns.readUInt16BE(6) > 0, bytes: reply.length };
  } finally {
    try { sock.close(); } catch {}
    control.destroy();
  }
}

function writeClientConfig(user, sub, socksPort) {
  const cfg = {
    log: { level: 'info', output: path.join(RUNTIME, 'tls-ws-client.log') },
    inbounds: [{ type: 'socks', tag: 'socks-in', listen: '127.0.0.1', listen_port: socksPort }],
    outbounds: [{
      type: 'vmess', tag: 'proxy', server: '127.0.0.1', server_port: PORT, uuid: user.uuid,
      security: 'auto', packet_encoding: 'xudp',
      transport: { type: 'ws', path: sub.path, headers: { Host: SNI } },
      tls: { enabled: true, server_name: SNI, certificate_path: CA_FILE, insecure: false }
    }],
    route: { rules: [], final: 'proxy' }
  };
  const file = path.join(RUNTIME, 'tls-ws-client.json');
  fs.writeFileSync(file, JSON.stringify(cfg, null, 2) + '\n', { mode: 0o600 });
  return file;
}

function startClient(user, sub, socksPort) {
  const file = writeClientConfig(user, sub, socksPort);
  const out = fs.openSync(path.join(RUNTIME, 'tls-ws-client-stdout.log'), 'a');
  const child = spawn(path.join(ROOT, 'bin', 'sing-box'), ['run', '-c', file], { cwd: ROOT, detached: true, stdio: ['ignore', out, out] });
  child.unref();
  clientPid = child.pid;
  children.push(child.pid);
  return child.pid;
}

function stopPid(pid) {
  try { process.kill(pid, 'SIGTERM'); } catch {}
}

async function startBlob() {
  if (await waitPort(18082, 2)) return 0;
  const out = fs.openSync('/tmp/tls-ws-blob-server.log', 'a');
  const child = spawn('python3', [path.join(ROOT, 'tests', 'blob-server.py')], { cwd: ROOT, detached: true, stdio: ['ignore', out, out] });
  child.unref();
  blobPid = child.pid;
  children.push(child.pid);
  if (!await waitPort(18082)) throw new Error('blob server did not start');
  return blobPid;
}

async function main() {
  console.log('=== TLS/WSS end-to-end (TEST CERTIFICATE) ===');
  check('test CA present', !!CA, CA_FILE);
  check('public transport is ws', C.public_transport === 'ws', C.public_transport);
  check('TLS enabled in runtime', C.tls_enabled === true);
  check('TLS hostname configured', !!C.tls_hostname, C.tls_hostname || '(none)');

  const good = await tlsProbe(SNI);
  check('TLS handshake with strict CA verification', good.ok && good.authorized === true, good.ok ? `${good.protocol} CN=${good.cn}` : good.error);
  check('TLS 1.3 negotiated', good.ok && good.protocol === 'TLSv1.3', good.protocol || 'n/a');
  const bad = await tlsProbe('wrong-sni.invalid');
  check('unknown SNI is rejected', bad.ok === false, bad.ok ? 'accepted' : bad.error);

  const health = await httpsJson('GET', '/health');
  check('HTTPS /health', health.status === 200 && health.data.ok === true, `http=${health.status}`);
  const transport = await httpsJson('GET', '/api/transport');
  check('HTTPS /api/transport reports TLS/WSS', transport.status === 200 && transport.data.transport === 'ws' && transport.data.tls === true && transport.data.ws_path === C.ws_path,
    `http=${transport.status} transport=${transport.data.transport} tls=${transport.data.tls} path=${transport.data.ws_path}`);

  const users = cdb.activeVpnUsers();
  const user = users[0];
  check('active VPN user exists', !!user);
  if (!user) return;
  const sub = cdb.getSubscription(user.id);
  check('subscription token exists', !!sub?.path);

  const hs = await wssHandshake(sub.path);
  check('WSS upgrade returns 101', hs.ok, hs.detail);

  const adminLogin = await httpsJson('POST', '/api/auth/login', { body: { username: envcfg.adminUsername, password: envcfg.adminPassword } });
  check('admin login over HTTPS', adminLogin.status === 200, `http=${adminLogin.status}`);
  if (adminLogin.cookie) {
    const tlsStatus = await httpsJson('GET', '/api/admin/tls', { cookie: adminLogin.cookie });
    check('admin TLS status endpoint', tlsStatus.status === 200 && tlsStatus.data.enabled === true && Array.isArray(tlsStatus.data.hostnames),
      `http=${tlsStatus.status} days_left=${tlsStatus.data.days_left}`);
    const conns = await httpsJson('GET', '/api/admin/connections', { cookie: adminLogin.cookie });
    check('admin connections endpoint', conns.status === 200 && conns.data.ok === true, `http=${conns.status}`);
  }

  const maxPayloadClose = await new Promise((resolve) => {
    const ws = new WebSocket(`wss://${SNI}:${PORT}${sub.path}`, { ca: CA, servername: SNI, rejectUnauthorized: true, perMessageDeflate: false });
    let settled = false;
    const finish = (code, reason) => { if (settled) return; settled = true; try { ws.terminate(); } catch {} resolve({ code, reason }); };
    ws.once('open', () => ws.send(Buffer.alloc(C.ws_max_payload + 1)));
    ws.once('close', (code, reason) => finish(code, reason.toString()));
    ws.once('error', (e) => finish(0, e.message));
    setTimeout(() => finish(0, 'timeout'), 8000);
  });
  check('oversized WebSocket frame rejected', maxPayloadClose.code === 1009 || /max payload|too large/i.test(maxPayloadClose.reason),
    `code=${maxPayloadClose.code} reason=${maxPayloadClose.reason}`);

  await startBlob();
  const before = cdb.listUsers().find((u) => u.id === user.id);
  startClient(user, sub, 18810);
  check('sing-box WSS client started', await waitPort(18810));
  const dl = curlVia(18810, 'http://127.0.0.1:18082/blob.bin');
  check('VMess-over-WSS download 8 MiB', dl.ok && fs.statSync('/tmp/tls-ws-blob.bin').size === 8 * 1024 * 1024, `${dl.out} ${dl.ms}ms`);
  const udp = await udpProbe(18810);
  check('UDP through VMess-over-WSS', udp.ok, `${udp.bytes} bytes`);
  const after = cdb.listUsers().find((u) => u.id === user.id);
  const delta = (after.used_upload + after.used_download) - (before.used_upload + before.used_download);
  check('traffic accounting recorded WSS transfer', delta >= 8 * 1024 * 1024, `${delta} bytes`);

  stopPid(clientPid);
  await sleep(800);
  startClient(user, sub, 18810);
  check('WSS client reconnect', await waitPort(18810));
  const dl2 = curlVia(18810, 'http://127.0.0.1:18082/blob.bin');
  check('download after reconnect', dl2.ok, `${dl2.out} ${dl2.ms}ms`);

  const integrity = cdb.checkIntegrity();
  check('SQLite integrity after TLS/WSS traffic', integrity.ok === true, JSON.stringify(integrity));

  const fakeKey = { type: 'private' };
  const expired = certificateInfo({
    validFrom: new Date(Date.now() - 10 * 86400e3).toUTCString(),
    validTo: new Date(Date.now() - 86400e3).toUTCString(),
    subject: { CN: SNI }, subjectAltName: `DNS:${SNI}`, serialNumber: '01', fingerprint256: '00',
    checkPrivateKey: () => true
  }, fakeKey, { hostnames: [SNI] });
  check('expired certificate detection', expired.expired === true && expired.days_left < 0, `days_left=${expired.days_left}`);
  const future = certificateInfo({
    validFrom: new Date(Date.now() + 86400e3).toUTCString(),
    validTo: new Date(Date.now() + 10 * 86400e3).toUTCString(),
    subject: { CN: SNI }, subjectAltName: `DNS:${SNI}`, serialNumber: '02', fingerprint256: '00',
    checkPrivateKey: () => true
  }, fakeKey, { hostnames: [SNI] });
  check('not-yet-valid certificate detection', future.not_yet_valid === true);
}

main().then(() => {
  const failed = results.filter((r) => r.status === 'FAIL').length;
  const passed = results.filter((r) => r.status === 'PASS').length;
  fs.mkdirSync(path.join(ROOT, 'reports', 'runtime'), { recursive: true });
  fs.writeFileSync(path.join(ROOT, 'reports', 'runtime', 'tls-ws-tests.json'), JSON.stringify({
    generated_at: new Date().toISOString(), transport: C.public_transport, tls: C.tls_enabled, sni: SNI,
    passed, failed, results
  }, null, 2) + '\n');
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exitCode = failed ? 1 : 0;
}).catch((e) => {
  console.error('FATAL', e.stack || e.message);
  process.exitCode = 1;
}).finally(() => {
  for (const pid of children.reverse()) stopPid(pid);
  if (blobPid) stopPid(blobPid);
});
