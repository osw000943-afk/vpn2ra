'use strict';

/* End-to-end regression for the WS authentication path.
 *
 * The global wrapper used to REPLACE the client WS path, which dropped the
 * per-user token and made every wrapped tunnel fail authentication right after
 * the handshake. This test proves the server accepts a wrapped path
 * (/vpn/wrapped/vpn/<token>) exactly like the legacy /vpn/<token> form, and
 * still rejects a wrapped path without a token.
 *
 * Runs an isolated control-server instance on test ports with a copy of the
 * database. No sing-box is required: the WS upgrade (and therefore the auth
 * decision) happens before the upstream core is dialled.
 */

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const RUNTIME = path.join(ROOT, 'tests', 'runtime');
fs.mkdirSync(RUNTIME, { recursive: true });

const APP_PORT = 24952;
const INTERNAL_PORT = 24950;
const DB_SRC = path.join(ROOT, 'database', 'control.db');
const DB_COPY = path.join(RUNTIME, 'wrapper-e2e.db');
const ADMIN_PASSWORD = 'WrapperE2E!2026';

const results = [];
function check(name, condition, detail = '') {
  results.push({ name, status: condition ? 'PASS' : 'FAIL', detail });
  console.log(`${condition ? 'PASS  ' : 'FAIL  '}${name}${detail ? ' — ' + detail : ''}`);
}
function skip(name, why) {
  results.push({ name, status: 'SKIP', detail: why });
  console.log(`SKIP  ${name} — ${why}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

if (!fs.existsSync(DB_SRC)) {
  skip('wrapper token e2e', 'database/control.db missing');
  process.exit(0);
}
fs.copyFileSync(DB_SRC, DB_COPY);

process.env.ADMIN_USERNAME = 'admin';
process.env.ADMIN_PASSWORD = ADMIN_PASSWORD;
process.env.SERVER_HOST = 'localhost';
process.env.TIKTUNNEL_PUBLIC_HTTPS_HOST = 'localhost';
process.env.TIKTUNNEL_PUBLIC_HTTPS_PORT = String(APP_PORT);
process.env.TIKTUNNEL_APP_PORT = String(APP_PORT);
process.env.TIKTUNNEL_INTERNAL_PORT = String(INTERNAL_PORT);
process.env.TIKTUNNEL_SINGBOX_WS_PORT = '24954';
process.env.TIKTUNNEL_VMESS_TCP_PORT = '24955';
process.env.TIKTUNNEL_PORT_MUX = '0';
process.env.TIKTUNNEL_DB_PATH = DB_COPY;
process.env.TIKTUNNEL_NO_WATCHDOG = '1';
process.env.TIKTUNNEL_REQUIRE_PUBLIC_ENDPOINT = '0';
process.env.PUBLIC_TRANSPORT = 'ws';

const WebSocket = require('ws');
const cdb = require('../control/db');

function wsAttempt(wsPath, timeoutMs = 4000) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (v) => { if (!settled) { settled = true; try { ws.terminate(); } catch {} resolve(v); } };
    const ws = new WebSocket(`ws://127.0.0.1:${INTERNAL_PORT}${wsPath}`, { perMessageDeflate: false });
    const timer = setTimeout(() => done({ ok: false, reason: 'timeout' }), timeoutMs);
    ws.on('open', () => { clearTimeout(timer); done({ ok: true }); });
    ws.on('unexpected-response', (_req, res) => { clearTimeout(timer); done({ ok: false, reason: `http_${res.statusCode}` }); });
    ws.on('error', (e) => { clearTimeout(timer); done({ ok: false, reason: e.code || e.message }); });
    ws.on('close', () => { clearTimeout(timer); done({ ok: false, reason: 'closed' }); });
  });
}

async function waitHealth(ms = 12000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(`http://127.0.0.1:${INTERNAL_PORT}/health`);
      if (r.ok) return true;
    } catch {}
    await sleep(300);
  }
  return false;
}

(async () => {
  const child = spawn(process.execPath, [path.join(ROOT, 'control', 'server.js')], {
    cwd: ROOT, detached: true, stdio: ['ignore', 'ignore', 'ignore']
  });
  child.unref();
  let up = await waitHealth();
  check('isolated control server starts', up, `port=${INTERNAL_PORT}`);
  if (!up) {
    results.push({ name: 'wrapper token e2e', status: 'BLOCKED', detail: 'server did not start' });
    fs.writeFileSync(path.join(RUNTIME, 'wrapper-token-e2e.json'), JSON.stringify(results, null, 2) + '\n');
    process.exit(1);
  }

  const user = cdb.activeVpnUsers().find((u) => {
    if (!u || u.revoked_at || u.enabled !== 1 || u.exhausted === 1) return false;
    if ((u.quota_bytes || 0) > 0 && (u.used_upload || 0) + (u.used_download || 0) >= u.quota_bytes) return false;
    if (u.expires_at && Date.parse(u.expires_at) <= Date.now()) return false;
    return true;
  });
  const sub = user && cdb.getSubscription(user.id);
  if (!sub) {
    skip('wrapper token e2e checks', 'no active subscription in the test database');
  } else {
    const legacy = await wsAttempt(`/vpn/${sub.token}`);
    check('legacy /vpn/<token> upgrade is accepted', legacy.ok === true, legacy.reason || '');
    const wrapped = await wsAttempt(`/vpn/wrapped/vpn/${sub.token}`);
    check('wrapped /vpn/wrapped/vpn/<token> upgrade is accepted', wrapped.ok === true, wrapped.reason || '');
    const noToken = await wsAttempt('/vpn/wrapped');
    check('wrapped path without a token is rejected', noToken.ok === false, noToken.reason || '');
    const bogus = await wsAttempt('/vpn/wrapped/vpn/not-a-real-token');
    check('wrapped path with an unknown token is rejected', bogus.ok === false, bogus.reason || '');
    const deviceId = 'aB3xY9kLmN2pQ7rS';
    const withDevice = await wsAttempt(`/vpn/wrapped/vpn/${sub.token}.${deviceId}`);
    check('wrapped path keeps the device suffix working', withDevice.ok === true, withDevice.reason || '');
    if (withDevice.ok) {
      await sleep(300);
      check('device suffix is registered', !!cdb.getDevice(user.id, deviceId));
    }
  }

  try { process.kill(-child.pid, 'SIGTERM'); } catch {}
  try { process.kill(child.pid, 'SIGTERM'); } catch {}
  const fail = results.filter((r) => r.status === 'FAIL').length;
  console.log(`SUMMARY PASS=${results.filter((r) => r.status === 'PASS').length} FAIL=${fail}`);
  fs.writeFileSync(path.join(RUNTIME, 'wrapper-token-e2e.json'), JSON.stringify(results, null, 2) + '\n');
  process.exit(fail ? 1 : 0);
})();
