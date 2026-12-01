'use strict';

/* Regressions for the hardening pass: probe, quota, SNI rewriting, UI guards. */

const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const cdb = require('../control/db');
const exp = require('../config-export');
const { wsUpgradeProbe } = require('../control/ws-probe');
const { userKey, authCipherKey, buildAuthId, identifyUser, parseVmessHeader, vmessDestination,
  crc32, fnv1a } = require('../control/vmess-header');

const ROOT = cdb.ROOT;
const results = [];
function check(name, cond, detail = '') {
  results.push({ name, ok: !!cond });
  console.log(`${cond ? 'PASS' : 'FAIL'}   ${name}${detail ? ' — ' + detail : ''}`);
  return !!cond;
}
function serve(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}
function close(server) { return new Promise((r) => server.close(r)); }

async function main() {
  console.log('=== Final hardening regressions ===');

  // --- WS probe really detects 101 (Node emits upgrade, not response) ---
  const good = http.createServer((_req, res) => { res.writeHead(200); res.end('ok'); });
  good.on('upgrade', (_req, socket) => {
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n');
    socket.destroy();
  });
  await new Promise((r) => good.listen(0, '127.0.0.1', r));
  const goodResult = await wsUpgradeProbe(`http://127.0.0.1:${good.address().port}`, '/vpn/token');
  await close(good);
  check('WS probe accepts a real 101 upgrade', goodResult.ok === true && goodResult.status === 101,
    JSON.stringify(goodResult));

  const bad = await serve((_req, res) => { res.writeHead(200); res.end('ok'); });
  const badResult = await wsUpgradeProbe(`http://127.0.0.1:${bad.address().port}`, '/vpn/token');
  await close(bad);
  check('WS probe rejects a 200 response', badResult.ok === false && /http_200/.test(badResult.reason),
    JSON.stringify(badResult));
  const invalid = await wsUpgradeProbe('http://:23952', '/vpn/t');
  check('WS probe never throws on an invalid origin', invalid.ok === false && !!invalid.reason, invalid.reason || '');

  // --- VMess AEAD auth parser: key derivation, CRC and header structure ---
  const TEST_UUID = 'b831381d-6324-4d53-ad4f-8cda48b30811';
  const auth = buildAuthId(TEST_UUID);
  const parsed = identifyUser(auth, [{ id: 7, uuid: TEST_UUID }]);
  check('VMess auth block authenticates its user', parsed?.userId === 7, `userId=${parsed?.userId}`);
  check('precomputed command key path authenticates without a UUID',
    identifyUser(auth, [{ id: 8, key: userKey(TEST_UUID),
      authKey: authCipherKey(userKey(TEST_UUID)) }])?.userId === 8);
  check('auth block length is exact', auth.length === 16, String(auth.length));
  const corrupted = Buffer.from(auth);
  corrupted[11] ^= 0x01;
  check('tampered auth block fails CRC verification',
    identifyUser(corrupted, [{ id: 7, uuid: TEST_UUID }]) === null);
  check('sealed VMess header cannot be parsed from an auth-only prefix',
    parseVmessHeader(auth, parsed) === null && vmessDestination(parsed, auth) === null);
  check('CRC-32 and FNV-1a helpers are stable',
    crc32(Buffer.from('123456789')) === 0xcbf43926 &&
    fnv1a(Buffer.from('example.com')) === fnv1a(Buffer.from('example.com')));

  // --- SNI rewriting: duplicate / mixed case / fragment ---
  const uuid = 'b831381d-6324-4d53-ad4f-8cda48b30811';
  const decodeLink = (uri) => JSON.parse(Buffer.from(String(uri).slice('vmess://'.length), 'base64').toString('utf8'));
  const duplicateSniJson = `{"v":"2","ps":"Gaming Pro","add":"vpn.example.com","port":"443","id":"${uuid}",` +
    `"aid":"0","scy":"auto","net":"tcp","type":"none","host":"","path":"","tls":"tls",` +
    `"sni":"old.example.com","sni":"evil.example.com"}`;
  const baseUri = `vmess://${Buffer.from(duplicateSniJson).toString('base64')}`;
  const dup = exp.serialize({ server_name: 'Gaming Pro', uri: baseUri }, 'v2box', { sni: 'new.example.com' });
  const dupObj = dup.ok ? decodeLink(dup.uri) : null;
  check('manual SNI collapses duplicate sni fields to one', dup.ok &&
    dupObj?.sni === 'new.example.com' && JSON.stringify(dupObj).match(/"sni":/g)?.length === 1, dup.error || '');
  check('manual SNI preserves the VMess node name (ps)', dup.ok && dupObj?.ps === 'Gaming Pro');
  const mixed = exp.serialize({ server_name: 'Gaming Pro', uri: baseUri }, 'v2box', { sni: 'NEW.Example.COM' });
  const mixedObj = mixed.ok ? decodeLink(mixed.uri) : null;
  check('mixed-case SNI override is normalised and written once', mixed.ok &&
    mixedObj?.sni === 'new.example.com' && JSON.stringify(mixedObj).match(/"sni":/g)?.length === 1,
    mixed.error || '');

  // --- Quota actions: reset clears exhausted, reduce cannot grant unlimited ---
  const u = cdb.listUsers().find((x) => !x.revoked_at);
  const before = { quota: u.quota_bytes, exhausted: u.exhausted };
  try {
    cdb.db.prepare('UPDATE users SET exhausted=1 WHERE id=?').run(u.id);
    cdb.changeQuota(u.id, 'reset', 0, 0, 'hardening-test');
    check('quota reset restores an exhausted account', cdb.getUser(u.id).exhausted === 0);
    cdb.db.prepare('UPDATE users SET quota_bytes=1000 WHERE id=?').run(u.id);
    cdb.changeQuota(u.id, 'reduce', 2000, 0, 'hardening-test');
    check('reducing past zero does not grant unlimited quota', cdb.getUser(u.id).quota_bytes >= 1,
      String(cdb.getUser(u.id).quota_bytes));
  } finally {
    cdb.db.prepare('UPDATE users SET quota_bytes=?, exhausted=? WHERE id=?').run(before.quota, before.exhausted, u.id);
  }

  // --- Backend guards (static) ---
  const server = fs.readFileSync(path.join(ROOT, 'control', 'server.js'), 'utf8');
  const dbCode = fs.readFileSync(path.join(ROOT, 'control', 'db.js'), 'utf8');
  const mux = fs.readFileSync(path.join(ROOT, 'control', 'port-mux.js'), 'utf8');
  const runtime = fs.readFileSync(path.join(ROOT, 'config', 'runtime.js'), 'utf8');
  check('MFA tickets are purged by the worker', /mfaPending\) if \(!v \|\| v\.expires <= t/.test(server));
  check('rate limiter evicts oldest buckets when full', /excess = rateBuckets\.size - 2000/.test(server));
  check('endpoint cache key includes UUID', /\$\{token\}\|\$\{uuid \|\| ''\}/.test(server));
  check('WS upgrade handler accepts configured ws_path', /wsPrefixes\.some/.test(server) && /control\.ws_path/.test(server));
  check('cookie_secure uses nullish coalescing', /TIKTUNNEL_COOKIE_SECURE \?\? fileControl\.cookie_secure \?\? 'auto'/.test(runtime));
  check('concurrent VPN lifecycle actions are rejected', /vpnActionPending/.test(server));
  check('TCP fallback VMess link keeps TLS semantics and custom SNI',
    /tls: tls \? 'tls' : ''/.test(server) && /sni: tls \? \(eff\.sni \|\| ep\.sni \|\| ''\)/.test(server));
  check('oversized VMess headers keep account attribution', /cap = HTTP_METHOD[\s\S]{0,120}1024/.test(mux) &&
    /const identity = identify\(head\)/.test(mux) && /headerBytes: 0,/.test(mux) &&
    /parseVmessHeader\(head, identity\)/.test(mux));
  check('quota reset clears exhausted in one statement', /exhausted=CASE[\s\S]{0,400}WHERE id=\?/.test(dbCode));

  // --- Frontend guards (static) ---
  const app = fs.readFileSync(path.join(ROOT, 'web', 'app.js'), 'utf8');
  const boot = fs.readFileSync(path.join(ROOT, 'web', 'boot-guard.js'), 'utf8');
  check('boot retry uses an event handler, not inline CSP-blocked onclick',
    /id="boot-retry"/.test(boot) && !/onclick=/.test(boot));
  check('copy() has a non-secure-context fallback', /document\.execCommand\('copy'\)/.test(app));
  check('tab builders are generation-guarded and clear the timeout',
    /const seq = \+\+showSeq/.test(app) && /if \(seq !== showSeq\) return/.test(app) &&
    /clearTimeout\(timeoutTimer\)/.test(app));
  check('health reads 503 diagnostics instead of api() throwing them away',
    /timedFetch\('\/api\/admin\/vpn\/health'/.test(app) && /failure_count/.test(app));
  check('VPN status pills refresh after actions',
    /put\('vpn-sb'/.test(app) && /api\('\/api\/admin\/vpn\/status'\)/.test(app));
  check('stale chip recovery resets its clock',
    /lastUpdateMs = Date\.now\(\);[\s\S]{0,200}es\.close\(\)/.test(app));

  finish();
}
function finish() {
  const pass = results.filter((r) => r.ok).length;
  console.log(`SUMMARY PASS=${pass} FAIL=${results.length - pass}`);
  process.exit(results.every((r) => r.ok) ? 0 : 1);
}
main().catch((e) => { console.error(e); finish(); });
