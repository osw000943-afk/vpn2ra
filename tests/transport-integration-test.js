'use strict';

const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const net = require('node:net');
const { spawn } = require('node:child_process');
const T = require('../transport');
const cdb = require('../control/db');
const globalWrapper = require('../control/global-wrapper');

const ROOT = path.resolve(__dirname, '..');
const RUNTIME = path.join(ROOT, 'tests', 'runtime');
const UUID = 'b831381d-6324-4d53-ad4f-8cda48b30811';
const TOKEN = 'transport-integration';
const BLOB_BYTES = 4 * 1024 * 1024;
const results = [];
const children = [];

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
    path.join(ROOT, 'reports', 'runtime', 'transport-integration-tests.json'),
    JSON.stringify({ generated_at: new Date().toISOString(), passed: pass, failed: fail, results }, null, 2) + '\n'
  );
  process.exit(fail ? 1 : 0);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      server.close(() => resolve(port));
    });
  });
}

async function waitPort(port, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const ok = await new Promise((resolve) => {
      const socket = net.connect(port, '127.0.0.1');
      socket.setTimeout(500);
      socket.once('connect', () => { socket.destroy(); resolve(true); });
      socket.once('error', () => resolve(false));
      socket.once('timeout', () => { socket.destroy(); resolve(false); });
    });
    if (ok) return true;
    await sleep(120);
  }
  return false;
}

function writeConfig(name, cfg) {
  fs.mkdirSync(RUNTIME, { recursive: true });
  const file = path.join(RUNTIME, name);
  fs.writeFileSync(file, JSON.stringify(cfg, null, 2) + '\n', { mode: 0o600 });
  return file;
}

function startSingbox(configFile, port, label) {
  const out = fs.openSync(path.join(RUNTIME, `transport-${label}.log`), 'a');
  const child = spawn(path.join(ROOT, 'bin', 'sing-box'), ['run', '-c', configFile], {
    cwd: ROOT,
    detached: true,
    stdio: ['ignore', out, out]
  });
  child.unref();
  children.push(child.pid);
  return waitPort(port).then((ok) => {
    if (!ok) throw new Error(`${label} did not listen on ${port}`);
    return child.pid;
  });
}

function stopChildren() {
  for (const pid of children) {
    try { process.kill(pid, 'SIGTERM'); } catch {}
  }
}

function startBlobServer() {
  const payload = Buffer.alloc(BLOB_BYTES);
  for (let i = 0; i < payload.length; i += 1) payload[i] = (i * 31 + 7) & 0xff;
  const server = http.createServer((req, res) => {
    if (req.method === 'POST') {
      req.resume();
      req.on('end', () => {
        res.writeHead(200, { 'content-length': 2 });
        res.end('ok');
      });
      return;
    }
    res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': payload.length });
    res.end(payload);
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, payload, port: server.address().port })));
}

function socksRequest(socksPort, targetPort, request, timeoutMs = 15000) {
  return new Promise((resolve) => {
    const socket = net.connect(socksPort, '127.0.0.1');
    let phase = 0;
    let buffer = Buffer.alloc(0);
    let settled = false;
    const done = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(value);
    };
    const timer = setTimeout(() => done({ error: 'timeout', phase }), timeoutMs);
    socket.on('connect', () => socket.write(Buffer.from([5, 1, 0])));
    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      if (phase === 0 && buffer.length >= 2) {
        phase = 1;
        buffer = buffer.subarray(2);
        socket.write(Buffer.from([5, 1, 0, 1, 127, 0, 0, 1, (targetPort >> 8) & 0xff, targetPort & 0xff]));
      }
      if (phase === 1 && buffer.length >= 10) {
        phase = 2;
        buffer = buffer.subarray(10);
        socket.write(request);
      }
      if (phase === 2 && buffer.length > 0) {
        const status = Number(buffer.subarray(9, 12).toString());
        const bodyStart = buffer.indexOf('\r\n\r\n') + 4;
        const body = bodyStart > 3 ? buffer.subarray(bodyStart) : buffer;
        if (buffer.includes('\r\n\r\n') && body.length >= Number((buffer.toString().match(/content-length:\s*(\d+)/i) || [])[1] || 0)) {
          done({ status, body });
        }
      }
    });
    socket.on('error', (error) => done({ error: error.message, phase }));
  });
}

function getRequest() {
  return Buffer.from('GET / HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n');
}

function postRequest(body) {
  const payload = Buffer.from(body);
  return Buffer.concat([
    Buffer.from(`POST / HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Length: ${payload.length}\r\nConnection: close\r\n\r\n`),
    payload
  ]);
}

