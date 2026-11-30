'use strict';

const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const cdb = require('../control/db');
const cfg = require('../config/control.json');
const sni = require('../control/sni-config');
const state = require('../control/connection-state');
const { redact, HTTP_CODES, probeWsDomain } = require('../control/ws-domain-diagnostics');

const ROOT = cdb.ROOT;
const BASE = `http://127.0.0.1:${cfg.app_port}`;
const results = [];
function check(name, cond, detail = '') {
  results.push({ name, ok: !!cond });
  console.log(`${cond ? 'PASS' : 'FAIL'}   ${name}${detail ? ' — ' + detail : ''}`);
  return !!cond;
}
async function api(p, { method = 'GET', body, token } = {}) {
  const headers = {};
  if (body) headers['content-type'] = 'application/json';
  if (token) headers.authorization = `Bearer ${token}`;
  const r = await fetch(BASE + p, {
    method, headers, body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(15000)
  });
  return { status: r.status, data: await r.json().catch(() => ({})) };
}
const DEFAULTS = {
  sni: 'vpn.example.com',
  tlsServerName: 'vpn.example.com',
  wsHost: 'vpn.example.com',
  httpHost: 'vpn.example.com',
  destinationDomain: 'vpn.example.com',
  wsPath: '/vpn',
  tlsVerification: true
};

