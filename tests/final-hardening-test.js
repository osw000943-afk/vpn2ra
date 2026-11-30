'use strict';

/* Regressions for the hardening pass: probe, quota, SNI rewriting, UI guards. */

const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const cdb = require('../control/db');
const exp = require('../config-export');
const { wsUpgradeProbe } = require('../control/ws-probe');
const { parseVlessHeader } = require('../control/vless-header');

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

  // --- VLESS header parser: IPv6 text and Mux overhead ---
  const ipv6 = Buffer.concat([
    Buffer.from([0]), Buffer.alloc(16), Buffer.from([0, 1]),
    Buffer.from([0x1f, 0x02]), Buffer.from([3]),
    Buffer.from('20010db8000000000000000000000001', 'hex'), Buffer.from('GET / HTTP/1.1')
  ]);
  const parsed = parseVlessHeader(ipv6);
  check('IPv6 destination is zero-padded', parsed?.host === '2001:0db8:0000:0000:0000:0000:0000:0001', parsed?.host || '');
  const muxHeader = Buffer.concat([Buffer.from([0]), Buffer.alloc(16), Buffer.from([0, 3, 0x01, 0xbb]), Buffer.alloc(4)]);
  check('Mux/Rvs header includes the two port bytes', parseVlessHeader(muxHeader)?.headerBytes === 21,
    String(parseVlessHeader(muxHeader)?.headerBytes));

  // --- SNI rewriting: duplicate / mixed case / fragment ---
  const uuid = 'b831381d-6324-4d53-ad4f-8cda48b30811';
  const baseUri = `vless://${uuid}@vpn.example.com:443?security=tls&type=tcp&sni=old.example.com&sni=evil.example.com#Gaming%20Pro`;
  const dup = exp.serialize({ server_name: 'Gaming Pro', uri: baseUri }, 'v2box', { sni: 'new.example.com' });
  check('manual SNI removes duplicate sni parameters', dup.ok &&
    new URL(dup.uri).searchParams.getAll('sni').join(',') === 'new.example.com', dup.error || '');
  check('manual SNI preserves the fragment', dup.ok && dup.uri.endsWith('#Gaming%20Pro'));
  const mixed = exp.serialize({ server_name: 'Gaming Pro', uri: baseUri.replace('sni=', 'SNI=') }, 'v2box', { sni: 'new.example.com' });
  check('mixed-case SNI is parsed and replaced once', mixed.ok &&
    !/SNI=/.test(mixed.uri) && new URL(mixed.uri).searchParams.getAll('sni').join(',') === 'new.example.com',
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
  check('TCP fallback keeps TLS semantics and applies custom SNI', /security=tls&sni=\$\{encodeURIComponent\(eff\.sni \|\| ep\.sni \|\| ep\.host\)\}/.test(server));
  check('oversized VLESS headers keep account attribution', /cap = HTTP_METHOD[\s\S]{0,120}1024/.test(mux) &&
    /headerBytes: 0 \}/.test(mux));
  check('quota reset clears exhausted in one statement', /ELSE 0 END WHERE id=\?/.test(dbCode));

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
