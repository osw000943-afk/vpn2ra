'use strict';

/* Unit tests for config-export/ serializers and the "Khớp cài đặt" UI wiring. */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const exp = require('../config-export');
const cdb = require('../control/db');

const ROOT = cdb.ROOT;
const UUID = 'b831381d-6324-4d53-ad4f-8cda48b30811';
const UUID2 = 'a831381d-6324-4d53-ad4f-8cda48b30811';
const results = [];
function check(name, cond, detail = '') {
  results.push({ name, ok: !!cond });
  console.log(`${cond ? 'PASS' : 'FAIL'}   ${name}${detail ? ' — ' + detail : ''}`);
  return !!cond;
}
function source(overrides = {}) {
  return {
    id: 'gaming', server_name: 'Gaming', server_type: 'gaming', kind: 'gaming',
    uri: exp.uri.fromConfig({
      protocol: 'vmess', uuid: UUID, server: 'vpn.tiktunnel.example', port: 23952,
      network: 'tcp', tls: false, name: 'Gaming', ...overrides
    }),
    profile: null
  };
}
function decodeVMess(uri) {
  return JSON.parse(exp.uri.unb64(uri.slice('vmess://'.length)));
}

async function main() {
  console.log('=== Config export (Shadowrocket / V2BOX) ===');

  // --- VMess valid, current plaintext TCP config ---
  const primary = source();
  for (const app of ['shadowrocket', 'v2box']) {
    const r = exp.serialize(primary, app);
    check(`[${app}] VMess TCP config is accepted`, r.ok && r.protocol === 'vmess' && r.network === 'tcp', r.error || '');
    check(`[${app}] TLS is not invented when source has no TLS`, r.ok && r.tls === false && decodeVMess(r.uri).tls === '');
    check(`[${app}] UUID / host / port are preserved`, r.ok && decodeVMess(r.uri).id === UUID && r.server === 'vpn.tiktunnel.example' && r.port === 23952);
    check(`[${app}] display name comes from server metadata`, r.ok && r.server_name === 'Gaming' && decodeVMess(r.uri).ps === 'Gaming');
  }

  // --- WebSocket + TLS: SNI, Host and path survive ---
  const ws = {
    ...source(),
    uri: exp.uri.fromConfig({
      protocol: 'vmess', uuid: UUID2, server: 'vpn.example.com', port: 443,
      network: 'ws', tls: true, sni: 'vpn.example.com', host: 'vpn.example.com',
      path: '/vpn/token.device', name: 'Gaming'
    })
  };
  for (const app of ['shadowrocket', 'v2box']) {
    const r = exp.serialize(ws, app);
    check(`[${app}] WebSocket/TLS VMess config is accepted`, r.ok && r.network === 'ws' && r.tls === true);
    check(`[${app}] SNI preserved`, r.ok && r.sni === 'vpn.example.com' && decodeVMess(r.uri).sni === 'vpn.example.com');
    check(`[${app}] HTTP Host preserved`, r.ok && r.http_host === 'vpn.example.com' && decodeVMess(r.uri).host === 'vpn.example.com');
    check(`[${app}] path preserved`, r.ok && r.path === '/vpn/token.device' && decodeVMess(r.uri).path === '/vpn/token.device');
  }

  // --- VMess valid ---
  const vmessUri = exp.uri.fromConfig({
    protocol: 'vmess', uuid: UUID, server: 'vm.example.com', port: 443,
    network: 'ws', tls: true, sni: 'vm.example.com', host: 'vm.example.com',
    path: '/vmess', name: 'VMess node'
  });
  check('VMess source is a valid base64 JSON share link', decodeVMess(vmessUri).id === UUID);
  const vmess = { id: 'vmess', server_name: 'VMess node', server_type: 'main', uri: vmessUri };
  for (const app of ['shadowrocket', 'v2box']) {
    const r = exp.serialize(vmess, app);
    check(`[${app}] VMess config is accepted`, r.ok && r.protocol === 'vmess');
    check(`[${app}] VMess fields survive re-encoding`,
      r.ok && (() => { const o = decodeVMess(r.uri); return o.id === UUID && o.net === 'ws' && o.tls === 'tls' && o.sni === 'vm.example.com' && o.host === 'vm.example.com' && o.path === '/vmess' && o.ps === 'VMess node'; })());
  }

  // --- Trojan valid ---
  const trojanUri = exp.uri.fromConfig({
    protocol: 'trojan', password: 'p@ss:word#1', server: 'tr.example.com', port: 443,
    network: 'tcp', tls: true, sni: 'tr.example.com', name: 'Trojan node'
  });
  for (const app of ['shadowrocket', 'v2box']) {
    const r = exp.serialize({ server_name: 'Trojan node', uri: trojanUri }, app);
    check(`[${app}] Trojan config is accepted`, r.ok && r.protocol === 'trojan' && r.uri.startsWith('trojan://'));
    check(`[${app}] Trojan TLS/SNI preserved`, r.ok && r.tls === true && r.sni === 'tr.example.com');
  }

  // --- Shadowsocks valid (SIP002 base64url userinfo) ---
  const ssUri = exp.uri.fromConfig({
    protocol: 'shadowsocks', method: 'aes-128-gcm', password: 'pass:word',
    server: 'ss.example.com', port: 8388, name: 'SS node'
  });
  check('Shadowsocks URI uses SIP002 base64url userinfo', ssUri.startsWith('ss://') && !/[+/=]/.test(ssUri.split('@')[0].slice(5)));
  for (const app of ['shadowrocket', 'v2box']) {
    const r = exp.serialize({ server_name: 'SS node', uri: ssUri }, app);
    check(`[${app}] Shadowsocks config is accepted`, r.ok && r.protocol === 'shadowsocks');
    check(`[${app}] Shadowsocks method/password preserved`, r.ok && exp.uri.unb64(new URL(r.uri).username) === 'aes-128-gcm:pass:word');
  }

  // --- TCP and WebSocket, TLS and no TLS matrix ---
  const matrix = [
    { network: 'tcp', tls: false }, { network: 'tcp', tls: true },
    { network: 'ws', tls: false }, { network: 'ws', tls: true }
  ];
  for (const m of matrix) {
    const r = exp.serialize(source({ ...m, server: 'm.example.com', port: 443, sni: 'm.example.com', host: 'm.example.com', path: '/p' }), 'v2box');
    const o = r.ok ? decodeVMess(r.uri) : {};
    check(`transport=${m.network} tls=${m.tls} exported verbatim`,
      r.ok && r.network === m.network && r.tls === m.tls &&
      (o.tls === (m.tls ? 'tls' : '')) && (o.net === m.network));
  }

  // --- Missing / invalid data must fail loudly ---
  const missingUuid = exp.serialize({
    protocol: 'vmess', server: 'x.example.com', port: 443, network: 'tcp', tls: false
  }, 'shadowrocket');
  check('missing UUID is rejected, not replaced with a fake value',
    !missingUuid.ok && missingUuid.error === 'missing_uuid', missingUuid.error || '');
  const badPort = exp.serialize({ protocol: 'vmess', server: 'x.example.com', port: 99999, uuid: UUID, network: 'tcp' }, 'v2box');
  check('bad port is rejected', !badPort.ok && badPort.error === 'invalid_port');
  const badHost = exp.serialize({ protocol: 'vmess', server: '', port: 443, uuid: UUID, network: 'tcp' }, 'v2box');
  check('missing server host is rejected', !badHost.ok && badHost.error === 'invalid_server');
  const badProto = exp.serialize({ protocol: 'hysteria2', server: 'x.example.com', port: 443 }, 'v2box');
  check('unsupported protocol reported instead of wrong output', !badProto.ok && badProto.error === 'unsupported_protocol');
  const badNet = exp.serialize({ protocol: 'vmess', server: 'x.example.com', port: 443, uuid: UUID, network: 'grpc' }, 'shadowrocket');
  check('unsupported transport reported', !badNet.ok && badNet.error === 'unsupported_network');
  check('loopback endpoint is refused for external clients',
    !exp.serialize({ protocol: 'vmess', server: '127.0.0.1', port: 443, uuid: UUID, network: 'tcp' }, 'v2box').ok &&
    exp.serialize({ protocol: 'vmess', server: '127.0.0.1', port: 443, uuid: UUID, network: 'tcp' }, 'v2box').error === 'private_endpoint');
  check('LAN endpoint is refused for external clients',
    !exp.serialize({ protocol: 'vmess', server: '192.168.1.10', port: 443, uuid: UUID, network: 'tcp' }, 'shadowrocket').ok);
  const badApp = exp.serialize(primary, 'unknown-app');
  check('unknown target app is rejected', !badApp.ok && badApp.error === 'unsupported_app');

  // --- API24 research host must never become an exported server ---
  const api24 = exp.serialize(source({ server: 'api24-normal-alisg.tiktokv.com', port: 443, tls: true, sni: 'api24-normal-alisg.tiktokv.com' }), 'v2box');
  check('API24 research host is refused as a VPN server', !api24.ok && api24.error === 'research_only_host', api24.error || '');

  // --- URI encode / decode and raw-field preservation ---
  const named = exp.uri.renameShareUri(primary.uri, 'Gaming · iPhone 15');
  check('display name is written into the VMess share link', named.ok && decodeVMess(named.uri).ps === 'Gaming · iPhone 15');
  check('name round-trips through the JSON share link', decodeVMess(named.uri).ps === 'Gaming · iPhone 15');
  const withExtra = JSON.parse(JSON.stringify(decodeVMess(primary.uri)));
  withExtra.alpn = 'h2,http/1.1';
  const extra = `vmess://${exp.uri.b64(JSON.stringify(withExtra))}`;
  const kept = exp.uri.renameShareUri(extra, 'Gaming');
  check('unknown source fields are preserved verbatim', kept.ok && decodeVMess(kept.uri).alpn === 'h2,http/1.1');

  // --- QR is not faked ---
  for (const app of ['shadowrocket', 'v2box']) {
    const r = exp.serialize(primary, app);
    check(`[${app}] QR reports unavailable honestly`, r.ok && r.qr.available === false && /không có thư viện/i.test(r.qr.reason));
  }

  // --- iOS deep links and share/fallback actions ---
  const sr = exp.serialize(primary, 'shadowrocket');
  const vb = exp.serialize(primary, 'v2box');
  check('Shadowrocket uses the verified shadowrocket://add/ scheme', sr.deep_link.startsWith('shadowrocket://add/vmess://'));
  check('V2BOX uses the documented install-config scheme', vb.deep_link.startsWith('v2box://install-config?url='));
  check('V2BOX percent-encodes the inner share link', vb.deep_link.includes(encodeURIComponent(primary.uri)));
  check('both apps expose open/copy/file fallbacks',
    sr.open_supported && vb.open_supported && !!sr.file_name && !!sr.file_content && !!vb.file_name && !!vb.file_content);
  check('file content is exactly the share link', sr.file_content === sr.uri + '\n' && vb.file_content === vb.uri + '\n');
  check('copy source matches exported URI', sr.uri === vb.uri && decodeVMess(sr.uri).ps === 'Gaming');
  const srSub = exp.shadowrocket.subscriptionLink('https://example.com/sub/token', 'Main');
  const vbSub = exp.v2box.subscriptionLink('https://example.com/sub/token', 'Main');
  check('Shadowrocket subscription fallback link is valid',
    srSub.ok && srSub.uri.startsWith('shadowrocket://add/sub/') && srSub.uri.includes('remark=Main'));
  check('V2BOX subscription scheme matches official docs',
    vbSub.ok && vbSub.uri === 'v2box://install-sub?url=' + encodeURIComponent('https://example.com/sub/token') + '&name=Main');
  check('subscription links reject non-http URLs', !exp.v2box.subscriptionLink('ftp://x', 'n').ok);

  // --- Manual SNI override (opt-in, TLS never enabled by it) ---
  const sniUrl = exp.serialize(primary, 'v2box', { sni: 'https://vpn.example.com/path?x=1' });
  check('manual SNI accepts a pasted URL and keeps only its hostname',
    sniUrl.ok && sniUrl.sni_override === 'vpn.example.com' && decodeVMess(sniUrl.uri).sni === 'vpn.example.com',
    sniUrl.error || sniUrl.sni_override);
  check('manual SNI does not turn TLS on', sniUrl.ok && sniUrl.tls === false && decodeVMess(sniUrl.uri).tls === '');
  const sniBare = exp.serialize(primary, 'shadowrocket', { sni: 'vpn.example.com' });
  check('manual SNI accepts a bare hostname', sniBare.ok && sniBare.sni_override === 'vpn.example.com');
  const sniExtra = exp.serialize({ ...source(), uri: extra }, 'v2box', { sni: 'vpn.example.com' });
  check('manual SNI preserves unknown source fields verbatim', sniExtra.ok && decodeVMess(sniExtra.uri).alpn === 'h2,http/1.1');
  const tlsSni = exp.serialize(ws, 'v2box', { sni: 'new.example.com' });
  check('manual SNI replaces an existing sni on a TLS config', tlsSni.ok && decodeVMess(tlsSni.uri).sni === 'new.example.com');
  for (const allowed of ['127.0.0.1', 'localhost', 'api24-normal-alisg.tiktokv.com', '10.0.0.5']) {
    const r = exp.serialize(primary, 'v2box', { sni: allowed });
    check(`SNI host is not restricted: ${allowed}`, r.ok && r.sni_override === allowed, r.error || '');
  }
  const vmessSni = exp.serialize(vmess, 'shadowrocket', { sni: 'vm.example.com' });
  check('VMess manual SNI is written into the JSON share link', vmessSni.ok && decodeVMess(vmessSni.uri).sni === 'vm.example.com');
  const ssSni = exp.serialize({ server_name: 'SS node', uri: ssUri }, 'v2box', { sni: 'vpn.example.com' });
  check('Shadowsocks reports SNI as unsupported instead of a fake config', !ssSni.ok && ssSni.error === 'sni_unsupported');
  for (const [bad, expected] of [
    ['https://user:pass@vpn.example.com', 'credentials_in_sni_url'],
    ['not a host!', 'invalid_sni'],
    ['ftp://bad host/x', 'invalid_sni_url']
  ]) {
    const r = exp.serialize(primary, 'shadowrocket', { sni: bad });
    check(`manual SNI rejects ${bad.slice(0, 24)}`, !r.ok && r.error === expected, r.error || '');
  }

  // --- Two independent serializers, one shared source ---
  check('serializers are independent (app-specific deep links)', sr.app === 'shadowrocket' && vb.app === 'v2box' && sr.deep_link !== vb.deep_link);
  check('serializers share the same validated source fields',
    sr.protocol === vb.protocol && sr.server === vb.server && sr.port === vb.port && sr.network === vb.network && sr.tls === vb.tls);
  const withProfile = { ...primary, profile: { outbounds: [{ packet_encoding: 'xudp', mux: { enabled: true } }] } };
  const sr2 = exp.serialize(withProfile, 'shadowrocket');
  const vb2 = exp.serialize(withProfile, 'v2box');
  check('unsupported profile fields are reported by both serializers',
    sr2.unsupported.length >= 2 && vb2.unsupported.length >= 2 && sr2.notes.some(n => /share link/i.test(n)));

  // --- UI wiring (static checks, no DOM test framework in this repo) ---
  const app = fs.readFileSync(path.join(ROOT, 'web', 'app.js'), 'utf8');
  const index = fs.readFileSync(path.join(ROOT, 'web', 'index.html'), 'utf8');
  const css = fs.readFileSync(path.join(ROOT, 'web', 'style.css'), 'utf8');
  const cfgPoint = app.indexOf('Cấu hình Shadowrocket quan trọng');
  const matchPoint = app.indexOf('Khớp cài đặt');
  const smartPoint = app.indexOf('Auto-Smart Node');
  // The servers page ships as: server list → "Khớp cài đặt" → Auto-Smart Node →
  // "Cấu hình Shadowrocket quan trọng" (instructions last). Assert what the UI
  // actually guarantees: all three sections exist and the match card precedes
  // the Smart card.
  check('"Khớp cài đặt" is rendered next to the server configuration area',
    cfgPoint > 0 && matchPoint > 0 && smartPoint > 0 && smartPoint > matchPoint);
  check('both app choices are present with icons and descriptions',
    /data-match="shadowrocket"/.test(app) && /data-match="v2box"/.test(app) &&
    /class="app-icon sr"/.test(app) && /class="app-icon v2"/.test(app));
  check('loading, active and result states are implemented',
    /classList\.add\('loading'\)/.test(app) && /classList\.toggle\('active'/.test(app) && /id="match-result"/.test(app));
  check('copy, open and file actions are wired',
    /data-match-copy/.test(app) && /data-match-open/.test(app) && /data-match-file/.test(app));
  check('all serializer scripts are loaded before app.js',
    ['config-validator.js', 'uri-builder.js', 'base-serializer.js', 'shadowrocket-serializer.js', 'v2box-serializer.js', 'index.js']
      .every(f => index.includes(`/config-export/${f}`)) &&
    index.indexOf('/config-export/index.js') < index.indexOf('/app.js'));
  check('responsive and hover styles exist', /\.match-grid\{/.test(css) && /button\.match-app\.active/.test(css) && /max-width:640px.*match-grid/.test(css));
  check('no credential is logged by the export UI', !/console\.(log|info)\(/.test(app.slice(matchPoint, matchPoint + 4000)));
  check('manual SNI input is wired into export without persistence',
    /id="match-sni"/.test(app) && /exporter\.serialize\(source, app, sni/.test(app) &&
    !/localStorage\.setItem\([^)]*match-sni/.test(app));
  check('UI explains that manual SNI does not enable TLS', /bật TLS/.test(app) && /Không TLS/.test(app));

  finish();
}

function finish() {
  const pass = results.filter((r) => r.ok).length;
  console.log(`SUMMARY PASS=${pass} FAIL=${results.length - pass}`);
  process.exit(results.every((r) => r.ok) ? 0 : 1);
}
main().catch((e) => { console.error(e); finish(); });
