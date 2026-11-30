'use strict';

/* Long-running VPN stability harness.
 *
 * Default: 1-minute smoke so CI can run it.
 * Six-hour soak: TIKTUNNEL_LONG_RUN_MINUTES=360 node tests/stability-longrun-test.js
 *
 * It uses a real sing-box VMess client against the local port-mux and records
 * success/latency/RSS/FD/conntrack samples. No synthetic traffic data. */

const fs = require('node:fs');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const cdb = require('../control/db');

const ROOT = path.resolve(__dirname, '..');
const tmp = path.join(ROOT, 'reports', 'runtime', 'longrun');
fs.mkdirSync(tmp, { recursive: true });
const minutes = Math.max(1, Number(process.env.TIKTUNNEL_LONG_RUN_MINUTES || 1));
const idleMinutes = Math.max(0, Number(process.env.TIKTUNNEL_IDLE_MINUTES || 0));
const sampleMs = Math.max(2000, Number(process.env.TIKTUNNEL_SAMPLE_MS || 10000));
const runtime = require('../config/runtime');
const publicPort = Number(process.env.TIKTUNNEL_APP_PORT || runtime.control.app_port || 23952);
const socksPort = 11081 + Math.floor(Math.random() * 500);
const bin = path.join(ROOT, 'bin', 'sing-box');
const report = {
  generated_at: new Date().toISOString(),
  duration_minutes: minutes,
  idle_minutes: idleMinutes,
  public_endpoint: `127.0.0.1:${publicPort}`,
  samples: [],
  events: [],
  limitations: []
};
const write = () => fs.writeFileSync(path.join(tmp, 'latest.json'), JSON.stringify(report, null, 2) + '\n');
const log = (kind, detail) => { report.events.push({ at: new Date().toISOString(), kind, detail }); console.log(`${kind}: ${detail}`); write(); };

function clientConfig() {
  const u = cdb.listUsers().find((x) => x.username === 'friend1') || cdb.listActiveUsers()[0];
  const v = u && cdb.getVpnClient(u.id);
  if (!v) throw new Error('no VPN client available for the soak test');
  return {
    log: { level: 'warn', output: path.join(tmp, 'client.log') },
    inbounds: [{ type: 'socks', tag: 'socks-in', listen: '127.0.0.1', listen_port: socksPort }],
    outbounds: [{ type: 'vmess', tag: 'proxy', server: '127.0.0.1', server_port: publicPort,
      uuid: v.uuid, security: 'auto', alter_id: 0 }],
    route: { rules: [], final: 'proxy' }
  };
}

function probe() {
  const url = process.env.TIKTUNNEL_PROBE_URL || 'https://www.google.com/generate_204';
  const r = spawnSync('curl', ['-sS', '-o', '/dev/null', '-w', '%{http_code} %{size_download} %{size_upload} %{time_total}',
    '--max-time', '8', '--socks5-hostname', `127.0.0.1:${socksPort}`, url], { encoding: 'utf8' });
  const parts = String(r.stdout || '').trim().split(' ');
  return { ok: r.status === 0 && (parts[0] === '200' || parts[0] === '204'), http: parts[0],
    bytes_down: Number(parts[1] || 0), bytes_up: Number(parts[2] || 0),
    seconds: Number(parts[3] || 0), error: r.status === 0 ? '' : String(r.stderr || '').trim().slice(0, 160) };
}
function uploadProbe() {
  const url = process.env.TIKTUNNEL_UPLOAD_URL || 'https://httpbin.org/post';
  const r = spawnSync('curl', ['-sS', '-o', '/dev/null', '-w', '%{http_code} %{size_upload}', '--max-time', '8',
    '--data-binary', 'tiktunnel-soak', '--socks5-hostname', `127.0.0.1:${socksPort}`, url], { encoding: 'utf8' });
  const p = String(r.stdout || '').trim().split(' ');
  return { ok: r.status === 0 && p[0] === '200', http: p[0], bytes_up: Number(p[1] || 0),
    error: r.status === 0 ? '' : String(r.stderr || '').trim().slice(0, 120) };
}

