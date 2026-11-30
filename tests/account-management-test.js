'use strict';

/* Tests for the new account-management and realtime UI features:
   unlimited-by-default quota, bulk unlimited, permanent admin delete,
   friend self-delete, and live SSE streams with measured speed data. */

const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');
const cdb = require('../control/db');
const envcfg = require('../config/runtime');
const fs = require('node:fs');
const path = require('node:path');

const BASE = `http://127.0.0.1:${envcfg.control.app_port}`;
const results = [];
function check(name, cond, detail = '') {
  results.push({ name, ok: !!cond });
  console.log(`${cond ? 'PASS' : 'FAIL'}   ${name}${detail ? ' — ' + detail : ''}`);
  return !!cond;
}
async function api(p, { method = 'GET', body, cookie, csrf } = {}) {
  const h = {};
  if (body) h['content-type'] = 'application/json';
  if (cookie) h.cookie = cookie;
  if (csrf) h['x-csrf-token'] = csrf;
  const r = await fetch(BASE + p, { method, headers: h, body: body ? JSON.stringify(body) : undefined });
  const sc = r.headers.get('set-cookie');
  const data = await r.json().catch(() => ({}));
  return { status: r.status, data, cookie: sc ? sc.split(';')[0] : cookie };
}
function createTemp(prefix, password = 'TempPass123!') {
  const username = `${prefix}_${Date.now()}_${Math.floor(Math.random() * 1000)}`;
  return cdb.createFriend({
    username, displayName: 'Temp',
    passwordHash: bcrypt.hashSync(password, 10), quotaBytes: 0
  });
}
function relatedRows(userId) {
  const tables = ['vpn_clients', 'subscriptions', 'traffic_usage', 'quota_history',
    'connection_sessions', 'devices', 'speed_tests', 'api_tokens', 'sessions', 'notifications', 'carrier_reports'];
  const out = {};
  for (const t of tables) {
    try { out[t] = cdb.db.prepare(`SELECT COUNT(*) AS n FROM ${t} WHERE user_id=?`).get(userId).n; }
    catch { out[t] = 0; }
  }
  return out;
}

async function readSse(cookie, pathName) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const r = await fetch(BASE + pathName, { headers: { cookie }, signal: controller.signal });
    if (!r.ok) return { status: r.status, text: '' };
    const reader = r.body.getReader();
    const dec = new TextDecoder();
    let text = '';
    while (text.length < 1200) {
      const { value, done } = await reader.read();
      if (done) break;
      text += dec.decode(value, { stream: true });
      if (text.includes('event: update')) break;
    }
    await reader.cancel();
    return { status: r.status, text };
  } finally { clearTimeout(timer); }
}

