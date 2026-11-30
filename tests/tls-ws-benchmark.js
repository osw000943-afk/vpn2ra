'use strict';

/* Real TLS/WSS measurements. Run only with the TLS test stack active. */

const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const tls = require('node:tls');
const https = require('node:https');
const { spawn, spawnSync } = require('node:child_process');
const cdb = require('../control/db');
const envcfg = require('../config/runtime');
const C = envcfg.control;
const ROOT = cdb.ROOT;
const RUNTIME = path.join(ROOT, 'tests', 'runtime');
const CA_FILE = process.env.TIKTUNNEL_TEST_CA || path.join(RUNTIME, 'tls', 'ca.pem');
const CA = fs.existsSync(CA_FILE) ? fs.readFileSync(CA_FILE) : null;
const SNI = process.env.TIKTUNNEL_TEST_SNI || C.tls_hostname || C.public_https_host || 'localhost';
const PORT = Number(C.public_https_port || C.public_tcp_port || C.app_port);
const OUT = path.join(ROOT, 'reports', 'runtime', 'tls-ws-benchmark.json');
const children = [];

function median(list) {
  const s = [...list].sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)] : null;
}
function req(method, p, { body, cookie } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? null : JSON.stringify(body);
    const r = https.request({ host: '127.0.0.1', port: PORT, servername: SNI, ca: CA, rejectUnauthorized: true,
      method, path: p, headers: { host: SNI, ...(payload ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) } : {}), ...(cookie ? { cookie } : {}) } }, (res) => {
      const chunks = [];
      res.on('data', (d) => chunks.push(d));
      res.on('end', () => {
        let data = null;
        try { data = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch {}
        resolve({ status: res.statusCode, data, cookie: String(res.headers['set-cookie']?.[0] || '').split(';')[0] });
      });
    });
    r.setTimeout(10000, () => r.destroy(new Error('timeout')));
    r.on('error', reject);
    if (payload) r.write(payload);
    r.end();
  });
}
function tlsLatency() {
  return new Promise((resolve) => {
    const t = process.hrtime.bigint();
    const s = tls.connect({ host: '127.0.0.1', port: PORT, servername: SNI, ca: CA, rejectUnauthorized: true }, () => {
      resolve(+(Number(process.hrtime.bigint() - t) / 1e6).toFixed(2));
      s.end();
    });
    s.on('error', () => resolve(null));
    setTimeout(() => { s.destroy(); resolve(null); }, 5000);
  });
}
function wssLatency(token) {
  const WebSocket = require('ws');
  return new Promise((resolve) => {
    const t = process.hrtime.bigint();
    const ws = new WebSocket(`wss://${SNI}:${PORT}/vpn/${token}`, { ca: CA, servername: SNI, rejectUnauthorized: true, handshakeTimeout: 5000 });
    const done = (v) => { try { ws.terminate(); } catch {} resolve(v); };
    ws.once('open', () => done(+(Number(process.hrtime.bigint() - t) / 1e6).toFixed(2)));
    ws.once('error', () => done(null));
    ws.once('unexpected-response', () => done(null));
    setTimeout(() => done(null), 6000);
  });
}
function waitPort(port, tries = 50) {
  return new Promise((resolve) => {
    let i = 0;
    const timer = setInterval(() => {
      const s = net.connect(port, '127.0.0.1');
      s.once('connect', () => { s.destroy(); clearInterval(timer); resolve(true); });
      s.once('error', () => { if (++i >= tries) { clearInterval(timer); resolve(false); } });
    }, 150);
  });
}
function appCpuRead() {
  const pids = ['api.pid', 'mux.pid', 'sing-box.pid'].map((f) => {
    try { return Number(fs.readFileSync(path.join(ROOT, 'logs', f), 'utf8').trim()); } catch { return 0; }
  }).filter(Boolean);
  let ticks = 0;
  for (const pid of pids) {
    try {
      const f = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
      const parts = f.slice(f.lastIndexOf(')') + 2).split(/\s+/);
      ticks += Number(parts[11] || 0) + Number(parts[12] || 0);
    } catch {}
  }
  return { pids, ticks };
}
function appCpuDelta(a, b, ms) {
  return ms > 0 ? +(((b.ticks - a.ticks) / 100) / (ms / 1000) * 100).toFixed(2) : 0;
}
function ramUsedKb() {
  const lines = fs.readFileSync('/proc/meminfo', 'utf8').split('\n');
  const val = (k) => Number(lines.find((l) => l.startsWith(k + ':'))?.match(/(\d+)/)?.[1] || 0);
  return val('MemTotal') - val('MemAvailable');
}
function curlVia(port, url, out) {
  const r = spawnSync('curl', ['-sS', '-m', '25', '-o', out, '-w', '%{http_code} %{size_download} %{time_total}',
    '--socks5', `127.0.0.1:${port}`, url], { encoding: 'utf8' });
  const [status, bytes, secs] = (r.stdout || '').trim().split(/\s+/);
  return { ok: status === '200' && Number(bytes) === 8 * 1024 * 1024,
    mbps: +(Number(bytes) * 8 / Number(secs || 1) / 1e6).toFixed(2), time_s: Number(secs) };
}
async function main() {
  if (!CA) throw new Error('test CA missing');
  if (C.public_transport !== 'ws' || !C.tls_enabled) throw new Error('TLS/WSS stack not active');
  const health = await req('GET', '/health');
  if (health.status !== 200) throw new Error('health failed');
  const user = cdb.activeVpnUsers()[0];
  const sub = cdb.getSubscription(user.id);
  const cred = JSON.parse(fs.readFileSync(path.join(RUNTIME, 'test-credentials.json'), 'utf8'));
  const login = await req('POST', '/api/auth/login', { body: { username: user.username, password: cred.friend } });
  if (login.status !== 200) throw new Error('friend login failed');
  const cookie = login.cookie;

  const apiRtt = [];
  for (let i = 0; i < 20; i++) {
    const t = process.hrtime.bigint();
    await req('GET', '/api/net/ping', { cookie });
    apiRtt.push(+(Number(process.hrtime.bigint() - t) / 1e6).toFixed(2));
  }
  const tlsSamples = [];
  for (let i = 0; i < 10; i++) tlsSamples.push(await tlsLatency());
  const wsSamples = [];
  for (let i = 0; i < 10; i++) wsSamples.push(await wssLatency(sub.token));

  if (!await waitPort(18082, 2)) {
    const out = fs.openSync('/tmp/tls-ws-benchmark-blob.log', 'a');
    const child = spawn('python3', [path.join(ROOT, 'tests', 'blob-server.py')], { cwd: ROOT, detached: true, stdio: ['ignore', out, out] });
    child.unref();
    children.push(child.pid);
    if (!await waitPort(18082)) throw new Error('blob server failed');
  }
  const cfg = {
    log: { level: 'error', output: path.join(RUNTIME, 'tls-ws-benchmark-client.log') },
    inbounds: [{ type: 'socks', tag: 'socks', listen: '127.0.0.1', listen_port: 18830 }],
    outbounds: [{ type: 'vmess', tag: 'proxy', server: '127.0.0.1', server_port: PORT, uuid: user.uuid,
      security: 'auto', packet_encoding: 'xudp',
      transport: { type: 'ws', path: sub.path, headers: { Host: SNI } },
      tls: { enabled: true, server_name: SNI, certificate_path: CA_FILE } }],
    route: { rules: [], final: 'proxy' }
  };
  const cfgFile = path.join(RUNTIME, 'tls-ws-benchmark-client.json');
  fs.writeFileSync(cfgFile, JSON.stringify(cfg, null, 2), { mode: 0o600 });
  const out = fs.openSync(path.join(RUNTIME, 'tls-ws-benchmark-stdout.log'), 'a');
  const client = spawn(path.join(ROOT, 'bin', 'sing-box'), ['run', '-c', cfgFile], { cwd: ROOT, detached: true, stdio: ['ignore', out, out] });
  client.unref();
  children.push(client.pid);
  if (!await waitPort(18830)) throw new Error('sing-box client failed');

  const cpuBefore = appCpuRead();
  const cpuT0 = Date.now();
  const downloads = [];
  for (let i = 0; i < 4; i++) downloads.push(curlVia(18830, 'http://127.0.0.1:18082/blob.bin', '/tmp/tls-ws-benchmark.bin'));
  const cpuMs = Date.now() - cpuT0;
  const cpuAfter = appCpuRead();
  const report = {
    measured_at: new Date().toISOString(),
    note: 'Local WSS/TLS measurements with a TEST certificate. Not a public-network client result.',
    api_rtt_ms: { median: median(apiRtt), samples: apiRtt },
    tls_handshake_ms: { median: median(tlsSamples), samples: tlsSamples },
    wss_handshake_ms: { median: median(wsSamples), samples: wsSamples },
    tunnel_download_mbps: { median: median(downloads.map((d) => d.mbps)), samples: downloads },
    host: { app_cpu_pct: appCpuDelta(cpuBefore, cpuAfter, cpuMs), ram_used_kb: ramUsedKb(),
      cpu_pids: cpuBefore.pids, note: 'app_cpu_pct covers API, mux and server sing-box only; excludes curl/python test harness' }
  };
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify({ api_rtt_ms: report.api_rtt_ms.median, tls_handshake_ms: report.tls_handshake_ms.median,
    wss_handshake_ms: report.wss_handshake_ms.median, tunnel_download_mbps: report.tunnel_download_mbps.median,
    host: { app_cpu_pct: report.host.app_cpu_pct, ram_used_kb: report.host.ram_used_kb } }, null, 2));
}
main().catch((e) => { console.error('tls/ws benchmark failed:', e.message); process.exitCode = 1; }).finally(() => {
  for (const pid of children) { try { process.kill(pid, 'SIGTERM'); } catch {} }
});
