'use strict';

/* Architecture regression: website/management vs VPN Core on a remote VPS. */

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const cdb = require('../control/db');
const envcfg = require('../config/runtime');
const exp = require('../config-export');

const ROOT = cdb.ROOT;
const BASE = `http://127.0.0.1:${envcfg.control.app_port}`;
const results = [];
function check(name, cond, detail = '') {
  results.push({ name, ok: !!cond });
  console.log(`${cond ? 'PASS' : 'FAIL'}   ${name}${detail ? ' — ' + detail : ''}`);
  return !!cond;
}
async function api(p, { method = 'GET', cookie, csrf, body } = {}) {
  const headers = {};
  if (cookie) headers.cookie = cookie;
  if (csrf) headers['x-csrf-token'] = csrf;
  if (body) headers['content-type'] = 'application/json';
  const r = await fetch(BASE + p, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const sc = r.headers.get('set-cookie');
  return { status: r.status,
    data: await r.json().catch(() => ({})),
    csrf: sc ? (sc.match(/tiktunnel_csrf=([^;]+)/) || [])[1] : undefined,
    cookie: sc ? sc.split(';')[0] : cookie };
}

async function main() {
  console.log('=== VPN architecture (VPS core / management website / iOS client) ===');

  // --- 1. No localhost fallback for client-facing endpoints ---
  const noHost = spawnSync(process.execPath, ['-e', `
    process.env.SERVER_HOST='';
    process.env.TIKTUNNEL_PUBLIC_TCP_HOST='';
    process.env.TIKTUNNEL_PUBLIC_HTTPS_HOST='';
    const c=require(${JSON.stringify(path.join(ROOT, 'config', 'runtime'))}).control;
    process.stdout.write(JSON.stringify({tcp:c.public_tcp_host,https:c.public_https_host}));
  `], { encoding: 'utf8' });
  let derived = null;
  try { derived = JSON.parse(noHost.stdout); } catch {}
  check('runtime has no localhost fallback for public host', derived && derived.tcp === '' && derived.https === '',
    noHost.stdout.slice(0, 120));
  const code = fs.readFileSync(path.join(ROOT, 'control', 'server.js'), 'utf8');
  const endpointFn = code.slice(code.indexOf('function publicEndpoint()'), code.indexOf('function publicEndpointString()'));
  check('publicEndpoint() does not inject localhost', !/localhost/.test(endpointFn));

  const strict = spawnSync(process.execPath, ['-e', `
    process.env.TIKTUNNEL_REQUIRE_PUBLIC_ENDPOINT='1';
    process.stdout.write(String(require(${JSON.stringify(path.join(ROOT, 'config', 'runtime'))}).control.require_public_endpoint));
  `], { encoding: 'utf8' });
  check('strict public-endpoint mode can be enabled by environment', strict.stdout.trim() === 'true');

  // --- 2. Management API: status/health/start/stop/restart exist and are guarded ---
  const discovery = await api('/api');
  check('discovery advertises VPN core management endpoints',
    discovery.status === 200 && /\/api\/admin\/vpn\/status/.test(discovery.data?.endpoints?.vpn || '') &&
    /\/api\/admin\/vpn\/restart/.test(discovery.data?.endpoints?.vpn || ''));
  for (const p of ['/api/admin/vpn/status', '/api/admin/vpn/health']) {
    const r = await api(p);
    check(`${p} rejects unauthenticated access`, r.status === 401 || r.status === 403, `http=${r.status}`);
  }
  const unauthPost = await api('/api/admin/vpn/start', { method: 'POST', body: {} });
  check('VPN action rejects unauthenticated POST', unauthPost.status === 401);

  const adminRow = cdb.getAdmin();
  const s = cdb.openSession(adminRow.id, 'admin');
  const cookie = `tiktunnel_session=${s.id}; tiktunnel_csrf=${s.csrf}`;
  const status = await api('/api/admin/vpn/status', { cookie });
  check('admin can read real VPN core status',
    status.status === 200 && status.data.ok === true && status.data.vpn_core &&
    typeof status.data.vpn_core.sing_box === 'boolean' &&
    typeof status.data.vpn_core.port_mux === 'boolean' && !!status.data.public_endpoint?.string,
    status.data.public_endpoint?.string || '');
  check('status reports endpoint privacy and source of truth',
    typeof status.data.public_endpoint?.private_host === 'boolean' &&
    typeof status.data.public_endpoint?.strict_public === 'boolean');
  check('VPN status reports the effective development-controls state',
    status.status === 200 && typeof status.data.dev_controls === 'boolean');
  const noCsrf = await api('/api/admin/vpn/start', { method: 'POST', cookie, body: {} });
  check('VPN action requires CSRF even for admin', noCsrf.status === 401, `http=${noCsrf.status}`);
  const badAction = await api('/api/admin/vpn/does-not-exist', { method: 'POST', cookie, csrf: s.csrf, body: {} });
  check('unknown VPN action is rejected (fixed allow-list)', badAction.status === 400);
  const lifecycleEnabled = status.data.dev_controls === true && status.data.public_endpoint?.private_host === true;
  const health = await api('/api/admin/vpn/health', { cookie });
  if (lifecycleEnabled) {
    check('development admin can run read-only health check',
      health.status === 200 && Array.isArray(health.data.checks) && health.data.checks.length >= 5,
      `checks=${health.data.checks?.length ?? 0}`);
    const start = await api('/api/admin/vpn/start', { method: 'POST', cookie, csrf: s.csrf, body: {} });
    check('development admin can start the VPN core through the allow-listed script',
      start.status === 200 && start.data.ok === true && start.data.action === 'start');
  } else {
    check('production lifecycle health check is disabled', health.status === 404 && health.data.error === 'dev_controls_disabled');
    const start = await api('/api/admin/vpn/start', { method: 'POST', cookie, csrf: s.csrf, body: {} });
    check('production cannot start local VPN core from website', start.status === 404 && start.data.error === 'dev_controls_disabled');
  }

  // --- 3. Keepalive / NAT survival ---
  const rt = envcfg.control;
  check('TCP keepalive is configured below typical NAT timeouts',
    Number(rt.tcp_keepalive_ms) > 0 && Number(rt.tcp_keepalive_ms) <= 30000, String(rt.tcp_keepalive_ms));
  check('WS heartbeat is safely shorter than the idle timeout',
    Number(rt.ws_heartbeat_ms) > 0 && Number(rt.ws_heartbeat_ms) * 3 <= Number(rt.ws_idle_timeout_ms),
    `${rt.ws_heartbeat_ms} / ${rt.ws_idle_timeout_ms}`);
  const mon = await api('/api/monitor/server', { cookie });
  check('wsStats reports keepalive settings',
    mon.status === 200 && Number(mon.data.ws?.tcp_keepalive_ms) === Number(rt.tcp_keepalive_ms) &&
    Number(mon.data.ws?.heartbeat_ms) === Number(rt.ws_heartbeat_ms));
  const hb = code.slice(code.indexOf('const wsHeartbeat'), code.indexOf('wsHeartbeat.unref()'));
  const upOpen = code.indexOf("up.on('open'");
  const clientMessages = code.slice(code.indexOf("ws.on('message'"), upOpen);
  const upstreamMessages = code.slice(code.indexOf("up.on('message'"), upOpen);
  check('heartbeat counts real traffic as liveness',
    /pair\.alive = true/.test(clientMessages) && /pair\.upAlive = true/.test(upstreamMessages));
  check('heartbeat uses per-leg misses plus global traffic liveness',
    /pair\.clientMisses = pair\.alive \? 0/.test(hb) &&
    /pair\.upMisses = pair\.upAlive \? 0/.test(hb) &&
    /lastLiveness/.test(hb) &&
    /readyState === WebSocket\.OPEN\) pair\.client\.ping\(\)/.test(hb));
  check('TCP keepalive is only applied to the NAT-facing socket',
    /ws\._socket\?\.setKeepAlive\(true, control\.tcpKeepAliveMs\)/.test(code) &&
    !/up\._socket\?\.setKeepAlive/.test(code));
  const muxCode = fs.readFileSync(path.join(ROOT, 'control', 'port-mux.js'), 'utf8');
  check('port-mux uses configurable TCP keepalive',
    /KEEPALIVE_MS/.test(muxCode) && !/setKeepAlive\(true, 30000\)/.test(muxCode));
  const appNow = fs.readFileSync(path.join(ROOT, 'web', 'app.js'), 'utf8');
  check('stale SSE streams are forcibly recovered',
    /chip\.textContent = 'STALE'/.test(appNow) &&
    /chip\.textContent = 'STALE'/.test(appNow) &&
    /if \(es\) \{[\s\S]{0,120}es\.close\(\)/.test(appNow));

  // --- 3b. Client transport follows what the public endpoint actually supports ---
  check('client URIs use the capability-aware endpoint',
    /const ep = clientEndpoint\(\);/.test(code) && /await refreshWsCapability\(\)/.test(code));
  const probeCode = fs.readFileSync(path.join(ROOT, 'control', 'ws-probe.js'), 'utf8');
  check('WS upgrade probe handles 101 upgrade events and https origins',
    /req\.on\('upgrade'/.test(probeCode) && /res\.statusCode === 101/.test(probeCode) &&
    /origin\.startsWith\('https:\/\/'\) \? https : http/.test(probeCode) && /Math\.min\(3000/.test(probeCode));
  check('discovery exposes client endpoint and tri-state WS capability',
    discovery.status === 200 && !!discovery.data.client_endpoint &&
    discovery.data.ws_upgrade && typeof discovery.data.ws_upgrade.ok === 'boolean' &&
    ['ok', 'unavailable', 'unknown'].includes(discovery.data.ws_upgrade.state),
    `${discovery.data.client_endpoint || '-'} ws=${discovery.data.ws_upgrade?.ok}`);

  // --- 4. "Khớp cài đặt" uses the VPN server metadata, never the browser ---
  const f = cdb.listUsers().find((u) => !u.revoked_at);
  const fsess = cdb.openSession(f.id, 'friend');
  const servers = await api('/api/friend/servers', { cookie: `tiktunnel_session=${fsess.id}` });
  check('server response exposes the VPN server source metadata',
    servers.status === 200 && servers.data.vpn_server &&
    servers.data.vpn_server.source === 'vpn-core' && !!servers.data.vpn_server.string);
  check('server response marks loopback endpoints so the UI can warn',
    typeof servers.data.vpn_server.private_host === 'boolean');
  const privateExport = exp.serialize({ protocol: 'vmess', server: '127.0.0.1', port: 23952,
    uuid: 'b831381d-6324-4d53-ad4f-8cda48b30811', network: 'tcp' }, 'shadowrocket');
  check('client exporter refuses localhost endpoints', !privateExport.ok && privateExport.error === 'private_endpoint');
  const publicExport = exp.serialize({ server_name: 'Gaming', server_type: 'gaming',
    uri: exp.uri.fromConfig({ protocol: 'vmess', uuid: 'b831381d-6324-4d53-ad4f-8cda48b30811',
      server: 'vn-hn.cldcode.host', port: 23952, network: 'tcp', tls: false, name: 'Gaming' }) }, 'v2box');
  check('client exporter accepts the real VPS host', publicExport.ok && publicExport.server === 'vn-hn.cldcode.host',
    publicExport.error || '');

  // --- 4. No SSH/firewall/network mutations from this codebase ---
  const preflight = fs.readFileSync(path.join(ROOT, 'scripts', 'vps-preflight.sh'), 'utf8');
  check('preflight is read-only (no ssh/ufw/iptables/systemd changes)',
    !/\b(ssh-keygen|ufw\s|iptables|nft\s|systemctl|ssh\s+-[A-Za-z].*\b(root|sudo)\b)/.test(preflight));
  check('preflight checks DNS, TCP, health and discovery',
    /getent ahostsv4/.test(preflight) && /\/dev\/tcp/.test(preflight) &&
    /\/health/.test(preflight) && /\/api/.test(preflight));
  const example = fs.readFileSync(path.join(ROOT, '.env.example'), 'utf8');
  check('sample env documents VPS host and strict mode',
    /SERVER_HOST=vn-hn\.cldcode\.host/.test(example) && /TIKTUNNEL_REQUIRE_PUBLIC_ENDPOINT=1/.test(example));

  // --- 5. UI: website manages the core on the VPS ---
  const app = fs.readFileSync(path.join(ROOT, 'web', 'app.js'), 'utf8');
  const controlServer = fs.readFileSync(path.join(ROOT, 'control', 'server.js'), 'utf8');
  check('admin monitoring keeps lifecycle controls in private development only',
    /VPN Core trên VPS/.test(app) && /data-vpn-action="start"/.test(app) &&
    /data-vpn-action="stop"/.test(app) && /data-vpn-action="restart"/.test(app) &&
    /data-vpn-action="health"/.test(app) && /vpn\.dev_controls === true && vpn\.public_endpoint\?\.private_host/.test(app));
  check('backend lifecycle APIs enforce the same private development gate',
    /function vpnDevControlsEnabled\(\)[\s\S]{0,180}control\.dev_controls === true && isPrivateOrLocalHost/.test(controlServer) &&
    /dev_controls_disabled/.test(controlServer));
  check('friend path diagnostics redact private gateway and hop IPs',
    /session\.role !== 'admin' && result\.ok/.test(controlServer) && /ip_redacted: true/.test(controlServer) &&
    /hop\.ip_redacted/.test(app));
  check('UI integrates quota meter, allowlisted path diagnostics and live users',
    app.includes('usageMeterHtml(') && app.includes("api('/api/network/path'") && app.includes('/api/admin/live-users?'));
  check('UI warns when endpoint is loopback/LAN', /endpoint localhost\/LAN/.test(app));
  check('servers UI uses VPN server metadata for export', /vpn_server/.test(app.slice(app.indexOf('async function servers()'), app.indexOf('async function gaming()'))));

  finish();
}

function finish() {
  const pass = results.filter((r) => r.ok).length;
  console.log(`SUMMARY PASS=${pass} FAIL=${results.length - pass}`);
  process.exit(results.every((r) => r.ok) ? 0 : 1);
}
main().catch((e) => { console.error(e); finish(); });