async function main() {
  console.log('=== Account management + realtime UI tests ===');
  check('default quota config is unlimited', Number(envcfg.control.default_quota_gb || 0) === 0,
    `default_quota_gb=${envcfg.control.default_quota_gb}`);

  const login = await api('/api/auth/login', { method: 'POST', body: { username: envcfg.adminUsername || 'admin', password: envcfg.adminPassword } });
  if (!check('admin login', login.status === 200)) return finish();
  const admin = { cookie: login.cookie, csrf: login.data.csrf };

  const before = cdb.listUsers().map((u) => ({ id: u.id, quota_bytes: u.quota_bytes, exhausted: u.exhausted }));
  const temp1 = createTemp('permadel');
  const temp2 = createTemp('selfdel');
  try {
    const vpnStatus = await api('/api/admin/vpn/status', { cookie: admin.cookie });
    if (vpnStatus.status === 200 && !(vpnStatus.data.dev_controls === true && vpnStatus.data.public_endpoint?.private_host)) {
      const lifecycle = await api('/api/admin/vpn/start', { method: 'POST', cookie: admin.cookie, csrf: admin.csrf, body: {} });
      const health = await api('/api/admin/vpn/health', { cookie: admin.cookie });
      check('production/private-control gate blocks local VPN lifecycle scripts', lifecycle.status === 404 &&
        lifecycle.data.error === 'dev_controls_disabled' && health.status === 404 && health.data.error === 'dev_controls_disabled');
    } else {
      check('local VPN lifecycle APIs are explicitly marked development-only', vpnStatus.data.dev_controls === true &&
        vpnStatus.data.public_endpoint?.private_host === true);
    }
    const liveAdmin = await api('/api/admin/live-users?page=1&page_size=20', { cookie: admin.cookie });
    check('admin live-user list is session-backed and paginated', liveAdmin.status === 200 &&
      Array.isArray(liveAdmin.data.users) && liveAdmin.data.page === 1 && liveAdmin.data.page_size === 20 &&
      liveAdmin.data.users.some((u) => u.id === temp2.id));
    const liveFriendSession = cdb.openSession(temp2.id, 'friend');
    const liveFriend = await api('/api/admin/live-users', { cookie: `tiktunnel_session=${liveFriendSession.id}` });
    check('friend cannot read admin live-user list', liveFriend.status === 401 || liveFriend.status === 403);
    const privileged = await api('/api/admin/live-users?include_privileged=1', { cookie: admin.cookie });
    const privilegedRow = privileged.data.users?.find((u) => u.privileged);
    check('privileged account label contains no identifying credentials', !!privilegedRow &&
      privilegedRow.username === null && !('uuid' in privilegedRow) && !('token' in privilegedRow) && !('email' in privilegedRow));

    // Bulk unlimited
    const refused = await api('/api/admin/users/quota/unlimited-all', { method: 'POST', cookie: admin.cookie, csrf: admin.csrf, body: {} });
    check('bulk unlimited requires confirmation', refused.status === 400 && refused.data.error === 'confirmation_required');
    const bulk = await api('/api/admin/users/quota/unlimited-all', { method: 'POST', cookie: admin.cookie, csrf: admin.csrf, body: { confirm: true } });
    check('bulk unlimited updates every active account', bulk.status === 200 && bulk.data.affected >= before.length,
      `affected=${bulk.data.affected}`);
    check('all active accounts now have quota 0', cdb.listUsers().filter((u) => !u.revoked_at).every((u) => u.quota_bytes === 0 && u.exhausted === 0));

    // Admin permanent delete
    const missing = await api('/api/admin/users/999999/permanent', { method: 'DELETE', cookie: admin.cookie, csrf: admin.csrf });
    check('permanent delete returns 404 for unknown user', missing.status === 404);
    const del = await api(`/api/admin/users/${temp1.id}/permanent`, { method: 'DELETE', cookie: admin.cookie, csrf: admin.csrf });
    check('admin permanent delete succeeds', del.status === 200 && del.data.deleted?.id === temp1.id);
    check('deleted user row is gone', !cdb.getUser(temp1.id));
    const rows = relatedRows(temp1.id);
    check('all related account rows are gone', Object.values(rows).every((n) => n === 0), JSON.stringify(rows));
    check('deleted UUID is not in active VPN users', !cdb.activeVpnUsers().some((u) => u.id === temp1.id));

    // Friend self-delete
    const friendSesh = cdb.openSession(temp2.id, 'friend');
    const fc = `tiktunnel_session=${friendSesh.id}`;
    const wrong = await api('/api/friend/account', { method: 'DELETE', cookie: fc, csrf: friendSesh.csrf,
      body: { password: 'WrongPass123!', confirm: true } });
    check('self-delete rejects wrong password', wrong.status === 401 && wrong.data.error === 'invalid_password');
    const noConfirm = await api('/api/friend/account', { method: 'DELETE', cookie: fc, csrf: friendSesh.csrf,
      body: { password: 'TempPass123!' } });
    check('self-delete requires explicit confirmation', noConfirm.status === 400 && noConfirm.data.error === 'confirmation_required');
    const self = await api('/api/friend/account', { method: 'DELETE', cookie: fc, csrf: friendSesh.csrf,
      body: { password: 'TempPass123!', confirm: true } });
    check('friend self-delete succeeds', self.status === 200 && self.data.deleted?.id === temp2.id);
    check('self-deleted user row is gone', !cdb.getUser(temp2.id));
    check('self-deleted related rows are gone', Object.values(relatedRows(temp2.id)).every((n) => n === 0));

    // Realtime streams
    const active = cdb.listUsers().find((u) => !u.revoked_at);
    const fs2 = cdb.openSession(active.id, 'friend');
    const friendStream = await readSse(`tiktunnel_session=${fs2.id}`, '/api/friend/stream');
    check('friend SSE stream sends ready + measured update',
      friendStream.status === 200 && friendStream.text.includes('event: ready') && friendStream.text.includes('event: update') &&
      /"down_bps"/.test(friendStream.text) && /"used_bytes"/.test(friendStream.text));
    const adminStream = await readSse(admin.cookie, '/api/admin/stream');
    check('admin SSE stream sends ready + server metrics',
      adminStream.status === 200 && adminStream.text.includes('event: ready') && adminStream.text.includes('event: update') &&
      /"cpu_pct"/.test(adminStream.text));
  } finally {
    // Restore quotas changed by the bulk test.
    for (const x of before) {
      try { cdb.db.prepare('UPDATE users SET quota_bytes=?, exhausted=? WHERE id=?').run(x.quota_bytes, x.exhausted, x.id); } catch {}
    }
    for (const t of [temp1, temp2]) { try { if (cdb.getUser(t.id)) cdb.deleteFriend(t.id, 'test-cleanup'); } catch {} }
  }

  // Static UI wiring checks (the browser bundle is served from these files).
  const app = fs.readFileSync(path.join(cdb.ROOT, 'web', 'app.js'), 'utf8');
  const css = fs.readFileSync(path.join(cdb.ROOT, 'web', 'style.css'), 'utf8');
  check('UI uses friend realtime stream and live speed chart', app.includes('/api/friend/stream') && app.includes('live-speed-chart'));
  check('UI uses admin realtime stream and chart', app.includes('/api/admin/stream') && app.includes('monitor-speed-chart'));
  check('UI exposes permanent delete and bulk unlimited', app.includes('/permanent') && app.includes('quota/unlimited-all'));
  check('UI wires data-backed quota, network path and live users', app.includes('usageMeterHtml(') &&
    app.includes("api('/api/network/path'") && app.includes('/api/admin/live-users?') && app.includes('Live Users'));
  check('UI create form defaults quota to unlimited', /id="nq"[^>]*value="0"/.test(app));
  check('new responsive shell styles are present', css.includes('.sidebar') && css.includes('.live-chip') &&
    css.includes('.chart-card') && css.includes('.path-summary') && css.includes('.usage-ring'));

  finish();
}
function finish() {
  const pass = results.filter((r) => r.ok).length;
  const fail = results.length - pass;
  console.log(`SUMMARY PASS=${pass} FAIL=${fail}`);
  process.exit(fail ? 1 : 0);
}
main().catch((e) => { console.error(e.stack || e); process.exit(1); });
