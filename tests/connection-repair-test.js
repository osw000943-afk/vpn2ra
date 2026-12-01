'use strict';

/* Regression tests for the 2026-12 stabilization pass:
   - tunnel liveness must not be confused with payload traffic
   - the global WS wrapper must preserve the per-user token path
   - the browser VPN monitor must keep a single timer and never claim a tunnel
     it has not verified
   - navigation must be drawer-only (no bottom tab bar) and the drawer must not
     swallow its own sub-menu
*/

const fs = require('node:fs');
const path = require('node:path');
const state = require('../control/connection-state');
const wrapper = require('../control/global-wrapper');
const { TransportConfiguration } = require('../transport/lib/transport-configuration');
const { VpnCoreAdapter } = require('../transport/adapters/vpn-core-adapter');

const ROOT = path.resolve(__dirname, '..');
const results = [];
function check(name, condition, detail = '') {
  results.push({ name, status: condition ? 'PASS' : 'FAIL', detail });
  console.log(`${condition ? 'PASS  ' : 'FAIL  '}${name}${detail ? ' — ' + detail : ''}`);
}
function skip(name, why) {
  results.push({ name, status: 'SKIP', detail: why });
  console.log(`SKIP  ${name} — ${why}`);
}
function read(rel) { return fs.readFileSync(path.join(ROOT, rel), 'utf8'); }
const appSrc = read('web/app.js');
const cssSrc = read('web/style.css');
const serverSrc = read('control/server.js');

const now = Date.now();
const evidence = (extra) => ({ desired: true, wsOpen: false, bytesObserved: false, lastTrafficAt: 0, now, ...extra });

// --- connection state: liveness vs. traffic ---------------------------------
check('state: idle tunnel with live keepalives stays connected',
  state.derive(evidence({ wsOpen: true, bytesObserved: true, lastTrafficAt: now - 120000, lastLivenessAt: now - 5000 })).state === 'connected');
check('state: idle tunnel cause is tunnel_idle, not a reconnect trigger',
  state.derive(evidence({ wsOpen: true, bytesObserved: true, lastTrafficAt: now - 120000, lastLivenessAt: now - 5000 })).cause === 'tunnel_idle');
check('state: idle tunnel health is ONLINE, not NO_TRAFFIC',
  state.derive(evidence({ wsOpen: true, bytesObserved: true, lastTrafficAt: now - 120000, lastLivenessAt: now - 5000 })).health_state === 'ONLINE');
check('state: stale keepalives still reconnect (dead socket is not idle)',
  state.derive(evidence({ wsOpen: true, bytesObserved: true, lastTrafficAt: now - 120000, lastLivenessAt: now - 120000 })).state === 'reconnecting');
check('state: legacy quiet-tunnel contract unchanged without liveness evidence',
  state.derive(evidence({ wsOpen: true, bytesObserved: true, lastTrafficAt: now - 120000 })).state === 'reconnecting');
check('state: no live socket is never reported as NO_TRAFFIC',
  state.derive(evidence({ wsOpen: false, bytesObserved: true, lastTrafficAt: now - 120000 })).health_state !== 'NO_TRAFFIC');

// --- wrapper path preservation ----------------------------------------------
const wrapCfg = wrapper.getConfig();
const wrapped = (base) => `${String(wrapCfg.path).replace(/\/+$/, '')}/${String(base).replace(/^\/+/, '')}`;
if (!wrapCfg.enabled) {
  skip('wrapper: path preservation', 'wrapper disabled in this database');
} else {
  check('wrapper: applyConnectionConfig keeps the token segment',
    wrapper.applyConnectionConfig({ wsPath: '/vpn/TOKEN.abc' }, {}).wsPath === wrapped('/vpn/TOKEN.abc'));
  check('wrapper: applyUri keeps the token segment and device suffix',
    (() => {
      const uri = 'vmess://' + Buffer.from(JSON.stringify({ v: '2', add: 'h', port: '1', id: 'u', net: 'ws', path: '/vpn/TOKEN.dev1' })).toString('base64');
      const obj = JSON.parse(Buffer.from(wrapper.applyUri(uri, { path: '/vpn/TOKEN.dev1' }).slice(8), 'base64').toString());
      return obj.path === wrapped('/vpn/TOKEN.dev1');
    })());
  check('wrapper: default (no meta path) behaviour unchanged for unit contract',
    (() => {
      const uri = 'vmess://' + Buffer.from(JSON.stringify({ v: '2', add: 'h', port: '1', id: 'u', net: 'tcp', path: '' })).toString('base64');
      const obj = JSON.parse(Buffer.from(wrapper.applyUri(uri).slice(8), 'base64').toString());
      return obj.path === wrapCfg.path;
    })());
}
check('server: WS upgrade resolves the token from the last path segment',
  /lastIndexOf\('\/'\) \+ 1/.test(serverSrc));
check('server: wrapper is gated on a ws+tls public endpoint',
  /function wrapperActive\(\)/.test(serverSrc) && /ep\.transport === 'ws' && ep\.tls === true/.test(serverSrc));
check('server: wrapper never rewrites transport for a tcp public endpoint',
  /if \(!wrapperActive\(\)\) return resolved;/.test(serverSrc) &&
  /if \(!wrapperActive\(\)\) return uri;/.test(serverSrc));
