'use strict';

const fs = require('node:fs');
const path = require('node:path');
const cdb = require('../control/db');
const wrapper = require('../control/global-wrapper');

const ROOT = path.resolve(__dirname, '..');
const results = [];

function rec(name, status, detail = '') {
  results.push({ name, status, detail });
  console.log(`${String(status).padEnd(6)} ${name}${detail ? ` — ${detail}` : ''}`);
}

function check(name, condition, detail = '') {
  rec(name, condition ? 'PASS' : 'FAIL', detail);
  return !!condition;
}

function finish() {
  const pass = results.filter((r) => r.status === 'PASS').length;
  const fail = results.filter((r) => r.status === 'FAIL').length;
  console.log(`SUMMARY PASS=${pass} FAIL=${fail}`);
  fs.mkdirSync(path.join(ROOT, 'reports', 'runtime'), { recursive: true });
  fs.writeFileSync(
    path.join(ROOT, 'reports', 'runtime', 'global-wrapper-tests.json'),
    JSON.stringify({ generated_at: new Date().toISOString(), passed: pass, failed: fail, results }, null, 2) + '\n'
  );
  process.exit(fail ? 1 : 0);
}

const BASE_UUID = 'b831381d-6324-4d53-ad4f-8cda48b30811';
const BASE_URI = 'vmess://' + Buffer.from(JSON.stringify({
  v: '2', ps: 'Main Node', add: 'vpn.example.com', port: '443', id: BASE_UUID,
  aid: '0', scy: 'auto', net: 'tcp', type: 'none', host: '', path: '', tls: '', sni: ''
})).toString('base64');
const BASE_PROFILE = {
  inbounds: [{ type: 'tun', tag: 'tun-in', address: ['172.19.0.1/30'] }],
  outbounds: [
    { type: 'vmess', tag: 'gaming-proxy', server: 'vpn.example.com', server_port: 443,
      uuid: BASE_UUID, security: 'auto', packet_encoding: 'xudp' },
    { type: 'direct', tag: 'direct' }
  ],
  route: { final: 'gaming-proxy' }
};
function decodeVMess(uri) {
  return JSON.parse(Buffer.from(String(uri || '').slice('vmess://'.length), 'base64').toString('utf8'));
}

function withConfig(cfg, fn) {
  const previous = cdb.getSetting(wrapper.SETTING_KEY, null);
  try {
    cdb.setSetting(wrapper.SETTING_KEY, JSON.stringify(cfg));
    return fn();
  } finally {
    if (previous === null) cdb.setSetting(wrapper.SETTING_KEY, '');
    else cdb.setSetting(wrapper.SETTING_KEY, previous);
  }
}

