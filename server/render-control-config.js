'use strict';

/*
 * Render the server-side sing-box configuration from the database.
 * The renderer is deliberately conservative: no packet logging, no fake
 * inbounds, and only users that are currently allowed to connect.
 */

const fs = require('node:fs');
const path = require('node:path');
const cdb = require('../control/db');
const runtime = require('../config/runtime');
const tfo = require('../control/tfo');

const control = runtime.control;
const mode = control.vpn_mode || 'ws';
const tfoDecision = tfo.resolve(control.tfo_mode);

const users = cdb.activeVpnUsers().map((u) => ({ name: u.username, uuid: u.uuid, alterId: 0 }));

function withTfo(inbound) {
  if (tfoDecision.server) inbound.tcp_fast_open = true;
  return inbound;
}

const inbounds = [
  withTfo({
    type: 'vmess',
    tag: 'vmess-ws-in',
    listen: control.singbox_ws_host,
    listen_port: Number(control.singbox_ws_port),
    users,
    transport: {
      type: 'ws',
      path: control.ws_path || '/vpn'
    }
  }),
  withTfo({
    type: 'vmess',
    tag: 'vmess-tcp-in',
    listen: '127.0.0.1',
    listen_port: Number(control.vmess_tcp_port || 23955),
    users
  })
];

let expCfg = null;
try { expCfg = cdb.getExperimentalConfig(); } catch {}
if (expCfg && expCfg.enabled) {
  const active = cdb.activeVpnUsers();
  let expUsers;
  if (expCfg.uuid_mode === 'shared') {
    // The client URI uses cfg.uuid when set, otherwise each account's own UUID.
    // The inbound must accept exactly those values or shared mode silently fails.
    expUsers = active.map((u) => ({ name: u.username + '-exp', uuid: expCfg.uuid || u.uuid, alterId: 0 }));
  } else {
    for (const u of active) cdb.getOrCreateExperimentalUuid(u.id);
    expUsers = cdb.listExperimentalClients().map((u) => ({ name: u.username + '-exp', uuid: u.uuid, alterId: 0 }));
  }
  const inbound = withTfo({
    type: 'vmess',
    tag: 'vmess-experimental-in',
    listen: '127.0.0.1',
    listen_port: 23956,
    users: expUsers
  });
  if (expCfg.network === 'ws') {
    inbound.transport = { type: 'ws', path: expCfg.ws_path || '/vpn' };
  }
  inbounds.push(inbound);
}

const cfg = {
  log: {
    level: control.log_level || 'warn',
    timestamp: true,
    output: path.join(cdb.ROOT, 'logs', 'sing-box.log')
  },
  dns: { servers: [{ type: 'local', tag: 'local-dns' }] },
  inbounds,
  outbounds: [{ type: 'direct', tag: 'direct' }, { type: 'block', tag: 'block' }],
  route: { rules: [], final: 'direct' }
};

const out = path.join(cdb.ROOT, 'config', 'sing-box.json');
fs.mkdirSync(path.dirname(out), { recursive: true });
const rendered = JSON.stringify(cfg, null, 2) + '\n';
let changed = true;
try { changed = fs.readFileSync(out, 'utf8') !== rendered; } catch {}
// Keep the file (and its mtime) untouched when nothing changed. apply-control
// uses that signal to avoid restarting sing-box — and killing every tunnel —
// for a no-op quota or account update.
if (changed) {
  const tmp = out + '.tmp';
  fs.writeFileSync(tmp, rendered, { mode: 0o600 });
  fs.renameSync(tmp, out);
  fs.chmodSync(out, 0o600);
}
process.stdout.write(`rendered ${users.length} VPN user(s) in ${mode} mode${changed ? '' : ' (unchanged)'} -> ${out}\n`);
