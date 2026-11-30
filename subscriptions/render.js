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
  const network = String(cfgEnv.transport || 'tcp').toLowerCase() === 'ws' ? 'ws' : 'tcp';
  const tls = cfgEnv.security === 'tls';
  const obj = {
    v: '2', ps: String(row.name || ''), add: cfgEnv.serverHost, port: String(cfgEnv.serverPort),
    id: row.uuid, aid: '0', scy: 'auto', net: network, type: 'none',
    host: network === 'ws' ? String(cfgEnv.sni || '') : '',
    path: network === 'ws' ? '/vpn' : '',
    tls: tls ? 'tls' : '', sni: tls ? String(cfgEnv.sni || '') : ''
  };
  return `vmess://${Buffer.from(JSON.stringify(obj)).toString('base64')}`;
}

const byToken = new Map();
for (const row of db.listActiveUsers()) {
  if (!byToken.has(row.sub_token)) byToken.set(row.sub_token, []);
  byToken.get(row.sub_token).push(buildUri(row));
}

for (const [token, uris] of byToken) {
  const digest = crypto.createHash('sha256').update(token).digest('hex').slice(0, 12);
  const target = path.join(outDir, `${digest}.txt`);
  fs.writeFileSync(target, Buffer.from(uris.join('\n') + '\n').toString('base64'), { mode: 0o600 });
  fs.chmodSync(target, 0o600);
  process.stdout.write(`subscription written: subscriptions/${digest}.txt (${uris.length} link)\n`);
}