async function main() {
  console.log('=== SNI / connection state / WS domain diagnostics ===');
  const d = sni.defaultConfig();
  check('default config has every independent field',
    sni.FIELDS.every((k) => k in d) && d.autoSync === true && d.tlsVerification === true);
  check('dependency map marks only related fields',
    sni.SYNC_FIELDS.join(',') === 'tlsServerName,wsHost,httpHost' &&
    sni.FIELD_META.find((f) => f.key === 'destinationDomain').dependsOn.length === 0);

  const url = sni.normalizeHost('https://user:pass@VPN.Example.com:443/path?x=1');
  check('host parser strips URL parts and rejects credentials',
    url.ok === false && url.code === 'credentials_in_host_url');
  const clean = sni.normalizeHost('https://VPN.Example.com:443/path?x=1');
  check('host parser keeps only hostname', clean.ok && clean.host === 'vpn.example.com');
  check('SNI fields reject IP literals', !sni.normalizeHost('1.2.3.4', { hostnameOnly: true }).ok);
  check('destination accepts IP literals', sni.normalizeHost('1.2.3.4').ok);
  check('WS Host accepts an IP literal independent of SNI',
    sni.validateField('wsHost', '127.0.0.1', {}).ok);
  check('host parser rejects injection', !sni.normalizeHost('bad host!').ok && !sni.normalizeHost('a..b').ok);

  const baseCtx = { tls: true, network: 'ws', protocol: 'vmess' };
  const badVerify = sni.validate({ customSniEnabled: true, sni: 'cdn.example.com', tlsVerification: false }, baseCtx);
  check('TLS verification cannot be disabled',
    !badVerify.ok && badVerify.errors.some((e) => e.code === 'tls_verification_required'));
  const badAlpn = sni.validate({ alpn: 'h4,http/1.1' }, baseCtx);
  check('ALPN allow-list enforced', !badAlpn.ok && badAlpn.errors[0].code === 'invalid_alpn');
  const badPath = sni.validate({ wsPath: 'vpn' }, baseCtx);
  check('WS path must start with /', !badPath.ok && badPath.errors[0].code === 'invalid_ws_path');
  const ss = sni.validate({ customSniEnabled: true, sni: 'cdn.example.com' }, { tls: true, network: 'tcp', protocol: 'shadowsocks' });
  check('Shadowsocks reports SNI unsupported', !ss.ok && ss.errors[0].code === 'sni_unsupported_protocol');
  const noTls = sni.validate({ customSniEnabled: true, sni: 'cdn.example.com' }, { tls: false, network: 'tcp', protocol: 'vmess' });
  check('SNI without TLS warns instead of enabling TLS',
    noTls.ok && noTls.warnings.some((w) => w.code === 'sni_ignored_without_tls'));
  const onTcp = sni.validate({ wsHost: 'cdn.example.com' }, { tls: true, network: 'tcp', protocol: 'vmess' });
  check('WS fields on TCP warn about incompatibility',
    onTcp.warnings.some((w) => w.code === 'ws_fields_ignored_on_tcp'));
  const emptyCustom = sni.validate({ customSniEnabled: true }, baseCtx);
  check('empty custom SNI rejected', !emptyCustom.ok && emptyCustom.errors[0].code === 'custom_sni_empty');

  const synced = sni.applySync({ sni: 'cdn.example.com', autoSync: true, sources: {} });
  check('auto sync updates dependent fields only',
    synced.tlsServerName === 'cdn.example.com' && synced.wsHost === 'cdn.example.com' &&
    synced.httpHost === 'cdn.example.com' && synced.customSniEnabled === true);
  const kept = sni.applySync({ sni: 'cdn.example.com', autoSync: true, sources: { wsHost: 'user' }, wsHost: 'keep.example.com' });
  check('auto sync preserves user-owned independent fields', kept.wsHost === 'keep.example.com' && kept.httpHost === 'cdn.example.com');
  const manual = sni.applySync({ sni: 'cdn.example.com', autoSync: false, sources: {} });
  check('auto sync can be disabled', manual.tlsServerName === '');

  const r1 = sni.resolve(DEFAULTS, { customSniEnabled: true, sni: 'cdn.example.com', autoSync: true });
  check('resolve applies SNI to synced group',
    r1.sni === 'cdn.example.com' && r1.tlsServerName === 'cdn.example.com' &&
    r1.wsHost === 'cdn.example.com' && r1.httpHost === 'cdn.example.com');
  check('resolve keeps destination and DNS independent',
    r1.destinationDomain === 'vpn.example.com' && r1.dnsServer === '');
  const r2 = sni.resolve(DEFAULTS, { customSniEnabled: true, sni: 'cdn.example.com', sources: { wsHost: 'user' }, wsHost: 'my.host.example' });
  check('resolve respects explicit WS host over synced SNI',
    r2.wsHost === 'my.host.example' && r2.httpHost === 'cdn.example.com');
  const r3 = sni.resolve(DEFAULTS, {});
  check('resolve without custom SNI uses defaults',
    r3.sni === 'vpn.example.com' && r3.wsHost === 'vpn.example.com');
  const described = sni.describe({ sni: 'cdn.example.com', customSniEnabled: true, autoSync: true }, DEFAULTS);
  check('UI field sources are reported',
    described.find((f) => f.key === 'tlsServerName').status === 'synchronized' &&
    described.find((f) => f.key === 'destinationDomain').status === 'default');

  const now = Date.now();
  const evidence = (extra) => ({ desired: true, wsOpen: false, bytesObserved: false, lastTrafficAt: 0, now, ...extra });
  check('state: disconnected', state.derive({ ...evidence({}), desired: false }).state === 'disconnected');
  check('state: connecting', state.derive(evidence({})).state === 'connecting');
  check('state: reconnecting', state.derive(evidence({ attempts: 2 })).state === 'reconnecting');
  check('state: handshaking', state.derive(evidence({ wsOpen: true, handshaking: true })).state === 'handshaking');
  check('state: establishing tunnel', state.derive(evidence({ wsOpen: true })).state === 'establishing_tunnel');
  check('state: connected only with real bytes',
    state.derive(evidence({ wsOpen: true, bytesObserved: true, lastTrafficAt: now - 1000 })).verified === true);
  check('state: stale tunnel is not connected',
    state.derive(evidence({ wsOpen: true, bytesObserved: true, lastTrafficAt: now - 120000 })).state === 'reconnecting');
  check('state: input internet loss distinguished from VPN failure',
    state.derive(evidence({ wsOpen: true, bytesObserved: true, lastTrafficAt: now - 1000, internetReachable: false })).cause === 'internet_unreachable');
  check('state: failure with error', state.derive(evidence({ lastError: 'handshake_failed' })).cause === 'handshake_failed');
  const b = [0, 1, 2, 3, 4].map((n) => state.nextBackoff(n, { baseMs: 1000, capMs: 30000, maxAttempts: 5 }));
  check('backoff is exponential, capped and bounded',
    b.join(',') === '1000,2000,4000,8000,16000' && state.nextBackoff(5, { maxAttempts: 5 }) === null);
  check('sensitive path is redacted', !redact('/vpn/abcd1234abcdef').includes('abcd1234abcdef'));

  const server = fs.readFileSync(path.join(ROOT, 'control', 'server.js'), 'utf8');
  const html = fs.readFileSync(path.join(ROOT, 'web', 'index.html'), 'utf8');
  check('server exposes connection config API',
    server.includes("app.put('/api/vpn/connection-config'") && server.includes("app.get('/api/vpn/connection-config'"));
  check('server exposes WS domain diagnostics API', server.includes("app.post('/api/vpn/diagnostics/ws-domain'"));
  check('custom SNI is applied to URI and profile',
    server.includes("sni: tls ? (eff.sni || ep.sni || '') : ''") && server.includes('server_name: eff.tlsServerName || eff.sni || ep.sni'));
  check('connection state requires real bytes', server.includes('bytesObserved: stats.used_bytes'));
  check('browser loads shared config modules', html.includes('/shared/sni-config.js') && html.includes('/shared/connection-state.js'));

  let nextStatus = 404;
  const probeServer = net.createServer((socket) => {
    socket.once('data', () => {
      const reason = nextStatus === 101 ? 'Switching Protocols' : 'Test';
      const extra = nextStatus === 101 ? 'Upgrade: websocket\r\nConnection: Upgrade\r\n' : 'Content-Length: 0\r\nConnection: close\r\n';
      socket.write(`HTTP/1.1 ${nextStatus} ${reason}\r\n${extra}\r\n`);
      if (nextStatus !== 101) socket.end(); else socket.destroy();
    });
  });
  await new Promise((r) => probeServer.listen(0, '127.0.0.1', r));
  const probePort = probeServer.address().port;
  for (const status of [400, 403, 404, 426, 502]) {
    nextStatus = status;
    const r = await probeWsDomain({ domain: '127.0.0.1', port: probePort, tls: false, wsPath: '/vpn/probe-token', timeoutMs: 1500 });
    const ws = r.stages.find((s) => s.id === 'ws');
    check(`WS diagnostics classify HTTP ${status}`,
      ws?.status === 'FAIL' && ws.code === HTTP_CODES[status].code && !JSON.stringify(r).includes('probe-token'));
  }
  nextStatus = 101;
  const okProbe = await probeWsDomain({ domain: '127.0.0.1', port: probePort, tls: false, wsPath: '/vpn/probe-token', timeoutMs: 1500 });
  check('WS diagnostics accept a real 101', okProbe.stages.find((s) => s.id === 'ws')?.status === 'PASS');
  probeServer.close();

  const credFile = path.join(ROOT, 'tests', 'runtime', 'test-credentials.json');
  if (!fs.existsSync(credFile)) {
    check('live API checks skipped (no test credentials)', true, 'run npm test first');
    return finish();
  }
  const creds = JSON.parse(fs.readFileSync(credFile, 'utf8'));
  const u = cdb.listUsers().find((x) => x.username === 'friend1' && !x.revoked_at);
  if (!u) { check('live API checks skipped (no friend1)', true); return finish(); }
  const login = await api('/api/tikfl/login', { method: 'POST', body: { username: u.username, password: creds.friend } });
  if (!check('bearer login for connection config', login.status === 200, `http=${login.status}`)) return finish();
  const token = login.data.token || login.data.access_token;

  const before = await api('/api/vpn/connection-config', { token });
  check('GET connection config works', before.status === 200 && before.data.ok && Array.isArray(before.data.fields));
  const write = await api('/api/vpn/connection-config', {
    method: 'PUT', token,
    body: { customSniEnabled: true, sni: 'cdn.example.com', autoSync: true, sources: {} }
  });
  check('PUT applies custom SNI and syncs dependent fields',
    write.status === 200 && write.data.effective.sni === 'cdn.example.com' &&
    write.data.effective.tlsServerName === 'cdn.example.com' && write.data.effective.wsHost === 'cdn.example.com');
  check('PUT keeps destination domain independent',
    write.data.effective.destinationDomain === before.data.effective.destinationDomain);
  const rejected = await api('/api/vpn/connection-config', {
    method: 'PUT', token, body: { tlsVerification: false }
  });
  check('PUT rejects disabled TLS verification',
    rejected.status === 400 && rejected.data.validation.errors.some((e) => e.code === 'tls_verification_required'));
  const liveConfig = await api('/api/vpn/config', { token });
  check('/api/vpn/config exposes connection config and verified state',
    liveConfig.status === 200 && liveConfig.data.connection_config?.effective?.sni === 'cdn.example.com');
  const status = await api('/api/vpn/status', { token });
  check('/api/vpn/status exposes verified connection state',
    status.status === 200 && !!state.STATES.includes(status.data.connection_state?.state) &&
    typeof status.data.internet_reachable === 'boolean');
  const diag = await api('/api/vpn/diagnostics/ws-domain', {
    method: 'POST', token, body: { domain: 'does-not-exist.invalid', wsPath: '/vpn/secret-token-value' }
  });
  check('WS domain diagnostics classify DNS failure and redact path',
    diag.status === 200 && diag.data.failure?.stage === 'dns' &&
    diag.data.failure?.code === 'DNS_RESOLUTION_FAILED' && !JSON.stringify(diag.data).includes('secret-token-value'));
  const reset = await api('/api/vpn/connection-config', { method: 'DELETE', token });
  check('DELETE restores default SNI',
    reset.status === 200 && !reset.data.saved?.sni && reset.data.effective.sni === before.data.effective.sni);
  finish();
}
function finish() {
  const pass = results.filter((r) => r.ok).length;
  console.log(`SUMMARY PASS=${pass} FAIL=${results.length - pass}`);
  process.exit(results.every((r) => r.ok) ? 0 : 1);
}
main().catch((e) => { console.error(e); finish(); });
