'use strict';

/* Tests for the gaming profile and the SSRF-safe game ping probe. */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const cdb = require('../control/db');
const envcfg = require('../config/runtime');

const BASE = `http://127.0.0.1:${envcfg.control.app_port}`;
const results = [];
function check(name, cond, detail = '') {
  results.push({ name, ok: !!cond });
  console.log(`${cond ? 'PASS' : 'FAIL'}   ${name}${detail ? ' — ' + detail : ''}`);
  return !!cond;
}
async function api(p, { cookie } = {}) {
  const r = await fetch(BASE + p, { headers: cookie ? { cookie } : {} });
  const data = await r.json().catch(() => ({}));
  return { status: r.status, data };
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
  check('outbound resolves game hosts as IPv4 only', out.domain_strategy === 'ipv4_only');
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

  const app = fs.readFileSync(path.join(cdb.ROOT, 'web', 'app.js'), 'utf8');
  check('UI has Gaming tab and ping controls',
    app.includes("'Gaming': gaming") && app.includes('/api/friend/game/ping') && app.includes('game-ping-chart'));

  finish();
}
function finish() {
  const pass = results.filter((r) => r.ok).length;
  const fail = results.length - pass;
  console.log(`SUMMARY PASS=${pass} FAIL=${fail}`);
  process.exit(fail ? 1 : 0);
}
main().catch((e) => { console.error(e.stack || e); process.exit(1); });
