'use strict';

/* Tests for the Auto-Smart Node profile (sing-box urltest + selector). */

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
async function api(p, { cookie } = {}) {
  const r = await fetch(BASE + p, { headers: cookie ? { cookie } : {} });
  return { status: r.status, data: await r.json().catch(() => ({})) };
}

async function main() {
  console.log('=== Smart profile tests ===');
  const user = cdb.listUsers().find((u) => !u.revoked_at);
  if (!check('an active friend account exists', !!user)) return finish();
  const s = cdb.openSession(user.id, 'friend');
  const cookie = `tiktunnel_session=${s.id}`;

  const res = await api('/api/friend/smart/profile', { cookie });
  const p = res.data;
  if (!check('smart profile endpoint works', res.status === 200 && p.ok === true)) return finish();
  const tags = (p.config.outbounds || []).map((o) => o.tag);
  check('smart profile has both nodes', tags.includes('node-uset') && tags.includes('node-gaming'), tags.join(','));
  const urltest = p.config.outbounds.find((o) => o.type === 'urltest');
  check('urltest group measures both nodes', urltest?.outbounds?.join(',') === 'node-uset,node-gaming');
  check('urltest has real interval and tolerance', urltest?.interval === '3m' && urltest?.tolerance === 50);
  check('urltest uses a real HTTPS URL', /^https:\/\//.test(urltest?.url || ''));
  const selector = p.config.outbounds.find((o) => o.type === 'selector');
  check('selector allows manual override', selector?.outbounds?.join(',') === 'auto,node-uset,node-gaming' && selector?.default === 'auto');
  check('route final uses auto group', p.config.route?.final === 'auto');
  check('DNS detour points at auto group',
    (p.config.dns?.servers || []).filter((x) => x.detour).every((x) => x.detour === 'auto'));
  check('smart profile never selects api24', !JSON.stringify(p.config).includes('api24-normal-alisg.tiktokv.com'));
  check('meta states client limitation honestly', /Shadowrocket/.test(p.meta?.client_support || ''));

  const checkFile = path.join(os.tmpdir(), `smart-check-${process.pid}.json`);
  fs.writeFileSync(checkFile, JSON.stringify(p.config), { mode: 0o600 });
  const valid = spawnSync(path.join(cdb.ROOT, 'bin', 'sing-box'), ['check', '-c', checkFile], { encoding: 'utf8' });
  check('sing-box accepts smart profile', valid.status === 0, (valid.stderr || '').trim().slice(0, 200));

  const runConfig = JSON.parse(JSON.stringify(p.config));
  runConfig.log = { level: 'warn', output: path.join(os.tmpdir(), `smart-run-${process.pid}.log`) };
  runConfig.inbounds = [{ type: 'socks', tag: 's', listen: '127.0.0.1', listen_port: 18896 }];
  const runFile = path.join(os.tmpdir(), `smart-run-${process.pid}.json`);
  fs.writeFileSync(runFile, JSON.stringify(runConfig), { mode: 0o600 });
  const proc = spawn(path.join(cdb.ROOT, 'bin', 'sing-box'), ['run', '-c', runFile], { stdio: 'ignore', detached: true });
  proc.unref();
  await new Promise((r) => setTimeout(r, 3000));
  const curl = spawnSync('curl', ['-sS', '-m', 20, '-o', '/dev/null', '-w', '%{http_code}',
    '--socks5-hostname', '127.0.0.1:18896', 'https://www.apple.com'], { encoding: 'utf8' });
  check('real traffic through smart profile works', curl.status === 0 && curl.stdout.trim() === '200', curl.stdout.trim());
  try { process.kill(proc.pid, 'SIGTERM'); } catch {}
  fs.unlinkSync(checkFile); fs.unlinkSync(runFile);

  const app = fs.readFileSync(path.join(cdb.ROOT, 'web', 'app.js'), 'utf8');
  check('UI exposes Smart profile download', app.includes('smart-dl') && app.includes('d.smart?.ready'));

  finish();
}
function finish() {
  const pass = results.filter((r) => r.ok).length;
  const fail = results.length - pass;
  console.log(`SUMMARY PASS=${pass} FAIL=${fail}`);
  process.exit(fail ? 1 : 0);
}
main().catch((e) => { console.error(e.stack || e); process.exit(1); });
