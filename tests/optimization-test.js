'use strict';

/* Regression tests for the optimization/hardening work:
   - TCP Fast Open is capability-gated, never enabled blindly
   - API24 research profile is off by default, toggleable, and never used as a VPN outbound
   - health/metrics expose WS handshake and TFO state
   - live JSON report is persisted without secrets
   - generated client profiles opt into TFO only when asked
   No simulated traffic or fabricated benchmark values are used. */

const fs = require('node:fs');
const path = require('node:path');
const cdb = require('../control/db');
const envcfg = require('../config/runtime');
const tfo = require('../control/tfo');
const api24 = require('../control/api24');
const cfg = envcfg.control;
const { ROOT } = cdb;

const BASE = `http://127.0.0.1:${cfg.app_port}`;
const results = [];
function rec(name, status, detail = '') {
  results.push({ name, status, detail });
  console.log(`${status.padEnd(6)} ${name}${detail ? ' — ' + detail : ''}`);
}
function check(name, cond, detail = '') { rec(name, cond ? 'PASS' : 'FAIL', detail); return !!cond; }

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

async function main() {
  console.log('=== TikTunnel optimization/hardening tests ===');
  const adminUser = envcfg.adminUsername || 'admin';
  const adminPw = envcfg.adminPassword || '';
  const login = await api('/api/auth/login', { method: 'POST', body: { username: adminUser, password: adminPw } });
  if (!check('admin login', login.status === 200)) return finish();
  const admin = { cookie: login.cookie, csrf: login.data.csrf };

  const user = cdb.listUsers().find((u) => !u.revoked_at);
  if (!check('an active friend account exists (run npm test first)', !!user)) return finish();
  const token = cdb.getSubscription(user.id)?.token;

  // --- TFO capability gating ---
  const kernel = tfo.readKernelTfo();
  const status = tfo.status(cfg.tfo_mode);
  check('TFO reads the real kernel sysctl', typeof kernel.sysctl_value === 'number' || kernel.available === false,
    `sysctl=${kernel.sysctl_value} client=${kernel.client_enabled} server=${kernel.server_enabled}`);
  check('server TFO is never enabled without the kernel server bit', status.server === !!kernel.server_enabled);
  check('auto mode does not claim a fallback when no TFO was requested',
    status.mode === 'auto' ? status.fallback === false : true, `mode=${status.mode}`);
  check('off mode disables both directions', tfo.resolve('off').server === false && tfo.resolve('off').client === false);

  let rendered = null;
  try {
    delete require.cache[require.resolve('../server/render-control-config')];
    require('../server/render-control-config');
    rendered = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'sing-box.json'), 'utf8'));
  } catch (e) {
    check('sing-box config renders after TFO changes', false, e.message);
  }
  if (rendered) {
    const inboundFlags = rendered.inbounds.map((i) => i.tcp_fast_open === true);
    check('rendered inbounds match kernel server TFO capability',
      inboundFlags.every((v) => v === !!kernel.server_enabled),
      `server_bit=${!!kernel.server_enabled} flags=${JSON.stringify(inboundFlags)}`);
    check('rendered config has no fake TFO flag when unsupported',
      kernel.server_enabled || !JSON.stringify(rendered).includes('"tcp_fast_open"'));
  }

  const friendSession = cdb.openSession(user.id, 'friend');
  const friendCookie = `tiktunnel_session=${friendSession.id}`;

  const health = await api('/health');
  const apiRoot = await api('/api');
  check('public health exposes TFO state', health.data?.tcp_fast_open?.server === !!kernel.server_enabled);
  check('API discovery exposes TFO and API24 endpoints',
    !!apiRoot.data?.tcp_fast_open && !!apiRoot.data?.endpoints?.api24 && !!apiRoot.data?.endpoints?.report);

  // --- Client profile TFO is opt-in, never assumed from server capability ---
  const plain = await api(`/api/sub/${token}/profile`);
  const opted = await api(`/api/friend/profile?tfo=1`, { cookie: friendCookie });
  check('plain client profile does not request TFO', plain.status === 200 && plain.data?.outbounds?.[0]?.tcp_fast_open !== true);
  check('opt-in client profile requests TFO', opted.status === 200 && opted.data?.config?.outbounds?.[0]?.tcp_fast_open === true);
  check('TFO metadata discloses client fallback',
    /fallback|otherwise|unknown/i.test(JSON.stringify(opted.data?.meta || {})));

  // --- API24 research profile toggle ---
  const before = await api('/api/admin/api24', { cookie: admin.cookie });
  check('admin can read API24 profile', before.status === 200 && before.data?.config?.host === api24.DEFAULT_CONFIG.host);
  const previouslyEnabled = before.data.config.enabled;

  await api('/api/admin/api24', { method: 'POST', cookie: admin.cookie, csrf: admin.csrf, body: { enabled: false } });
  const disabled = await api('/api/admin/api24/run', { method: 'POST', cookie: admin.cookie, csrf: admin.csrf });
  check('API24 run is refused while the profile is disabled', disabled.status === 409 && disabled.data?.error === 'api24_disabled');

  await api('/api/admin/api24', { method: 'POST', cookie: admin.cookie, csrf: admin.csrf,
    body: { enabled: true, host: 'api24-normal-alisg.tiktokv.com', port: 443, timeout_ms: 8000 } });
  const enabled = await api('/api/admin/api24', { cookie: admin.cookie });
  check('API24 profile can be enabled via admin API', enabled.status === 200 && enabled.data.config.enabled === true);

  const run = await api('/api/admin/api24/run', { method: 'POST', cookie: admin.cookie, csrf: admin.csrf });
  const r = run.data?.result;
  check('API24 probe runs and returns real measurements', run.status === 200 && !!r?.measured_at && r.duration_ms > 0);
  check('API24 DNS result contains real A records', Array.isArray(r?.dns?.a) && r.dns.a.length > 0, (r?.dns?.a || []).join(', '));
  check('API24 TLS result has a real protocol/ALPN', !!r?.tls?.protocol && !!r?.tls?.alpn,
    `${r?.tls?.protocol || '-'} ${r?.tls?.alpn || '-'}`);
  check('API24 HTTP/2 returns a measured status', Number.isFinite(r?.http2?.status) && r.http2.status > 0, String(r?.http2?.status));
  check('API24 WebSocket upgrade was not accepted', r?.websocket?.root?.upgraded === false && r?.websocket?.vpn_path?.upgraded === false);
  check('API24 is classified as a CDN edge, not a VPN relay',
    r?.classification?.cloudflare === true && r?.classification?.verdict === 'CDN_EDGE_NO_WEBSOCKET_RELAY',
    r?.classification?.verdict || '-');
  check('API24 interpretation separates address, Host, SNI, path and DNS destination',
    !!r?.interpretation?.server_address && !!r?.interpretation?.http_host_header &&
    !!r?.interpretation?.tls_sni && !!r?.interpretation?.websocket_path_probed &&
    !!r?.interpretation?.dns_destination);
  check('API24 profile never appears in the generated VPN config',
    !JSON.stringify(plain.data || {}).includes('api24-normal-alisg.tiktokv.com'));
  check('API24 run is persisted in research history', cdb.listResearchRuns(5).some((x) => x.branch === 'api24'));

  const friendView = await api('/api/friend/api24', { cookie: friendCookie });
  check('friend API24 view is read-only and hides raw detail',
    friendView.status === 200 && friendView.data.latest !== undefined && !friendView.data.detail);

  // Restore the original toggle state so tests do not leave research enabled.
  await api('/api/admin/api24', { method: 'POST', cookie: admin.cookie, csrf: admin.csrf, body: { enabled: previouslyEnabled } });

  // --- Monitoring and report ---
  const metrics = await api('/api/admin/metrics', { cookie: admin.cookie });
  check('metrics expose WS handshake success/failure counters',
    Number.isFinite(metrics.data?.ws?.handshake_success) && Number.isFinite(metrics.data?.ws?.handshake_failure));
  const report = await api('/api/admin/report', { cookie: admin.cookie });
  check('live report endpoint returns measured state',
    report.status === 200 && report.data?.report?.schema === 'tiktunnel.optimization-report.v1' &&
    report.data.report.tcp_fast_open && report.data.report.health);
  const reportFile = path.join(ROOT, 'reports', 'runtime', 'control-report.json');
  let reportText = null;
  try { reportText = fs.readFileSync(reportFile, 'utf8'); } catch {}
  check('live report is persisted as JSON', !!reportText && !!JSON.parse(reportText).generated_at);
  check('live report contains no admin password', !reportText || !adminPw || !reportText.includes(adminPw));

  finish();
}

function finish() {
  const pass = results.filter((r) => r.status === 'PASS').length;
  const fail = results.filter((r) => r.status === 'FAIL').length;
  console.log(`SUMMARY PASS=${pass} FAIL=${fail}`);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => {
  console.error(e.stack || e);
  process.exit(1);
});
