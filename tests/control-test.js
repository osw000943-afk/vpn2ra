'use strict';

/* End-to-end tests for TikTunnel Control. No secrets are printed. */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn, spawnSync, execFileSync } = require('node:child_process');
const cdb = require('../control/db');
const envcfg = require('../config/runtime');
const cfg = envcfg.control;
const { ROOT } = cdb;
const RUNTIME = path.join(ROOT, 'tests', 'runtime');
fs.mkdirSync(RUNTIME, { recursive: true });
const BASE = `http://127.0.0.1:${cfg.app_port}`;
const SING_BOX = path.join(ROOT, 'bin', 'sing-box');
const hasSingBox = fs.existsSync(SING_BOX);
const results = [];

function rec(name, status, detail = '') {
  results.push({ name, status, detail });
  console.log(`${status.padEnd(6)} ${name}${detail ? ' — ' + detail : ''}`);
}
function check(name, c, detail = '') { rec(name, c ? 'PASS' : 'FAIL', detail); return !!c; }
function skip(name, why) { rec(name, 'SKIP', why); }

async function api(p, { method = 'GET', body, cookie, csrf } = {}) {
  const headers = {};
  if (body) headers['content-type'] = 'application/json';
  if (cookie) headers.cookie = cookie;
  if (csrf) headers['x-csrf-token'] = csrf;
  const r = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const sc = r.headers.get('set-cookie');
  const data = await r.json().catch(() => ({}));
  return { status: r.status, data, cookie: sc ? sc.split(';')[0] : cookie };
}
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }
function configUuids() {
  // The rendered core config only exists once sing-box is installed; a missing
  // file is an environment fact, not a test crash.
  try {
    const c = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'sing-box.json'), 'utf8'));
    return (c.inbounds[0].users || []).map((u) => u.uuid);
  } catch { return []; }
}
function parseVmess(uri) {
  return JSON.parse(Buffer.from(String(uri || '').slice('vmess://'.length), 'base64').toString('utf8'));
}
function curlVia(port, url) {
  const r = spawnSync('curl', ['-sS', '-m', '20', '-o', '/dev/null', '-w', '%{http_code} %{size_download}',
    '--socks5', `127.0.0.1:${port}`, url], { encoding: 'utf8' });
  return { ok: r.status === 0 && r.stdout.trim().startsWith('200'), out: r.stdout.trim() };
}

