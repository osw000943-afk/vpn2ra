'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const db = require('../api/db');

const { ROOT } = db;
const cfgEnv = require('../config/runtime');
const outDir = path.join(ROOT, 'subscriptions');
fs.mkdirSync(outDir, { recursive: true });

function buildUri(row) {
  // Subscriptions must describe THIS server's live transport, not a separate
  // settings.json that can drift from the running control plane.
  const c = cfgEnv.control;
  const network = c.public_transport === 'ws' ? 'ws' : 'tcp';
  const tls = network === 'ws' && c.tls_enabled === true;
  const host = c.public_tcp_host || c.public_https_host || '';
  const port = network === 'ws' ? (c.public_https_port || c.public_tcp_port) : c.public_tcp_port;
  const obj = {
    v: '2', ps: String(row.name || ''), add: host, port: String(port),
    id: row.uuid, aid: '0', scy: 'auto', net: network, type: 'none',
    host: network === 'ws' ? String(c.public_ws_host || c.tls_hostname || host) : '',
    path: network === 'ws' ? c.ws_path : '',
    tls: tls ? 'tls' : '', sni: tls ? String(c.tls_hostname || host) : ''
  };
  const check = require('../config-export/config-validator').validate({
    protocol: 'vmess', server: host, port, uuid: row.uuid, network
  });
  if (!check.ok) {
    process.stderr.write(`subscription skipped: ${check.error} ${check.reason || ''}\n`);
    return null;
  }
  return `vmess://${Buffer.from(JSON.stringify(obj)).toString('base64')}`;
}

const byToken = new Map();
for (const row of db.listActiveUsers()) {
  const uri = buildUri(row);
  if (!uri) continue;
  if (!byToken.has(row.sub_token)) byToken.set(row.sub_token, []);
  byToken.get(row.sub_token).push(uri);
}

for (const [token, uris] of byToken) {
  const digest = crypto.createHash('sha256').update(token).digest('hex').slice(0, 12);
  const target = path.join(outDir, `${digest}.txt`);
  fs.writeFileSync(target, Buffer.from(uris.join('\n') + '\n').toString('base64'), { mode: 0o600 });
  fs.chmodSync(target, 0o600);
  process.stdout.write(`subscription written: subscriptions/${digest}.txt (${uris.length} link)\n`);
}