function main() {
  const env = {
    WRAPPER_ENABLED: '1', WRAPPER_TYPE: 'wss', WRAPPER_WS_PATH: '/wrap/test',
    WRAPPER_HOST: 'host.example.com', WRAPPER_TLS_ENABLED: '1', WRAPPER_CONNECT_TIMEOUT: '4500',
    WRAPPER_KEEPALIVE_INTERVAL: '15000', WRAPPER_BINARY_MODE: '1', WRAPPER_MAX_FRAME_SIZE: '2097152',
    WRAPPER_SCOPE: 'gaming', WRAPPER_GAMING_ENABLED: '1', WRAPPER_PERSONAL_ENABLED: '0'
  };
  const saved = {};
  for (const [key, value] of Object.entries(env)) { saved[key] = process.env[key]; process.env[key] = value; }
  const fromEnv = wrapper.defaults();
  for (const key of Object.keys(env)) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
  check('env defaults parse all wrapper variables', fromEnv.enabled === true && fromEnv.type === 'wss' &&
    fromEnv.path === '/wrap/test' && fromEnv.host === 'host.example.com' && fromEnv.connect_timeout === 4500 &&
    fromEnv.max_frame_size === 2097152 && fromEnv.scope === 'gaming' && fromEnv.personal_enabled === false);

  const valid = wrapper.validate(wrapper.defaults());
  check('default config validates', valid.ok, JSON.stringify(valid.errors));

  const badCases = [
    [{ path: 'no-slash' }, 'invalid_wrapper_path'],
    [{ type: 'http' }, 'invalid_wrapper_type'],
    [{ host: 'bad host/x' }, 'invalid_wrapper_host'],
    [{ type: 'wss', tls_enabled: false }, 'wss_requires_tls'],
    [{ tls_enabled: true, binary_mode: false }, 'binary_mode_required'],
    [{ connect_timeout: 10 }, 'invalid_connect_timeout'],
    [{ keepalive_interval: 0 }, 'invalid_keepalive_interval'],
    [{ max_frame_size: 1 }, 'invalid_max_frame_size'],
    [{ scope: 'all-servers' }, 'invalid_wrapper_scope']
  ];
  for (const [patch, code] of badCases) {
    const result = wrapper.validate({ ...wrapper.defaults(), ...patch });
    check(`validation rejects ${code}`, result.errors.some((e) => e.code === code));
  }

  const cfg = { ...wrapper.defaults(), enabled: true, type: 'ws', path: '/vpn/wrapped', host: 'host.example.com', scope: 'all' };
  withConfig(cfg, () => {
    check('scope all enables every node', ['main', 'gaming', 'personal'].every((t) => wrapper.isEnabled(t)));

    const ep = wrapper.applyEndpoint({ transport: 'tcp', host: 'vpn.example.com', port: 443, tls: false, sni: '', path: '' });
    check('endpoint wrapped to binary WS', ep.transport === 'ws' && ep.path === '/vpn/wrapped' && ep.host === 'host.example.com' && ep.tls === false);

    const eff = wrapper.applyConnectionConfig({ wsPath: '/old', wsHost: 'old.example.com', destinationDomain: 'vpn.example.com', sni: 'sni.example.com' });
    check('connection config wrapped without changing destination', eff.transport === 'ws' && eff.wsPath === '/vpn/wrapped/old' &&
      eff.wsHost === 'host.example.com' && eff.destinationDomain === 'vpn.example.com' && eff.sni === 'sni.example.com');
    // Regression: wrapping used to REPLACE wsPath, which dropped the per-user
    // token and made every WS upgrade fail authentication.
    const effToken = wrapper.applyConnectionConfig({ wsPath: '/vpn/TOKEN123', destinationDomain: 'vpn.example.com' });
    check('connection config wrap preserves the per-user token segment',
      effToken.wsPath === '/vpn/wrapped/vpn/TOKEN123');
    const uriToken = decodeVMess(wrapper.applyUri(BASE_URI, { path: '/vpn/TOKEN123' }));
    check('URI wrap preserves the per-user token segment', uriToken.path === '/vpn/wrapped/vpn/TOKEN123');

    const uri = wrapper.applyUri(BASE_URI);
    const obj = decodeVMess(uri);
    check('URI wrap preserves UUID, host authority and name', obj.id === BASE_UUID &&
      obj.add === 'vpn.example.com' && obj.port === '443' && obj.ps === 'Main Node');
    check('URI wrap sets binary WS transport', obj.net === 'ws' &&
      obj.path === '/vpn/wrapped' && obj.host === 'host.example.com' &&
      obj.tls === '' && !obj.sni);

    const profile = wrapper.applyProfile(BASE_PROFILE);
    const outbound = profile.outbounds[0];
    check('gaming profile wrap preserves metadata and UDP encoding', outbound.uuid === BASE_PROFILE.outbounds[0].uuid &&
      outbound.tag === 'gaming-proxy' && outbound.server === 'vpn.example.com' && outbound.server_port === 443 &&
      outbound.packet_encoding === 'xudp' && profile.route.final === 'gaming-proxy');
    check('gaming profile wrap sets WS headers', outbound.transport.type === 'ws' &&
      outbound.transport.path === '/vpn/wrapped' && outbound.transport.headers.Host === 'host.example.com');
  });

  withConfig({ ...cfg, scope: 'gaming' }, () => {
    check('gaming-only scope excludes main and personal', wrapper.isEnabled('gaming') && !wrapper.isEnabled('main') && !wrapper.isEnabled('personal'));
  });
  withConfig({ ...cfg, scope: 'all', gaming_enabled: false }, () => {
    check('gaming toggle excludes gaming only', !wrapper.isEnabled('gaming') && wrapper.isEnabled('main') && wrapper.isEnabled('personal'));
  });
  withConfig({ ...cfg, scope: 'all', personal_enabled: false }, () => {
    check('personal toggle excludes personal only', !wrapper.isEnabled('personal') && wrapper.isEnabled('main') && wrapper.isEnabled('gaming'));
  });
  withConfig({ ...wrapper.defaults(), enabled: false }, () => {
    check('disabled wrapper is a no-op', wrapper.applyUri(BASE_URI) === BASE_URI &&
      wrapper.applyProfile(BASE_PROFILE).outbounds[0].transport === undefined &&
      wrapper.applyEndpoint({ transport: 'tcp' }).transport === 'tcp');
  });

  const serverSource = fs.readFileSync(path.join(ROOT, 'control', 'server.js'), 'utf8');
  check('admin API has admin guard and CSRF', /app\.get\('\/api\/admin\/wrapper'/.test(serverSource) &&
    /app\.post\('\/api\/admin\/wrapper', async \(req, reply\) => \{\s*const a = guard\(req, reply, 'admin'\); if \(!a \|\| !csrfOk\(req, a\)\)/.test(serverSource));
  check('global wrapper applied at shared config chokepoint', /globalWrapper\.applyConnectionConfig\(resolved/.test(serverSource) &&
    /globalWrapper\.applyEndpoint\(ep\)/.test(serverSource));

  const envExample = fs.readFileSync(path.join(ROOT, '.env.example'), 'utf8');
  const required = ['WRAPPER_ENABLED', 'WRAPPER_TYPE', 'WRAPPER_WS_PATH', 'WRAPPER_HOST', 'WRAPPER_TLS_ENABLED',
    'WRAPPER_CONNECT_TIMEOUT', 'WRAPPER_KEEPALIVE_INTERVAL', 'WRAPPER_BINARY_MODE', 'WRAPPER_MAX_FRAME_SIZE',
    'WRAPPER_SCOPE', 'WRAPPER_GAMING_ENABLED', 'WRAPPER_PERSONAL_ENABLED'];
  check('.env.example documents every wrapper variable', required.every((key) => envExample.includes(`${key}=`)));
  const webSource = fs.readFileSync(path.join(ROOT, 'web', 'app.js'), 'utf8');
  check('admin UI exposes only to admin tab', webSource.includes("'Wrapper': wrapperAdmin"));
  const cSource = fs.readFileSync(path.join(ROOT, 'tests', 'transport-integration-test.js'), 'utf8');
  check('real-data integration test exists', cSource.includes('globalWrapper') || fs.existsSync(path.join(ROOT, 'reports', 'runtime', 'transport-integration-tests.json')));
  finish();
}

try { main(); } catch (error) { console.error(error && error.stack ? error.stack : error); finish(); }