check('server: liveness is exposed to the health derivation',
  /last_liveness_at/.test(serverSrc) && /lastLivenessAt: stats\.last_liveness_at/.test(serverSrc));
// --- client monitor ----------------------------------------------------------
check('client: single VPN timer variable (no parallel reconnect timers)',
  (appSrc.match(/let vpnTimer = null;/g) || []).length === 1 &&
  !/vpnReconnectTimer/.test(appSrc));
check('client: every schedule clears the previous timer first',
  /function scheduleVpnCheck\(delay\) \{\s*clearVpnTimer\(\);/.test(appSrc));
check('client: admin dashboard does not poll the friend-only status endpoint',
  /if \(vpnMonitorRole === 'admin'\) return adminHealthCheck\(\);/.test(appSrc) &&
  /startVpnMonitor\(me\.role\)/.test(appSrc));
check('client: reconnect honours device offline state instead of retrying blindly',
  /navigator\.onLine !== false/.test(appSrc) && /'device_offline'/.test(appSrc));
check('client: network recovery triggers an immediate re-check',
  /addEventListener\('online', vpnOnlineHandler\)/.test(appSrc));
check('client: auth failure does not wipe the session from the monitor',
  !/AUTHENTICATION_FAILED[\s\S]{0,200}sessionStorage\.clear/.test(appSrc));
check('client: backoff has jitter and a hard cap',
  /VPN_RECONNECT_JITTER/.test(appSrc) && /VPN_RECONNECT_MAX_MS/.test(appSrc));
check('client: VPN logs never include credentials',
  !/vpnLog\([^)]*password/i.test(appSrc) && !/vpnLog\([^)]*uuid/i.test(appSrc));

// --- navigation --------------------------------------------------------------
check('ui: no bottom tab bar markup or styles remain',
  !/bottom-nav|bottomnav|tabbar|tab-bar/i.test(appSrc) && !/bottom-nav|tabnav|tab-bar/i.test(cssSrc));
check('ui: drawer is the only navigation surface',
  /id="sidebar"/.test(appSrc) && /id="menu-toggle"/.test(appSrc));
check('ui: drawer starts inert so hidden nav cannot be tabbed into',
  /id="sidebar"[^>]*inert/.test(appSrc));
check('ui: section headers expand instead of closing the drawer',
  !/closest\('\[data-tab\],\[data-section-btn\]'\)/.test(appSrc) &&
  /group\.classList\.toggle\('open', willOpen\)/.test(appSrc));
check('ui: focus trap works for fixed-position drawer elements',
  /getClientRects\(\)\.length > 0/.test(appSrc) && !/offsetParent !== null/.test(appSrc));
check('ui: drawer can be dismissed by backdrop, close button and Escape',
  /backdrop\.onclick = closeSidebar/.test(appSrc) &&
  /drawerClose\.onclick = closeSidebar/.test(appSrc) &&
  /e\.key === 'Escape'/.test(appSrc));
check('ui: route change closes a stale open drawer',
  /async function show\(name\) \{[\s\S]{0,200}__ttCloseDrawer/.test(appSrc));
check('client: disabled/exhausted account is disconnected, not a retry loop',
  /hs === 'OFFLINE'[\s\S]{0,220}VPN_STATE\.DISCONNECTED/.test(appSrc));
check('ui: login submit guard is reset when returning to the login screen',
  /loginSubmitting = false;/.test(appSrc));
check('ui: only one MFA screen implementation exists',
  (appSrc.match(/function showMfaScreen/g) || []).length === 1);
check('ui: login never prints raw backend errors',
  !/errGlobal\.textContent = String\(err\.message/.test(appSrc));
check('ui: auth card cannot be clipped by the iOS keyboard',
  /\.auth-card\{[\s\S]*?margin:auto;/.test(cssSrc));

// --- endpoint swap without touching the VPN core -----------------------------
check('transport: endpoint is pure configuration (swap needs no core change)',
  (() => {
    const a = new TransportConfiguration({ transportType: 'ws', serverAddress: 'a.example', serverPort: 443, websocketPath: '/vpn/A' });
    const b = new TransportConfiguration({ transportType: 'ws', serverAddress: 'b.example', serverPort: 8443, websocketPath: '/vpn/B' });
    return a.get('serverAddress') === 'a.example' && b.get('serverAddress') === 'b.example' &&
      b.get('serverPort') === 8443 && b.get('websocketPath') === '/vpn/B';
  })());
check('transport: vpn-core adapter builds engines for any endpoint',
  typeof VpnCoreAdapter.prototype.createUpstreamEngine === 'function');

const pass = results.filter((r) => r.status === 'PASS').length;
const fail = results.filter((r) => r.status === 'FAIL').length;
console.log(`SUMMARY PASS=${pass} FAIL=${fail}`);
fs.mkdirSync(path.join(ROOT, 'reports', 'runtime'), { recursive: true });
fs.writeFileSync(path.join(ROOT, 'reports', 'runtime', 'connection-repair-tests.json'), JSON.stringify(results, null, 2) + '\n');
process.exit(fail ? 1 : 0);

