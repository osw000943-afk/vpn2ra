'use strict';

const http = require('node:http');
const https = require('node:https');
const crypto = require('node:crypto');

function wsUpgradeProbe(origin, path, timeoutMs = 4000) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => { if (settled) return; settled = true; clearTimeout(hardTimer); resolve(value); };
    // Kept ref'd: startup awaits this probe and must not hang on a dead peer.
    const hardTimer = setTimeout(() => finish({ ok: false, reason: 'probe_timeout' }), timeoutMs);
    const headers = {
      Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13',
      'Sec-WebSocket-Key': crypto.randomBytes(16).toString('base64')
    };
    let req;
    try {
      // 101 arrives as an 'upgrade' event, never as a 'response'.
      const mod = origin.startsWith('https://') ? https : http;
      req = mod.request(`${origin}${path}`, { method: 'GET', headers, timeout: Math.min(3000, timeoutMs - 500), autoSelectFamily: true },
        (res) => { res.resume(); finish({ ok: false, status: res.statusCode, reason: `http_${res.statusCode}` }); });
    } catch (e) { finish({ ok: false, reason: e.code || e.message }); return; }
    req.on('upgrade', (res, socket) => {
      res.resume();
      try { socket.destroy(); } catch {}
      finish({ ok: res.statusCode === 101, status: res.statusCode });
    });
    req.on('timeout', () => { req.destroy(); finish({ ok: false, reason: 'timeout' }); });
    req.on('error', (e) => finish({ ok: false, reason: e.code || e.message }));
    req.end();
  });
}

module.exports = { wsUpgradeProbe };
