'use strict';

/* Original-bug scenario verification: connect -> sustained traffic -> idle ->
   resume -> disconnect -> reconnect, with real DNS/Internet probes and
   per-signal health state from the control API. No synthetic traffic. */

const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const { spawn, spawnSync } = require('node:child_process');
const cdb = require('../control/db');
const runtime = require('../config/runtime');

const ROOT = path.resolve(__dirname, '..');
const tmp = path.join(ROOT, 'reports', 'runtime', 'scenario');
fs.mkdirSync(tmp, { recursive: true });
const B = `http://127.0.0.1:${runtime.control.app_internal_port || 23950}`;
const publicPort = Number(process.env.TIKTUNNEL_APP_PORT || runtime.control.app_port || 23952);
const socksPort = Number(process.env.TIKTUNNEL_SCENARIO_SOCKS || 18888);
const sustainedSeconds = Math.max(5, Number(process.env.TIKTUNNEL_SCENARIO_LOAD_SECONDS || 20));
const idleSeconds = Math.max(5, Number(process.env.TIKTUNNEL_SCENARIO_IDLE_SECONDS || 30));
const probeUrl = process.env.TIKTUNNEL_PROBE_URL || 'https://www.google.com/generate_204';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const report = {
  generated_at: new Date().toISOString(),
  public_endpoint: `127.0.0.1:${publicPort}`,
  sustained_seconds: sustainedSeconds,
  idle_seconds: idleSeconds,
  steps: [],
  limitations: []
};
const save = () => fs.writeFileSync(path.join(tmp, 'scenario.json'), JSON.stringify(report, null, 2) + '\n');
const step = (name, data) => { report.steps.push({ at: new Date().toISOString(), name, ...data }); console.log(`${name}: ${JSON.stringify(data)}`); save(); };

function friendCookie() {
  const cred = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests', 'runtime', 'test-credentials.json'), 'utf8'));
  const r = spawnSync(process.execPath, ['-e', `
    (async()=>{const r=await fetch(${JSON.stringify(B + '/api/auth/login')},{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({username:'friend1',password:${JSON.stringify(cred.friend)}})});
    process.stdout.write(JSON.stringify({cookie:(r.headers.getSetCookie?.()||[]).map(x=>x.split(';')[0]).join('; ')}));})();`], { encoding: 'utf8' });
  return JSON.parse(r.stdout || '{}').cookie || '';
}
async function health(cookie) {
  if (!cookie) return null;
  const r = await fetch(B + '/api/vpn/status', { headers: { cookie } });
  const d = await r.json();
  return { state: d.connection_health?.health_state || d.connection_state?.state,
    cause: d.connection_health?.cause, signals: d.connection_health?.signals,
    evidence: d.connection_health?.connection_evidence, dns: d.dns_reachable,
    last_traffic_at: d.last_traffic_at };
}
function muxConnections() {
  try {
    const s = JSON.parse(fs.readFileSync(path.join(ROOT, 'logs', 'mux-status.json'), 'utf8'));
    return { open: s.connections?.vmess_open, by_user: s.connections?.by_user, rejected: s.connections?.rejected };
  } catch { return null; }
}
function probe() {
  const r = spawnSync('curl', ['-sS', '-o', '/dev/null', '-w', '%{http_code} %{time_total}',
    '--max-time', '8', '--socks5-hostname', `127.0.0.1:${socksPort}`, probeUrl], { encoding: 'utf8' });
  const p = String(r.stdout || '').trim().split(' ');
  return { ok: r.status === 0 && (p[0] === '200' || p[0] === '204'), http: p[0], seconds: Number(p[1] || 0),
    error: r.status === 0 ? '' : String(r.stderr || '').trim().slice(0, 120) };
}
// Open a SOCKS CONNECT and keep it open: this gives the mux a real, long-lived
// VMess socket to track, instead of sampling between short curl requests.
function holdSocks() {
  return new Promise((resolve, reject) => {
    let greeted = false;
    const socket = net.connect(socksPort, '127.0.0.1', () => socket.write(Buffer.from([5, 1, 0])));
    socket.on('data', (chunk) => {
      if (!greeted && chunk.length >= 2) {
        greeted = true;
        // A TLS endpoint that waits for ClientHello keeps the TCP session open
        // without generating traffic — ideal for testing a quiet tunnel.
        const req = Buffer.from([5, 1, 0, 1, 1, 1, 1, 1, 1, 187]);
        socket.write(req);
        setTimeout(() => resolve(socket), 300);
      }
    });
    socket.once('error', reject);
  });
}

function startClient() {
  const u = cdb.listUsers().find((x) => x.username === 'friend1');
  const v = cdb.getVpnClient(u.id);
  const cfgPath = path.join(tmp, 'client.json');
  fs.writeFileSync(cfgPath, JSON.stringify({
    log: { level: 'warn', output: path.join(tmp, 'client.log') },
    inbounds: [{ type: 'socks', tag: 'socks', listen: '127.0.0.1', listen_port: socksPort }],
    outbounds: [{ type: 'vmess', tag: 'proxy', server: '127.0.0.1', server_port: publicPort,
      uuid: v.uuid, security: 'auto', alter_id: 0 }],
    route: { rules: [], final: 'proxy' }
  }, null, 2), { mode: 0o600 });
  const chk = spawnSync(path.join(ROOT, 'bin', 'sing-box'), ['check', '-c', cfgPath], { encoding: 'utf8' });
  if (chk.status !== 0) throw new Error('client config invalid: ' + chk.stderr);
  const p = spawn(path.join(ROOT, 'bin', 'sing-box'), ['run', '-c', cfgPath], { stdio: ['ignore', 'ignore', 'pipe'] });
  p.stderr.on('data', (b) => step('client_log', { line: String(b).trim().slice(0, 160) }));
  return p;
}

async function main() {
  const cookie = friendCookie();
  let client = startClient();
  await sleep(2000);
  const held = await holdSocks();
  let h = await health(cookie);
  step('connect', { probe: probe(), health: h, mux: muxConnections() });

  const load = [];
  const until = Date.now() + sustainedSeconds * 1000;
  while (Date.now() < until) { const p = probe(); load.push({ at: Date.now(), ok: p.ok, http: p.http, seconds: p.seconds }); await sleep(2000); }
  step('sustained_traffic', { samples: load.length, ok: load.filter((x) => x.ok).length,
    health: await health(cookie), mux: muxConnections() });

  await sleep(idleSeconds * 1000);
  step('idle', { seconds: idleSeconds, health: await health(cookie), mux: muxConnections() });

  const resumed = probe();
  step('resume_after_idle', { probe: resumed, health: await health(cookie), mux: muxConnections() });

  // Network change: drop the client and bring it back.
  held.destroy();
  client.kill('SIGTERM');
  await sleep(2000);
  step('client_disconnect', { health: await health(cookie), mux: muxConnections(), direct_probe: probe() });
  client = startClient();
  await sleep(2500);
  const held2 = await holdSocks();
  const recovered = probe();
  step('client_reconnect', { probe: recovered, health: await health(cookie), mux: muxConnections() });
  held2.destroy();

  report.passed = load.every((x) => x.ok) && resumed.ok && recovered.ok &&
    report.steps.find((s) => s.name === 'client_disconnect')?.health?.state !== 'ONLINE' &&
    report.steps.find((s) => s.name === 'client_reconnect')?.health?.state === 'ONLINE';
  step('result', { passed: report.passed });
  client.kill('SIGTERM');
  save();
  process.exit(report.passed ? 0 : 1);
}
main().catch((e) => { report.limitations.push(e.message); step('error', { message: e.message }); process.exit(1); });