async function main() {
  fs.mkdirSync(RUNTIME, { recursive: true });
  const corePort = await freePort();
  const socksPort = await freePort();

  const blob = await startBlobServer();
  const coreConfig = writeConfig('transport-core.json', {
    log: { level: 'warn', output: path.join(RUNTIME, 'transport-core-stdout.log') },
    inbounds: [{
      type: 'vmess',
      tag: 'vmess-ws-in',
      listen: '127.0.0.1',
      listen_port: corePort,
      users: [{ name: 'integration', uuid: UUID, alterId: 0 }],
      transport: { type: 'ws', path: '/vpn' }
    }],
    outbounds: [{ type: 'direct', tag: 'direct' }],
    route: { rules: [], final: 'direct' }
  });

  let httpServer = null;
  let transportServer = null;
  const previousWrapper = cdb.getSetting(globalWrapper.SETTING_KEY, null);
  try {
    globalWrapper.setConfig({
      ...globalWrapper.getConfig(),
      enabled: true, type: 'ws', path: '/vpn/wrapped', host: '',
      tls_enabled: false, binary_mode: true, scope: 'all'
    });
    await startSingbox(coreConfig, corePort, 'core');
    check('sing-box VMess-WS core started', true, `127.0.0.1:${corePort}`);

    httpServer = http.createServer((req, res) => { res.statusCode = 404; res.end(); });
    await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
    const publicPort = httpServer.address().port;

    const adapter = new T.VpnCoreAdapter();
    const bridges = new Map();
    const upstreams = new Map();
    transportServer = new T.WebSocketTransportServer({
      httpServer,
      configuration: new T.TransportConfiguration({
        transportType: 'ws',
        websocketPath: '/vpn',
        maxFrameBytes: 1048576,
        maxQueueBytes: 33554432,
        maxQueueFrames: 4096
      }),
      allowedPaths: ['/vpn/'],
      authenticate: async ({ path: pathname }) => ({
        ok: pathname.startsWith('/vpn/'),
        identity: 'integration'
      }),
      onConnection: (connection) => {
        const upstream = adapter.createUpstreamEngine({
          singbox_ws_host: '127.0.0.1',
          singbox_ws_port: corePort,
          ws_path: '/vpn'
        });
        upstreams.set(connection.id, upstream);
        bridges.set(connection.id, adapter.bridge(connection, upstream));
      },
      onData: (connection, frame) => {
        const bridge = bridges.get(connection.id);
        if (bridge) bridge.handleFrame(frame);
        else connection.close(1011, 'upstream_unavailable');
      }
    }).start();

    const wrappedProfile = globalWrapper.applyProfile({
      outbounds: [{
        type: 'vmess', tag: 'proxy', server: '127.0.0.1', server_port: publicPort,
        uuid: UUID, security: 'auto', packet_encoding: 'xudp'
      }]
    }, { serverType: 'gaming' });
    const wrappedOutbound = wrappedProfile.outbounds[0];
    check('wrapper-generated gaming profile uses custom WS path', wrappedOutbound.type === 'vmess' &&
      wrappedOutbound.security === 'auto' && wrappedOutbound.transport.type === 'ws' &&
      wrappedOutbound.transport.path === '/vpn/wrapped' && wrappedOutbound.packet_encoding === 'xudp');

    const clientConfig = writeConfig('transport-client.json', {
      log: { level: 'warn', output: path.join(RUNTIME, 'transport-client-stdout.log') },
      inbounds: [{ type: 'socks', tag: 'socks-in', listen: '127.0.0.1', listen_port: socksPort }],
      outbounds: [wrappedOutbound, { type: 'direct', tag: 'direct' }],
      route: { rules: [], final: 'proxy' }
    });
    await startSingbox(clientConfig, socksPort, 'client');
    check('sing-box VMess-WS client started', true, `SOCKS 127.0.0.1:${socksPort}`);
    await sleep(400);

    const small = await socksRequest(socksPort, blob.port, getRequest());
    if (!small.body) {
      for (const [id, upstream] of upstreams) console.log('UPSTREAM_DIAG', id, JSON.stringify(upstream.status()), JSON.stringify(upstream.diagnosticsSnapshot().events.slice(-8)));
    }
    check('real VMess data: GET through engine', small.status === 200 && small.body.equals(blob.payload),
      `result=${JSON.stringify({ status: small.status, bytes: small.body && small.body.length, error: small.error, phase: small.phase })}`);

    const second = await socksRequest(socksPort, blob.port, getRequest());
    check('real VMess data: second GET after session reuse', second.status === 200 && second.body.equals(blob.payload),
      `status=${second.status} bytes=${second.body.length} error=${second.error || ''}`);

    const post = await socksRequest(socksPort, blob.port, postRequest('hello-vmess'));
    check('real VMess data: upload direction', post.status === 200 && post.body.toString() === 'ok',
      `status=${post.status} body=${post.body.toString()} error=${post.error || ''}`);

    const stats = transportServer.stats();
    const diagnostics = stats.diagnostics;
    check('engine relayed binary frames both ways', diagnostics.counters.framesReceived > 0 && diagnostics.counters.framesSent > 0,
      `in=${diagnostics.counters.framesReceived} out=${diagnostics.counters.framesSent} bytesIn=${diagnostics.counters.bytesReceived} bytesOut=${diagnostics.counters.bytesSent}`);
    check('engine relayed the full VMess blob downlink and the requests uplink',
      diagnostics.counters.bytesSent >= BLOB_BYTES * 2 && diagnostics.counters.bytesReceived >= getRequest().length,
      `up=${diagnostics.counters.bytesReceived} down=${diagnostics.counters.bytesSent}`);
    check('engine created upstream for each client session', bridges.size >= 1, `bridges=${bridges.size}`);
    for (const bridge of bridges.values()) bridge.detach();
  } finally {
    stopChildren();
    if (previousWrapper === null) cdb.setSetting(globalWrapper.SETTING_KEY, '');
    else cdb.setSetting(globalWrapper.SETTING_KEY, previousWrapper);
    if (transportServer) transportServer.close();
    if (httpServer) await new Promise((resolve) => httpServer.close(() => resolve()));
    await new Promise((resolve) => blob.server.close(() => resolve()));
    await sleep(200);
  }
  finish();
}

main().catch((error) => {
  console.error(error && error.stack ? error.stack : error);
  stopChildren();
  finish();
});