async function main() {
  console.log('=== TikTunnel Control E2E ===');
  const credFile = path.join(RUNTIME, 'test-credentials.json');
  let creds = {};
  if (fs.existsSync(credFile)) creds = JSON.parse(fs.readFileSync(credFile, 'utf8'));
  const adminUser = envcfg.adminUsername || 'admin';
  const adminPw = envcfg.adminPassword || '';
  const friendPw = process.env.TIKTUNNEL_TEST_FRIEND_PASSWORD || creds.friend || 'TestFriend!' + crypto.randomBytes(9).toString('base64url');
  creds = { friend: friendPw };
  fs.writeFileSync(credFile, JSON.stringify(creds, null, 2), { mode: 0o600 });

  const login = await api('/api/auth/login', { method: 'POST', body: { username: adminUser, password: adminPw } });
  check('admin login from .env', login.status === 200, `http=${login.status}`);
  let admin = { cookie: login.cookie, csrf: login.data.csrf };
  const me = await api('/api/auth/me', { cookie: admin.cookie });
  check('admin session valid', me.status === 200 && me.data.role === 'admin');

  const maxFriends = envcfg.maxUsers;
  for (let i = cdb.friendCount(); i < maxFriends; i++) {
    await api('/api/admin/users', { method: 'POST', cookie: admin.cookie, csrf: admin.csrf,
      body: { username: `friend${i + 1}`, display_name: `Friend ${i + 1}`, password: friendPw, quota_gb: 1 } });
  }
  const overLimit = await api('/api/admin/users', { method: 'POST', cookie: admin.cookie, csrf: admin.csrf,
    body: { username: 'friend_over_limit', display_name: 'Over limit', password: friendPw, quota_gb: 1 } });
  check(`friend limit enforced (max ${maxFriends})`, overLimit.status === 409);

  const users = (await api('/api/admin/users', { cookie: admin.cookie })).data.users.filter((u) => !u.revoked_at);
  check(`${maxFriends} friends exist`, users.length === maxFriends, `${users.length}`);
  check('UUIDs unique', new Set(users.map((u) => u.uuid)).size === maxFriends);
  for (const u of users) {
    const r = await api(`/api/admin/users/${u.id}/password`, { method: 'POST', cookie: admin.cookie, csrf: admin.csrf, body: { password: friendPw } });
    check(`password set for ${u.username}`, r.status === 200);
  }

  let f1 = await api('/api/auth/login', { method: 'POST', body: { username: users[0].username, password: friendPw } });
  let f2 = await api('/api/auth/login', { method: 'POST', body: { username: users[1].username, password: friendPw } });
  check('friend 1 login', f1.status === 200);
  check('friend 2 login', f2.status === 200);
  const denied = await api('/api/admin/users', { cookie: f1.cookie });
  check('friend cannot access admin API', denied.status === 401 || denied.status === 403, `http=${denied.status}`);
  const other = await api(`/api/admin/users/${users[1].id}`, { cookie: f1.cookie });
  check('friend cannot read other account', other.status === 401 || other.status === 403);

  const fme = await api('/api/friend/me', { cookie: f1.cookie });
  check('friend sees own data only', fme.status === 200 && fme.data.user.id === users[0].id);
  const fvpn = await api('/api/friend/vpn', { cookie: f2.cookie });
  check('friend VPN config generated', fvpn.status === 200 && String(fvpn.data.uri).startsWith('vmess://'), String(fvpn.data.mode));
  const exp = await fetch(BASE + '/api/friend/export', { headers: { cookie: f1.cookie } });
  const expBody = await exp.text();
  check('config file export works', exp.status === 200 && /^vmess:\/\//.test(expBody.trim()) &&
    /attachment; filename="tiktunnel-/.test(exp.headers.get('content-disposition') || ''));

  const devId = 'aB3xY9kLmN2pQ7rS';
  const imp = await api(`/api/friend/import?device=${devId}`, { cookie: f1.cookie });
  const impUri = parseVmess(imp.data.uri);
  const expectedHost = cfg.public_transport === 'ws'
    ? (cfg.public_https_host || cfg.tls_hostname) : cfg.public_tcp_host;
  const expectedPort = cfg.public_transport === 'ws' ? cfg.public_https_port : cfg.public_tcp_port;
  check('Shadowrocket import links issued', imp.status === 200 &&
    String(imp.data.links?.node || '').startsWith('shadowrocket://add/vmess://') &&
    String(imp.data.links?.subscription || '').startsWith('sub://') &&
    impUri.add === expectedHost && impUri.port === String(expectedPort));
  // A loopback/private SERVER_HOST must never be reported ready: the server
  // deliberately refuses to certify a non-public endpoint. Only assert the
  // ready flag when the configured endpoint is actually public.
  if (imp.data.endpoint_check?.private_host) {
    skip('Shadowrocket import marked ready', 'loopback/private endpoint (local test)');
  } else {
    check('Shadowrocket import marked ready', imp.data.ready === true);
  }
  const ping = await api('/api/net/ping', { cookie: f1.cookie });
  const dl = await fetch(BASE + '/api/net/download?bytes=262144', { headers: { cookie: f1.cookie } });
  const dlBuf = Buffer.from(await dl.arrayBuffer());
  check('real speed-test download endpoint', ping.status === 200 && dl.status === 200 && dlBuf.length === 262144);
  const up = await fetch(BASE + '/api/net/upload', { method: 'POST', headers: { cookie: f1.cookie, 'content-type': 'application/octet-stream' }, body: crypto.randomBytes(131072) });
  check('real speed-test upload endpoint', up.status === 200 && (await up.json()).received === 131072);
  const saved = await api('/api/friend/speedtest', { method: 'POST', cookie: f1.cookie, csrf: f1.data.csrf, body: {
    mode: 'vpn', verified: false, ping_ms: 12, jitter_ms: 2, packet_loss_pct: 0,
    download_mbps: 50, upload_mbps: 20, bytes_used: 393216, duration_s: 4, server: 'TikTunnel' } });
  check('speed test history saved', saved.status === 201);
  const hist = await api('/api/friend/speedtests?limit=5', { cookie: f1.cookie });
  check('speed test history readable', hist.status === 200 && hist.data.tests.some((t) => t.mode === 'vpn'));
  const fd = await api('/api/friend/devices', { cookie: f1.cookie });
  const ad = await api('/api/admin/devices', { cookie: admin.cookie });
  check('device endpoints RBAC', fd.status === 200 && ad.status === 200);
  const reg = await api('/api/friend/devices/register', { method: 'POST', cookie: f1.cookie, csrf: f1.data.csrf,
    body: { id: devId, name: 'iPhone · Safari', platform: 'iOS', kind: 'mobile', agent_hash: 'a1b2c3d4e5f60718', client_version: '2.3.0' } });
  const regRow = (await api('/api/friend/devices', { cookie: f1.cookie })).data.devices.find((d) => d.id === devId);
  check('device identity registration persists', reg.status === 200 && regRow && regRow.platform === 'iOS' &&
    regRow.kind === 'mobile' && regRow.name === 'iPhone · Safari');
  const sec = await api('/api/admin/security', { cookie: admin.cookie });
  check('security events recorded', sec.status === 200 && sec.data.events.some((e) => e.action === 'import_link_issued'));
  const rot = await api('/api/auth/login', { method: 'POST', cookie: f1.cookie,
    body: { username: users[0].username, password: friendPw } });
  check('session rotation invalidates old cookie', rot.status === 200 &&
    (await api('/api/auth/me', { cookie: f1.cookie })).status === 401);
  f1.cookie = rot.cookie;

  const parsed = parseVmess(fvpn.data.uri);
  check('VMess URI uses verified public endpoint', parsed.add === expectedHost && parsed.port === String(expectedPort), `${parsed.add}:${parsed.port}`);
  if (cfg.public_transport === 'tcp') {
    check('VMess URI uses TCP transport without TLS on public port',
      parsed.net === 'tcp' && parsed.tls === '');
  } else {
    check('VMess URI uses WebSocket transport with TLS',
      parsed.net === 'ws' && parsed.tls === 'tls');
  }

  const blobOut = fs.openSync(path.join(RUNTIME, 'control-blob.log'), 'a');
  const blob = spawn('python3', [path.join(ROOT, 'tests', 'blob-server.py')], { cwd: ROOT, detached: true, stdio: ['ignore', blobOut, blobOut] });
  blob.unref();
  await sleep(1800);

  function startClient(idx) {
    if (!hasSingBox) return null;
    const f = path.join(RUNTIME, `control-client-${idx}.json`);
    const outbound = {
      type: 'vmess', tag: 'p', server: '127.0.0.1', server_port: cfg.app_port,
      uuid: users[idx].uuid, security: 'auto', packet_encoding: 'xudp'
    };
    if (cfg.public_transport === 'ws') {
      const sub = cdb.getSubscription(users[idx].id);
      outbound.transport = {
        type: 'ws', path: sub.path,
        headers: { Host: cfg.public_https_host || cfg.tls_hostname || 'localhost' }
      };
      if (cfg.tls_enabled === true) {
        outbound.tls = { enabled: true, server_name: cfg.tls_hostname || cfg.public_https_host || 'localhost' };
        const ca = process.env.TIKTUNNEL_TEST_CA || path.join(RUNTIME, 'tls', 'ca.pem');
        if (fs.existsSync(ca)) outbound.tls.certificate_path = ca;
      }
    }
    fs.writeFileSync(f, JSON.stringify({
      log: { level: 'error', output: path.join(RUNTIME, `control-client-${idx}.log`) },
      inbounds: [{ type: 'socks', tag: 's', listen: '127.0.0.1', listen_port: 18700 + idx }],
      outbounds: [outbound],
      route: { rules: [], final: 'p' }
    }), { mode: 0o600 });
    const o = fs.openSync(path.join(RUNTIME, `control-client-${idx}-stdout.log`), 'a');
    const p = spawn(SING_BOX, ['run', '-c', f], { cwd: ROOT, detached: true, stdio: ['ignore', o, o] });
    // Without a listener a missing binary emits an unhandled 'error' event and
    // kills the whole test process instead of reporting a skip.
    p.on('error', () => {});
    p.unref();
    return p.pid;
  }
  const p1 = startClient(0);
  const p2 = startClient(1);
  await sleep(2000);

  if (!hasSingBox) {
    skip('real VMess/TCP traffic through port mux', 'bin/sing-box not installed');
    skip('traffic recorded from sing-box path', 'bin/sing-box not installed');
    skip('quota exhaustion enforced', 'bin/sing-box not installed');
    skip('exhausted UUID removed from sing-box', 'bin/sing-box not installed');
    skip('exhausted subscription blocked', 'bin/sing-box not installed');
  } else {
  await api(`/api/admin/users/${users[1].id}/quota`, { method: 'POST', cookie: admin.cookie, csrf: admin.csrf, body: { action: 'set', gb: 5 } });
  const before = cdb.getUser(users[1].id);
  const r1 = curlVia(18701, 'http://127.0.0.1:18082/blob.bin');
  check('real VMess/TCP traffic through port mux', r1.ok, r1.out);
  await sleep(2600);
  const after = cdb.getUser(users[1].id);
  check('traffic recorded from sing-box path', (after.used_upload + after.used_download) > (before.used_upload + before.used_download),
    `delta=${after.used_upload + after.used_download - before.used_upload - before.used_download}B`);

  const qs = await api(`/api/admin/users/${users[0].id}/quota`, { method: 'POST', cookie: admin.cookie, csrf: admin.csrf, body: { action: 'set', gb: 0.0005 } });
  curlVia(18700, 'http://127.0.0.1:18082/blob.bin');
  await sleep(12000);
  const exhausted = cdb.getUser(users[0].id);
  check('quota exhaustion enforced', exhausted.exhausted === 1 && exhausted.enabled === 0);
  check('exhausted UUID removed from sing-box', !configUuids().includes(cdb.getVpnClient(users[0].id).uuid));
  const blocked = await api(`/api/sub/${cdb.getSubscription(users[0].id).token}`,
    { cookie: f1.cookie });
  check('exhausted subscription blocked', blocked.status === 404);
  }
  await api(`/api/admin/users/${users[0].id}/quota`, { method: 'POST', cookie: admin.cookie, csrf: admin.csrf, body: { action: 'add', gb: 1 } });
  await api(`/api/admin/users/${users[0].id}/enable`, { method: 'POST', cookie: admin.cookie, csrf: admin.csrf });
  check('quota top-up restores account', cdb.getUser(users[0].id).exhausted === 0 &&
    (!hasSingBox || configUuids().includes(cdb.getVpnClient(users[0].id).uuid)));
  const notif = await api('/api/notifications?limit=20', { cookie: f1.cookie });
  check('notifications delivered from real events', notif.status === 200 && notif.data.items.some((n) => n.type === 'quota') && notif.data.unread > 0);
  const notifRead = await api('/api/notifications/read', { method: 'POST', cookie: f1.cookie, csrf: rot.data.csrf, body: {} });
  check('notifications mark-as-read works', notifRead.status === 200 && notifRead.data.unread === 0);
  const diag = await api('/api/diagnostics/run', { cookie: f1.cookie });
  check('network diagnostics returns real results', diag.status === 200 && diag.data.checks.length >= 10 &&
    diag.data.checks.some((c) => c.id === 'subscription') && diag.data.checks.some((c) => c.id === 'client_connectivity'));
  const tiktokDiag = diag.data.checks.find((c) => c.id === 'tiktok_reachability');
  check('tiktokv.com probe reports real HTTP status', !!tiktokDiag &&
    /tiktokv\.com/.test(tiktokDiag.detail) && /HTTP \d{3}|no_response/.test(tiktokDiag.detail));

  execFileSync('bash', [path.join(ROOT, 'scripts', 'restart.sh')], { cwd: ROOT, stdio: 'ignore' });
  await sleep(1500);
  const post = await api('/api/auth/login', { method: 'POST', body: { username: adminUser, password: adminPw } });
  check('recovery: backend restart, data kept', post.status === 200 && cdb.getUser(users[1].id).quota_bytes > 0);
  check('recovery: sing-box config restored', !hasSingBox || configUuids().length === maxFriends);
  const recSub = await api(`/api/sub/${cdb.getSubscription(users[1].id).token}`);
  check('recovery: subscription still valid', recSub.status === 200);

  for (const p of [p1, p2]) { try { process.kill(p, 'SIGTERM'); } catch {} }
  try { process.kill(blob.pid, 'SIGTERM'); } catch {}
  const pass = results.filter((r) => r.status === 'PASS').length;
  const fail = results.filter((r) => r.status === 'FAIL').length;
  console.log(`SUMMARY PASS=${pass} FAIL=${fail}`);
  fs.writeFileSync(path.join(ROOT, 'reports', 'runtime', 'control-tests.json'), JSON.stringify(results, null, 2) + '\n');
  process.exit(fail ? 1 : 0);
}
main().catch((e) => { console.error('control test error:', e.stack); process.exit(1); });
