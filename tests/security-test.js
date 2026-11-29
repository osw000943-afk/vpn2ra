'use strict';

/* Tests for optional TOTP 2FA, security headers and trusted-IP policy. */

const assert = require('node:assert/strict');
const cdb = require('../control/db');
const envcfg = require('../config/runtime');
const mfa = require('../control/mfa');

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
  return { status: r.status, data, headers: r.headers, cookie: sc ? sc.split(';')[0] : cookie };
}

async function main() {
  console.log('=== Security / 2FA tests ===');
  const pw = envcfg.adminPassword;
  const login = await api('/api/auth/login', { method: 'POST', body: { username: envcfg.adminUsername || 'admin', password: pw } });
  if (!check('admin login without 2FA', login.status === 200)) return finish();
  const admin = { cookie: login.cookie, csrf: login.data.csrf };

  const sec = await api('/api/admin/security', { cookie: admin.cookie });
  check('security policy exposes MFA and trusted-IP state',
    sec.data.policy?.mfa && sec.data.policy.trust_client_ip_header === false);
  const page = await fetch(BASE + '/');
  check('security headers are present',
    /default-src 'self'/.test(page.headers.get('content-security-policy') || '') &&
    page.headers.get('x-content-type-options') === 'nosniff' &&
    page.headers.get('x-frame-options') === 'DENY');

  const before = await api('/api/mfa/status', { cookie: admin.cookie });
  if (!check('MFA starts disabled', before.status === 200 && before.data.enabled === false)) return finish();

  const setup = await api('/api/mfa/setup', { method: 'POST', cookie: admin.cookie, csrf: admin.csrf, body: { password: pw } });
  const secret = setup.data.secret;
  if (!check('MFA setup returns otpauth secret', setup.status === 200 && /^otpauth:\/\/totp\//.test(setup.data.otpauth || '') && !!secret)) return finish();
  check('MFA setup requires current password',
    (await api('/api/mfa/setup', { method: 'POST', cookie: admin.cookie, csrf: admin.csrf, body: { password: 'wrong' } })).status === 401);

  const badEnable = await api('/api/mfa/enable', { method: 'POST', cookie: admin.cookie, csrf: admin.csrf, body: { code: '000000' } });
  check('MFA enable rejects wrong code', badEnable.status === 401 && badEnable.data.error === 'invalid_code');

  const enable = await api('/api/mfa/enable', { method: 'POST', cookie: admin.cookie, csrf: admin.csrf, body: { code: mfa.codeAt(secret) } });
  check('MFA enable accepts valid TOTP', enable.status === 200 && enable.data.enabled === true);
  const enabledStatus = await api('/api/mfa/status', { cookie: admin.cookie });
  check('MFA status now enabled without leaking secret',
    enabledStatus.data.enabled === true && !JSON.stringify(enabledStatus.data).includes(secret));

  const challenge = await api('/api/auth/login', { method: 'POST', body: { username: envcfg.adminUsername || 'admin', password: pw } });
  check('login with MFA returns challenge ticket', challenge.status === 200 && challenge.data.mfa_required === true && !!challenge.data.ticket);
  const badChallenge = await api('/api/auth/mfa', { method: 'POST', body: { ticket: challenge.data.ticket, code: '000000' } });
  check('MFA challenge rejects wrong code', badChallenge.status === 401 && badChallenge.data.error === 'invalid_code');
  const goodChallenge = await api('/api/auth/mfa', { method: 'POST', body: { ticket: challenge.data.ticket, code: mfa.codeAt(secret) } });
  check('MFA challenge issues a real session', goodChallenge.status === 200 && goodChallenge.data.role === 'admin' && !!goodChallenge.data.csrf);

  const reused = await api('/api/auth/mfa', { method: 'POST', body: { ticket: challenge.data.ticket, code: mfa.codeAt(secret) } });
  check('MFA ticket cannot be reused', reused.status === 401 && reused.data.error === 'invalid_ticket');

  const disable = await api('/api/mfa/disable', { method: 'POST', cookie: goodChallenge.cookie, csrf: goodChallenge.data.csrf,
    body: { password: pw, code: mfa.codeAt(secret) } });
  check('MFA disable works with password + code', disable.status === 200 && disable.data.enabled === false);
  const finalLogin = await api('/api/auth/login', { method: 'POST', body: { username: envcfg.adminUsername || 'admin', password: pw } });
  check('login returns to normal after disabling MFA', finalLogin.status === 200 && finalLogin.data.role === 'admin');

  finish();
}
function finish() {
  const pass = results.filter((r) => r.ok).length;
  const fail = results.length - pass;
  console.log(`SUMMARY PASS=${pass} FAIL=${fail}`);
  process.exit(fail ? 1 : 0);
}
main().catch((e) => { console.error(e.stack || e); process.exit(1); });
