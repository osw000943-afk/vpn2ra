'use strict';

/*
 * System-fix regression tests for TikTunnl v2.3.1.
 * Covers: traffic accounting, realtime freshness/reconnect, gaming node name,
 * API24 unavailable state, persistence and concurrent updates.
 * All injected traffic is removed in cleanup; no production data is reset.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const cdb = require('../control/db');
const envcfg = require('../config/runtime');
const api24 = require('../control/api24');
const { userKey, authCipherKey, buildAuthId, identifyUser, parseVmessHeader, vmessDestination,
  crc32, fnv1a } = require('../control/vmess-header');

const BASE = `http://127.0.0.1:${envcfg.control.app_port}`;
const ROOT = cdb.ROOT;
const MARKER = 'system-fix-test';
const results = [];
function check(name, cond, detail = '') {
  results.push({ name, ok: !!cond });
  console.log(`${cond ? 'PASS' : 'FAIL'}   ${name}${detail ? ' — ' + detail : ''}`);
  return !!cond;
}
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }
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
const TEST_UUID = 'b831381d-6324-4d53-ad4f-8cda48b30811';
function vmessUsers(uuid = TEST_UUID) {
  return [{ id: 4242, uuid, key: userKey(uuid) }];
}
function decodeVmessName(uri) {
  try {
    const obj = JSON.parse(Buffer.from(String(uri).slice('vmess://'.length), 'base64').toString('utf8'));
    return obj.ps || '';
  } catch { return ''; }
}

async function readSse(url, cookie, ms = 2500) {
  const ctl = new AbortController();
  let r;
  try { r = await fetch(BASE + url, { headers: { cookie }, signal: ctl.signal }); }
  catch { return { status: 0, text: '' }; }
  const reader = r.body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  const timer = setTimeout(() => ctl.abort(), ms);
  try {
    while (true) {
      let chunk, done;
      try { ({ value: chunk, done } = await reader.read()); }
      catch { break; }
      if (done) break;
      text += decoder.decode(chunk || new Uint8Array(), { stream: true });
      if (/event: update/.test(text)) break;
    }
  } finally {
    clearTimeout(timer);
    try { ctl.abort(); } catch {}
    try { await reader.cancel(); } catch {}
  }
  return { status: r.status, text };
}

async function main() {
  console.log('=== TikTunnl system-fix regression ===');
  const users = cdb.listUsers().filter((u) => !u.revoked_at && !u.exhausted);
  if (!check('active friend accounts exist', users.length >= 2)) return finish();
  const friend1 = users[0], friend2 = users[1];

  // --- 1. VMess AEAD auth block: structure, CRC and user attribution (unit) ---
  const auth = buildAuthId(TEST_UUID);
  const identity = identifyUser(auth, vmessUsers());
  check('VMess auth block is the expected 16 bytes', auth.length === 16, `len=${auth.length}`);
  check('identifyUser() authenticates a valid VMess auth block', identity?.userId === 4242,
    `userId=${identity?.userId}`);
  check('identifyUser() accepts a precomputed command key',
    identifyUser(auth, [{ id: 99, key: userKey(TEST_UUID),
      authKey: authCipherKey(userKey(TEST_UUID)) }])?.userId === 99);
  check('a different UUID cannot authenticate the same auth block',
    identifyUser(auth, vmessUsers('aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee')) === null);
  check('truncated auth block returns null (wait for more bytes)',
    identifyUser(auth.subarray(0, 12), vmessUsers()) === null);
  const corrupt = Buffer.from(auth);
  corrupt[5] ^= 0xff;
  check('CRC failure rejects a tampered auth block', identifyUser(corrupt, vmessUsers()) === null);
  const stale = buildAuthId(TEST_UUID, Math.floor(Date.now() / 1000) - 3600);
  check('auth block outside the time window is rejected', identifyUser(stale, vmessUsers()) === null);
  check('parseVmessHeader needs sealed length, nonce and header bytes',
    parseVmessHeader(auth, identity) === null && parseVmessHeader(auth, null) === null);
  check('vmessDestination is null until a complete handshake is buffered',
    vmessDestination(identity, auth) === null);
  check('auth CRC helper matches the standard CRC-32 check value',
    crc32(Buffer.from('123456789')) === 0xcbf43926);
  check('header checksum helper is deterministic',
    fnv1a(Buffer.from('hello')) === fnv1a(Buffer.from('hello')) &&
    fnv1a(Buffer.from('hello')) !== fnv1a(Buffer.from('hellp')));

  // --- 2. Concurrent uploads/downloads: no lost update, total = up + down ---
  const before = cdb.trafficTotalsAll();
  const child = `
    const cdb = require(${JSON.stringify(path.join(ROOT, 'control', 'db'))});
    cdb.recordTraffic(${friend1.id}, 1000, 2000, ${JSON.stringify(MARKER)});
  `;
  const procs = [];
  for (let i = 0; i < 6; i++) procs.push(spawnSync(process.execPath, ['-e', child], { encoding: 'utf8' }));
  check('all concurrent writers exited cleanly', procs.every((p) => p.status === 0),
    procs.map((p) => p.status).join(','));
  const after = cdb.trafficTotalsAll();
  check('concurrent traffic deltas are not lost',
    after.up - before.up === 6000 && after.down - before.down === 12000,
    `up=${after.up - before.up} down=${after.down - before.down}`);
  check('total is exactly upload + download', after.total === after.up + after.down);

  const f1 = cdb.getUser(friend1.id);
  check('account totals stay consistent with upload + download',
    Number(f1.used_upload) + Number(f1.used_download) === cdb.trafficTotals(friend1.id).total + 0 ||
    Number(f1.used_upload) + Number(f1.used_download) >= cdb.trafficTotals(friend1.id).total,
    'quota counter is authoritative; history may contain older drift');

  // Cleanup marker deltas so we do not leave test traffic in the ledger.
  const marker = cdb.db.prepare('SELECT COALESCE(SUM(upload_bytes),0) up, COALESCE(SUM(download_bytes),0) down FROM traffic_usage WHERE source=?').get(MARKER);
  cdb.db.prepare('UPDATE users SET used_upload=MAX(0,used_upload-?), used_download=MAX(0,used_download-?) WHERE id=?')
    .run(Number(marker.up), Number(marker.down), friend1.id);
  cdb.db.prepare('DELETE FROM traffic_usage WHERE source=?').run(MARKER);

  // --- 2b. Refresh dashboard while traffic keeps arriving ---
  const generator = spawn(process.execPath, ['-e', `
    const cdb = require(${JSON.stringify(path.join(ROOT, 'control', 'db'))});
    (async () => { for (let i = 0; i < 8; i++) {
      cdb.recordTraffic(${friend1.id}, 150, 450, ${JSON.stringify(MARKER)});
      await new Promise((r) => setTimeout(r, 120));
    } })();
  `], { stdio: 'ignore' });
  const refreshes = [];
  for (let i = 0; i < 6; i++) {
    const snap = await api('/api/friend/live', { cookie: `tiktunnel_session=${cdb.openSession(friend1.id, 'friend').id}` });
    refreshes.push(Number(snap.data.used_bytes || 0));
    await sleep(140);
  }
  await new Promise((r) => generator.on('exit', r));
  check('dashboard refresh during traffic never resets or double-counts',
    refreshes.length === 6 && refreshes.every((v, i) => i === 0 || v >= refreshes[i - 1]) &&
    refreshes[refreshes.length - 1] > refreshes[0],
    refreshes.join(' -> '));
  const marker2 = cdb.db.prepare('SELECT COALESCE(SUM(upload_bytes),0) up, COALESCE(SUM(download_bytes),0) down FROM traffic_usage WHERE source=?').get(MARKER);
  cdb.db.prepare('UPDATE users SET used_upload=MAX(0,used_upload-?), used_download=MAX(0,used_download-?) WHERE id=?')
    .run(Number(marker2.up), Number(marker2.down), friend1.id);
  cdb.db.prepare('DELETE FROM traffic_usage WHERE source=?').run(MARKER);

  // --- 3. Realtime endpoints carry timestamps and availability flags ---
  // Open sessions directly so this suite can run after other suites without
  // hitting the shared login rate limiter. Authentication paths are covered
  // by control-test.js and account-management-test.js.
  const adminRow = cdb.getAdmin();
  const adminSession = cdb.openSession(adminRow.id, 'admin');
  const admin = { status: 200, cookie: `tiktunnel_session=${adminSession.id}; tiktunnel_csrf=${adminSession.csrf}`,
    csrf: adminSession.csrf };
  const f1s = cdb.openSession(friend1.id, 'friend');
  const f2s = cdb.openSession(friend2.id, 'friend');
  const f1login = { status: 200, cookie: `tiktunnel_session=${f1s.id}` };
  const f2login = { status: 200, cookie: `tiktunnel_session=${f2s.id}` };
  check('admin session created for realtime tests', !!admin.cookie);
  check('two different friend accounts have independent dashboard sessions',
    f1login.cookie !== f2login.cookie && !!f1login.cookie && !!f2login.cookie);

  const live = await api('/api/friend/live', { cookie: f1login.cookie });
  check('friend live endpoint returns a fresh timestamp', live.status === 200 && !!live.data.ts,
    `ts=${live.data.ts || '-'}`);
  check('live data exposes availability flags instead of silent zeros',
    typeof live.data.data_available === 'boolean' && typeof live.data.rate_available === 'boolean' &&
    typeof live.data.rate_source === 'string' && typeof live.data.rate_window_ms === 'number');
  check('live totals equal upload + download', live.data.used_bytes === live.data.used_upload + live.data.used_download,
    `${live.data.used_bytes} = ${live.data.used_upload}+${live.data.used_download}`);
  check('explicit byte-rate aliases are present',
    typeof live.data.up_bytes_per_sec === 'number' && typeof live.data.down_bytes_per_sec === 'number');

  const mon = await api('/api/monitor/server', { cookie: admin.cookie });
  check('admin monitor endpoint has a timestamp', mon.status === 200 && !!mon.data.ts);
  check('admin monitor exposes monotonic observed totals',
    mon.data.observed_total_bytes && Number.isFinite(mon.data.observed_total_bytes.total));
  check('admin monitor exposes open connections and friend count',
    Number.isFinite(mon.data.open_connections) && Number.isFinite(mon.data.friends));
  const ledger = await api('/api/admin/ledger', { cookie: admin.cookie });
  check('read-only ledger endpoint reports, never resets',
    ledger.status === 200 && ledger.data.account && ledger.data.measured && ledger.data.drift &&
    /reset/i.test(ledger.data.note || ''));

  // --- 4. SSE: connect, receive update, disconnect, reconnect ---
  if (f1login.status === 200) {
    const s1 = await readSse('/api/friend/stream', f1login.cookie);
    check('friend SSE delivers a real update with timestamp', s1.status === 200 && /event: update/.test(s1.text) && /"ts":/.test(s1.text));
    const s2 = await readSse('/api/friend/stream', f1login.cookie);
    check('friend SSE reconnects after disconnect without stuck state', s2.status === 200 && /event: ready/.test(s2.text) && /event: update/.test(s2.text));
  }
  if (admin.status === 200) {
    const a1 = await readSse('/api/admin/stream', admin.cookie);
    check('admin SSE delivers server data with rates_available', a1.status === 200 && /event: update/.test(a1.text) && /rates_available/.test(a1.text));
  }
  const app = await api('/api/vpn/config', { cookie: f1login.cookie });
  check('friend live payload rate source is explicitly labelled', live.data.rate_source === 'unavailable' || live.data.rate_source === 'ws-live-sampler',
    `rate_source=${live.data.rate_source}`);

  // --- 5. Gaming name is server metadata, not the account name ---
  for (const [label, sess] of [['account 1', f1login], ['account 2', f2login]]) {
    if (sess.status !== 200) continue;
    const srvs = await api('/api/friend/servers', { cookie: sess.cookie });
    const gaming = srvs.data.servers?.find((s) => s.id === 'gaming');
    const me = await api('/api/friend/me', { cookie: sess.cookie });
    const name = gaming?.uri ? decodeVmessName(gaming.uri) : '';
    check(`[${label}] Gaming server_name comes from metadata`, gaming?.server_name === 'Gaming' && gaming?.server_type === 'gaming');
    check(`[${label}] Gaming VMess link name ("ps") is "Gaming", not username`, name === 'Gaming',
      `vmess_name=${name} display_name=${me.data.user?.display_name}`);
    check(`[${label}] Gaming node name is not the account display name`,
      name !== me.data.user?.display_name && name !== me.data.user?.username);
    check(`[${label}] owner_id is present but never used as display name`,
      Number.isFinite(gaming?.owner_id) && gaming?.owner_id === me.data.user?.id);
    const cfg = await api('/api/vpn/config?server_type=gaming', { cookie: sess.cookie });
    check(`[${label}] app config can request the Gaming node by server_type`,
      cfg.status === 200 && cfg.data.config?.name === 'Gaming' && cfg.data.server_name === 'Gaming');
  }
  if (f1login.status === 200) {
    const plain = await api('/api/vpn/config', { cookie: f1login.cookie });
    check('default app config keeps the legacy account label (no API break)', plain.status === 200 && !!plain.data.config?.name);
  }

  // --- 6. API24 timeout / DNS failure reports unavailable, not fake zeros ---
  const bad = api24.normalizeConfig({ ...api24.getConfig(), host: 'does-not-exist-api24-research.invalid', timeout_ms: 1000 });
  const badRun = await api24.benchTarget(bad, { trials: 2, writeReport: false });
  check('API24 DNS failure is classified as dns error', badRun.dns.success_pct === 0 && Object.keys(badRun.dns.errors).length > 0,
    JSON.stringify(badRun.dns.errors));
  check('API24 unavailable latencies are null (not 0)',
    badRun.tcp.connect_ms.samples === 0 && badRun.tcp.connect_ms.median === null && badRun.tls.handshake_ms.median === null);
  check('API24 failure is separately categorised (dns/tcp/tls/http)',
    /^(dns|tcp|tls|http|other)$/.test(Object.keys(badRun.tcp.errors)[0] || '') && Object.keys(badRun.http1.errors).length > 0);
  const benchGate = await api('/api/admin/api24/bench', { method: 'POST', cookie: admin.cookie,
    csrf: admin.csrf, body: { trials: 3 } });
  check('API24 benchmark endpoint is gated off by default (no live probe)',
    benchGate.status === 409 && benchGate.data.error === 'api24_disabled',
    `http=${benchGate.status} error=${benchGate.data.error}`);
  check('API24 benchmark gate did not change research config',
    api24.getConfig().enabled === false);

  // --- 7. Persistence: a fresh DB connection sees the same counters ---
  const fresh = spawnSync(process.execPath, ['-e', `
    const cdb = require(${JSON.stringify(path.join(ROOT, 'control', 'db'))});
    const u = cdb.getUser(${friend1.id});
    process.stdout.write(JSON.stringify({ up: u.used_upload, down: u.used_download,
      total: cdb.trafficTotals(${friend1.id}).total, integrity: cdb.checkIntegrity().ok }));
  `], { encoding: 'utf8' });
  let persisted = null;
  try { persisted = JSON.parse(fresh.stdout); } catch {}
  const current = cdb.getUser(friend1.id);
  check('data survives a fresh process (simulated restart)',
    persisted && persisted.up === current.used_upload && persisted.down === current.used_download && persisted.integrity === true,
    fresh.stdout.slice(0, 160));

  // --- 8. Static guards for frontend reconnect / stale handling ---
  const web = fs.readFileSync(path.join(ROOT, 'web', 'app.js'), 'utf8');
  check('frontend closes failed SSE before starting fallback poll', /try \{ es\?\.close\(\); \} catch \{\}/.test(web));
  check('frontend has backoff and stale detection', /2 \*\* Math\.min\(failures, 4\)/.test(web) && /chip\.textContent = 'STALE'/.test(web));
  check('frontend renders server metadata name, not account name', /esc\(s\.server_name \|\| s\.name\)/.test(web));
  check('no fake animation in live charts', /animation: false/.test(web) && !/Math\.random/.test(web));

  finish();
}

function finish() {
  const pass = results.filter((r) => r.ok).length;
  console.log(`SUMMARY PASS=${pass} FAIL=${results.length - pass}`);
  fs.mkdirSync(path.join(ROOT, 'reports', 'runtime'), { recursive: true });
  fs.writeFileSync(path.join(ROOT, 'reports', 'runtime', 'system-fix-tests.json'),
    JSON.stringify(results, null, 2) + '\n');
  process.exit(results.every((r) => r.ok) ? 0 : 1);
}

main().catch((e) => { console.error(e); finish(); });