function resources() {
  const rss = (() => { try { return Number(fs.readFileSync('/proc/self/status', 'utf8').match(/VmRSS:\s+(\d+)/)[1]); } catch { return null; } })();
  return {
    api_rss_kb: rss,
    fd_count: (() => { try { return fs.readdirSync('/proc/self/fd').length; } catch { return null; } })(),
    conntrack_count: (() => { try { return Number(fs.readFileSync('/proc/sys/net/nf_conntrack_count', 'utf8').trim()); } catch { return null; } })(),
    observed_open: (() => {
      const f = path.join(ROOT, 'logs', 'mux-status.json');
      try { return JSON.parse(fs.readFileSync(f, 'utf8')).connections?.active ?? null; } catch { return null; }
    })(),
    mux: (() => {
      try {
        const s = JSON.parse(fs.readFileSync(path.join(ROOT, 'logs', 'mux-status.json'), 'utf8'));
        return { vmess_open: s.connections?.vmess_open ?? null, vmess_total: s.connections?.vmess ?? null,
          rejected: s.connections?.rejected ?? null, tls_rejected: s.tls?.rejected ?? null };
      } catch { return null; }
    })(),
    upload: uploadProbe()
  };
}

async function main() {
  if (!fs.existsSync(bin)) { report.limitations.push('sing-box binary missing'); log('SKIP', 'sing-box binary unavailable'); return finish(0); }
  const cfgPath = path.join(tmp, `client-${Date.now()}.json`);
  fs.writeFileSync(cfgPath, JSON.stringify(clientConfig(), null, 2), { mode: 0o600 });
  const chk = spawnSync(bin, ['check', '-c', cfgPath], { encoding: 'utf8' });
  if (chk.status !== 0) { report.limitations.push('client config invalid: ' + chk.stderr); log('FAIL', 'client config invalid'); return finish(1); }
  const client = spawn(bin, ['run', '-c', cfgPath], { stdio: ['ignore', 'ignore', 'pipe'] });
  client.stderr.on('data', (b) => log('client', String(b).trim().slice(0, 200)));
  await new Promise((r) => setTimeout(r, 1500));
  const baseline = probe();
  if (!baseline.ok) { report.limitations.push('baseline VPN probe failed: ' + baseline.error); log('FAIL', 'baseline probe failed'); client.kill(); return finish(1); }
  log('INFO', `baseline ok http=${baseline.http} latency=${baseline.seconds}s`);

  const deadline = Date.now() + minutes * 60 * 1000;
  const idleUntil = idleMinutes ? Date.now() + idleMinutes * 60 * 1000 : 0;
  let failures = 0;
  while (Date.now() < deadline) {
    const idle = Date.now() < idleUntil;
    const result = idle ? { ok: null, idle: true } : probe();
    const sample = { at: new Date().toISOString(), ...result, ...resources() };
    report.samples.push(sample);
    if (!idle && !result.ok) { failures++; log('FAIL', `probe failed http=${result.http} ${result.error}`); }
    write();
    await new Promise((r) => setTimeout(r, sampleMs));
  }
  const final = probe();
  report.final_probe = final;
  report.passed = failures === 0 && final.ok;
  if (idleMinutes) report.idle_recovery = final.ok ? 'recovered after idle' : 'failed after idle';
  client.kill();
  log(report.passed ? 'PASS' : 'FAIL', `soak finished: ${report.samples.length} samples, failures=${failures}`);
  finish(report.passed ? 0 : 1);
}

function finish(code) {
  write();
  const jsonPath = path.join(tmp, `run-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
  fs.writeFileSync(jsonPath, JSON.stringify(report, null, 2) + '\n');
  console.log(`report: ${path.relative(ROOT, jsonPath)}`);
  process.exit(code);
}

main().catch((e) => { report.limitations.push(e.message); log('ERROR', e.message); finish(1); });
