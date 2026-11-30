'use strict';

/* Regression tests for the stability fixes: health taxonomy, reconnect
   deduplication, config validation and the reproduced P0 failure paths. */

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const state = require('../control/connection-state');
const { ReconnectionController } = require('../transport/lib/reconnection-controller');

const ROOT = path.resolve(__dirname, '..');
const outDir = path.join(ROOT, 'reports', 'runtime');
const results = [];

function check(name, condition, detail = '') {
  results.push({ name, status: condition ? 'PASS' : 'FAIL', detail });
  console.log(`${condition ? 'PASS  ' : 'FAIL  '}${name}${detail ? ' — ' + detail : ''}`);
}
function read(rel) { return fs.readFileSync(path.join(ROOT, rel), 'utf8'); }
const serverSrc = read('control/server.js');
const dbSrc = read('control/db.js');
const watchdogSrc = read('scripts/watchdog.sh');
const subsSrc = read('subscriptions/render.js');

const now = Date.now();
const evidence = (extra) => ({ desired: true, wsOpen: false, bytesObserved: false, lastTrafficAt: 0, now, ...extra });

// 1-5: per-signal health states with cause + timestamp.
check('state: timestamp and health taxonomy are additive',
  state.derive(evidence({})).timestamp === new Date(now).toISOString() &&
  state.derive(evidence({})).health_state === 'CONNECTING' &&
  state.derive(evidence({ desired: false })).health_state === 'OFFLINE');
check('state: DNS failure is not reported as Internet failure',
  state.derive(evidence({ dnsFailure: true })).health_state === 'DNS_FAILURE');
check('state: dead VPN core is SERVER_UNREACHABLE',
  state.derive(evidence({ serverReady: false })).health_state === 'SERVER_UNREACHABLE');
check('state: quiet tunnel is NO_TRAFFIC, not CONNECTED',
  state.derive(evidence({ wsOpen: true, bytesObserved: true, lastTrafficAt: now - 30000 })).health_state === 'NO_TRAFFIC');
check('state: verified tunnel with TCP+DNS is ONLINE',
  state.derive(evidence({ wsOpen: true, bytesObserved: true, lastTrafficAt: now - 1000,
    internetReachable: true, dnsFailure: false, serverReady: true })).health_state === 'ONLINE');
check('state: legacy lowercase contract preserved',
  state.derive(evidence({ wsOpen: true, bytesObserved: true, lastTrafficAt: now - 1000 })).state === 'connected');

// 6: jitter stays inside the cap and the old exact values still work without it.
const jittered = [0, 1, 2, 3, 4].map((n) => state.nextBackoff(n, { baseMs: 1000, capMs: 30000, maxAttempts: 5, jitter: 0.2 }));
check('backoff: jitter bounded by cap', jittered.every((v) => v >= 800 && v <= 30000));
check('backoff: no-jitter contract unchanged',
  state.nextBackoff(2, { baseMs: 1000, capMs: 30000, maxAttempts: 5 }) === 4000 &&
  state.nextBackoff(5, { baseMs: 1000, capMs: 30000, maxAttempts: 5 }) === null);

// 7-8: duplicate reconnect scheduling.
let scheduled = [];
const ctrl = new ReconnectionController({ baseDelayMs: 100, maxDelayMs: 100, jitter: 0, maxAttempts: 3,
  timerFn: (fn) => { scheduled.push(fn); return { unref() {} }; },
  clearFn: () => { scheduled = []; } });
ctrl.schedule(() => {});
ctrl.schedule(() => {});
check('reconnect: error+close cannot leave two pending timers', scheduled.length === 1);
const unlimited = new ReconnectionController({ maxAttempts: 0 });
unlimited.attempts = 100;
check('reconnect: maxAttempts=0 retries with capped delay', unlimited.shouldReconnect() === true);

// 9: invalid TLS config must not start half-broken.
const bad = spawnSync(process.execPath, ['-e', "require('./config/runtime')"], {
  cwd: ROOT, env: { ...process.env, TIKTUNNEL_TLS_ENABLED: '1', TIKTUNNEL_TLS_HOSTNAME: '', TLS_SERVER_NAME: '' },
  encoding: 'utf8'
});
check('config: TLS without SNI fails at startup', bad.status !== 0 && /TLS enabled without TLS_SERVER_NAME/.test(bad.stderr));

// 10-17: reproduced P0 paths are fixed in code.
check('health: PID 0 and stale PID files cannot report a live core',
  /pid <= 1/.test(serverSrc) && /Number\.isSafeInteger\(pid\)/.test(serverSrc) &&
  /\.endsWith\('\.pid'\)/.test(serverSrc));
check('health: monitor uses the same PID helper as VPN status',
  !/readPid\('sing-box\.pid'\)/.test(serverSrc));
check('health: DNS and TCP reachability are separate probes', /dns_ok:/.test(serverSrc) && /dns_checked_at/.test(serverSrc));
check('quota: top-up restores enabled state and VPN UUID',
  /enabled=CASE WHEN/.test(dbSrc) && /exhausted=CASE WHEN/.test(dbSrc) &&
  /setAllUsersUnlimited[\s\S]{0,240}enabled=CASE/.test(dbSrc) &&
  /users\/:id\/quota[\s\S]{0,1200}applyConfig\(\)/.test(serverSrc));
check('rate limit: spoofed IP header only trusted from loopback mux',
  /fromMux/.test(serverSrc) && /net\.isIP\(forwarded\)/.test(serverSrc));
check('transport: queue overflow applies backpressure instead of closing',
  /function holdFrame/.test(serverSrc) && !/queue_overflow'/.test(serverSrc));
check('sessions: orphaned rows are reconciled',
  /function reconcileSessions/.test(serverSrc) && /reconcileSessions\(\)/.test(serverSrc));
check('watchdog: config is rendered and checked BEFORE killing the core',
  watchdogSrc.indexOf('render-control-config.js') < watchdogSrc.indexOf('kill "$p"') &&
  watchdogSrc.indexOf('sing-box" check') < watchdogSrc.indexOf('kill "$p"'));
check('watchdog: backoff does not block other component checks',
  !/^\s*backoff\s+/m.test(watchdogSrc) && /watchdog-\$1\.cooldown/.test(watchdogSrc));
check('config reload: identical rendered config does not restart the core',
  /config unchanged; core restart skipped/.test(read('scripts/apply-control-config.sh')));
check('subscription: generated URI follows live control transport',
  /public_transport/.test(subsSrc) && /public_ws_host/.test(subsSrc) && !/cfgEnv\.security/.test(subsSrc));

fs.mkdirSync(outDir, { recursive: true });
const pass = results.filter((r) => r.status === 'PASS').length;
const fail = results.length - pass;
fs.writeFileSync(path.join(outDir, 'connection-reliability-tests.json'),
  JSON.stringify({ generated_at: new Date().toISOString(), passed: pass, failed: fail, results }, null, 2) + '\n');
console.log(`SUMMARY PASS=${pass} FAIL=${fail}`);
process.exit(fail ? 1 : 0);
