'use strict';

/* Tests for the gaming profile and the SSRF-safe game ping probe. */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const cdb = require('../control/db');
const envcfg = require('../config/runtime');

const BASE = `http://127.0.0.1:${envcfg.control.app_port}`;
const results = [];
function check(name, cond, detail = '') {
  results.push({ name, ok: !!cond });
  console.log(`${cond ? 'PASS' : 'FAIL'}   ${name}${detail ? ' — ' + detail : ''}`);
  return !!cond;
}
async function api(p, { cookie, method = 'GET', body } = {}) {
  const h = cookie ? { cookie } : {};
  if (body) h['content-type'] = 'application/json';
  const r = await fetch(BASE + p, { method, headers: h, body: body ? JSON.stringify(body) : undefined });
  const data = await r.json().catch(() => ({}));
  const sc = r.headers.get('set-cookie');
  return { status: r.status, data, cookie: sc ? sc.split(';')[0] : undefined };
}

async function main() {
  console.log('=== Gaming profile + ping tests ===');
  const user = cdb.listUsers().find((u) => !u.revoked_at);
  if (!check('an active friend account exists', !!user)) return finish();
  const s = cdb.openSession(user.id, 'friend');
  const cookie = `tiktunnel_session=${s.id}`;

  const prof = await api('/api/friend/gaming/profile', { cookie });
  const p = prof.data;
  check('gaming profile endpoint works', prof.status === 200 && p.ok === true);
  const out = p.config?.outbounds?.[0] || {};
  check('outbound uses xudp for game UDP packets', out.packet_encoding === 'xudp');
  check('outbound resolves game hosts via local IPv4 DNS',
    out.domain_resolver === 'local-dns' && p.config?.dns?.strategy === 'ipv4_only');
  check('outbound keeps the account UUID', out.uuid === cdb.getVpnClient(user.id).uuid);
  check('tun MTU comes from gaming config', p.config?.inbounds?.[0]?.mtu === Number(envcfg.control.gaming_mtu),
    `mtu=${p.config?.inbounds?.[0]?.mtu}`);
  check('private LAN and DNS are routed direct',
    (p.config?.route?.rules || []).some((r) => r.ip_is_private === true && r.outbound === 'direct') &&
    (p.config?.route?.rules || []).some((r) => r.protocol === 'dns' && r.outbound === 'direct'));
  check('gaming profile never points to api24',
    !JSON.stringify(p.config || {}).includes('api24-normal-alisg.tiktokv.com'));
  check('gaming metadata is honest about ping',
    /không.*giảm ping|measure|Không tự hứa/i.test(JSON.stringify(p.meta || {})));

  const tmp = path.join(os.tmpdir(), `tiktunnel-gaming-${process.pid}.json`);
  fs.writeFileSync(tmp, JSON.stringify(p.config), { mode: 0o600 });
  const valid = spawnSync(path.join(cdb.ROOT, 'bin', 'sing-box'), ['check', '-c', tmp], { encoding: 'utf8' });
  check('sing-box accepts the gaming profile', valid.status === 0, (valid.stderr || '').trim().slice(0, 200));
  fs.unlinkSync(tmp);

  const privatePing = await api('/api/friend/game/ping?host=127.0.0.1&port=80', { cookie });
  check('private host is rejected (SSRF guard)', privatePing.status === 400 && privatePing.data.error === 'host_not_public');
  const localName = await api('/api/friend/game/ping?host=localhost&port=80', { cookie });
  check('localhost is rejected (SSRF guard)', localName.status === 400 && localName.data.error === 'host_not_public');
  const badPort = await api('/api/friend/game/ping?host=1.1.1.1&port=99999', { cookie });
  check('invalid port is rejected', badPort.status === 400 && badPort.data.error === 'invalid_port');

  const ping = await api('/api/friend/game/ping?host=1.1.1.1&port=443&samples=5', { cookie });
  check('public TCP game ping returns real samples', ping.status === 200 && ping.data.samples?.length === 5,
    `avg=${ping.data.avg_ms ?? '-'} ms loss=${ping.data.packet_loss_pct ?? '-'}%`);
  check('ping result labels what it measures', /TCP connect/i.test(ping.data.note || ''));

  const servers = await api('/api/friend/servers', { cookie });
  check('server list has uset and gaming nodes', servers.status === 200 &&
    servers.data.servers?.map((x) => x.id).join(',') === 'uset,gaming');
  check('server list never selects api24', !JSON.stringify(servers.data.servers || []).includes('api24-normal-alisg.tiktokv.com'));
  check('server list offers IPv4 fallback URI',
    servers.data.servers?.every((x) => {
      if (!x.uri_ip) return false;
      const u = new URL(x.uri_ip);
      return u.searchParams.get('type') !== 'ws' || u.searchParams.get('host') === envcfg.control.public_tcp_host;
    }));

  const full = await api('/api/vpn/config', { cookie });
  const dnsServers = full.data.full_tunnel?.dns?.servers || [];
  check('full-tunnel DNS has fallback resolvers', dnsServers.length >= 3, `servers=${dnsServers.length}`);
  check('full-tunnel routes private networks direct',
    (full.data.full_tunnel?.route?.rules || []).some((r) => r.ip_is_private === true && r.outbound === 'direct'));
  check('full-tunnel uses tuned MTU', full.data.full_tunnel?.inbounds?.[0]?.mtu === Number(envcfg.control.tun_mtu),
    `mtu=${full.data.full_tunnel?.inbounds?.[0]?.mtu}`);

  const adminLogin = await api('/api/auth/login', {
    method: 'POST', body: { username: envcfg.adminUsername || 'admin', password: envcfg.adminPassword }
  });
  if (check('admin login for destination log', adminLogin.status === 200)) {
    const uuid = cdb.getVpnClient(user.id).uuid;
    const clientPath = path.join(cdb.ROOT, 'tests', 'runtime', 'gaming-dest-client.json');
    fs.writeFileSync(clientPath, JSON.stringify({
      log: { level: 'error', output: path.join(cdb.ROOT, 'tests', 'runtime', 'gaming-dest-client.log') },
      inbounds: [{ type: 'socks', tag: 's', listen: '127.0.0.1', listen_port: 18777 }],
      outbounds: [{ type: 'vmess', tag: 'p', server: '127.0.0.1', server_port: Number(envcfg.control.app_port),
        uuid, security: 'auto', packet_encoding: 'xudp' }],
      route: { rules: [], final: 'p' }
    }), { mode: 0o600 });
    const out = fs.openSync(path.join(cdb.ROOT, 'tests', 'runtime', 'gaming-dest-stdout.log'), 'a');
    const child = spawn(path.join(cdb.ROOT, 'bin', 'sing-box'), ['run', '-c', clientPath], { cwd: cdb.ROOT, detached: true, stdio: ['ignore', out, out] });
    for (let i = 0; i < 30; i++) {
      const r = spawnSync('python3', ['-c', 'import socket;s=socket.create_connection(("127.0.0.1",18777),0.3);s.close()']);
      if (r.status === 0) break;
      await new Promise((r2) => setTimeout(r2, 150));
    }
    spawnSync('curl', ['-sS', '-k', '-m', '10', '-o', '/dev/null', '--socks5', '127.0.0.1:18777', 'https://1.1.1.1/']);
    try { process.kill(child.pid, 'SIGTERM'); } catch {}
    await new Promise((r) => setTimeout(r, 400));
    const log = await api('/api/admin/destination-log?limit=20', { cookie: adminLogin.cookie });
    check('destination log records visited IP:port',
      log.status === 200 && log.data.lines?.some((l) => /dest=1\.1\.1\.1:443/.test(l)));
    check('destination log explicitly limits scope',
      /Không ghi URL|không ghi URL/i.test(log.data.note || ''));
  }

  const app = fs.readFileSync(path.join(cdb.ROOT, 'web', 'app.js'), 'utf8');
  check('UI has Servers/Gaming tabs and Logs tab',
    app.includes("'Servers': servers") && app.includes("'Gaming': gaming") && app.includes("'Logs': logs") &&
    app.includes('/api/friend/servers'));

  finish();
}
function finish() {
  const pass = results.filter((r) => r.ok).length;
  const fail = results.length - pass;
  console.log(`SUMMARY PASS=${pass} FAIL=${fail}`);
  process.exit(fail ? 1 : 0);
}
main().catch((e) => { console.error(e.stack || e); process.exit(1); });
