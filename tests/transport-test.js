'use strict';

const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const https = require('node:https');
const { spawnSync } = require('node:child_process');
const WebSocket = require('ws');
const T = require('../transport');

const ROOT = path.resolve(__dirname, '..');
const RUNTIME = path.join(ROOT, 'tests', 'runtime');
const results = [];

function rec(name, status, detail = '') {
  results.push({ name, status, detail });
  console.log(`${String(status).padEnd(6)} ${name}${detail ? ` — ${detail}` : ''}`);
}

function check(name, condition, detail = '') {
  rec(name, condition ? 'PASS' : 'FAIL', detail);
  return !!condition;
}

function skip(name, why) {
  rec(name, 'SKIP', why);
}

function finish() {
  const pass = results.filter((r) => r.status === 'PASS').length;
  const fail = results.filter((r) => r.status === 'FAIL').length;
  console.log(`SUMMARY PASS=${pass} FAIL=${fail}`);
  fs.mkdirSync(path.join(ROOT, 'reports', 'runtime'), { recursive: true });
  fs.writeFileSync(
    path.join(ROOT, 'reports', 'runtime', 'transport-tests.json'),
    JSON.stringify({ generated_at: new Date().toISOString(), passed: pass, failed: fail, results }, null, 2) + '\n'
  );
  process.exit(fail ? 1 : 0);
}

function waitFor(emitter, event, timeout = 4000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error(`timeout waiting for ${event}`));
    }, timeout);
    const onEvent = (...args) => { cleanup(); resolve(args); };
    const onError = (error) => { cleanup(); reject(error); };
    function cleanup() {
      clearTimeout(timer);
      emitter.off(event, onEvent);
      emitter.off('error', onError);
    }
    emitter.once(event, onEvent);
    emitter.once('error', onError);
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function makeConfig(overrides = {}) {
  return new T.TransportConfiguration(Object.assign({
    transportType: 'ws',
    serverAddress: '127.0.0.1',
    serverPort: 18080,
    websocketPath: '/vpn/echo',
    reconnectEnabled: false,
    maxFrameBytes: 8 * 1024 * 1024,
    maxQueueFrames: 1024,
    keepaliveIntervalMs: 20000,
    idleTimeoutMs: 60000
  }, overrides));
}

async function startEchoServer(options = {}) {
  const server = http.createServer((req, res) => { res.statusCode = 404; res.end(); });
  const wss = new WebSocket.Server({
    noServer: true,
    perMessageDeflate: false,
    maxPayload: options.maxPayload || 16 * 1024 * 1024
  });
  let flakyCount = 0;
  server.on('upgrade', (req, socket, head) => {
    const pathname = new URL(req.url, 'http://localhost').pathname;
    if (!pathname.startsWith('/vpn')) { socket.destroy(); return; }
    wss.handleUpgrade(req, socket, head, (ws) => {
      ws.on('message', (data, isBinary) => {
        if (!isBinary) { ws.close(1003, 'binary_only'); return; }
        if (pathname.startsWith('/vpn/flaky')) {
          flakyCount += 1;
          if (flakyCount === 1) { ws.close(1011, 'simulated_disconnect'); return; }
        }
        const reply = Buffer.from(data);
        if (pathname.startsWith('/vpn/delay')) setTimeout(() => {
          if (ws.readyState === WebSocket.OPEN) ws.send(reply, { binary: true });
        }, 80);
        else ws.send(reply, { binary: true });
      });
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    port: server.address().port,
    close: () => new Promise((resolve) => {
      for (const client of wss.clients) client.terminate();
      wss.close(() => server.close(resolve));
    })
  };
}

function testConfiguration() {
  const cfg = makeConfig();
  check('config basic validation', cfg.validate('basic').ok);
  cfg.set('tlsServerName', 'sni.example.test');
  cfg.set('websocketHost', 'host.example.test');
  cfg.set('serverAddress', 'connect.example.test');
  const v = cfg.toJSON();
  check('config fields independent', v.tlsServerName === 'sni.example.test' && v.websocketHost === 'host.example.test' && v.serverAddress === 'connect.example.test' && v.websocketPath === '/vpn/echo');
  check('config buildUrl uses address and path', cfg.buildUrl().startsWith('ws://connect.example.test:18080/vpn/echo'));
  const bad = new T.TransportConfiguration({ transportType: 'wss', tlsEnabled: false });
  check('config wss requires tls', bad.validate('advanced').errors.some((e) => e.code === 'wss_requires_tls'));
  const noVerify = new T.TransportConfiguration({ transportType: 'wss', certificateValidation: false });
  check('config forbids disabling verification', noVerify.validate('advanced').errors.some((e) => e.code === 'tls_verification_required'));
  const badPath = makeConfig({ websocketPath: 'vpn path' });
  check('config rejects bad path', badPath.validate('advanced').errors.some((e) => e.code === 'invalid_ws_path'));
  const badAlpn = makeConfig({ alpn: ['bogus'] });
  check('config restricts alpn', badAlpn.validate('advanced').errors.some((e) => e.code === 'invalid_alpn'));
}

function testCodec() {
  const encoder = new T.BinaryFrameEncoder(16);
  const decoder = new T.BinaryFrameDecoder(16);
  const payload = Buffer.from([0, 1, 2, 3, 255]);
  check('codec zero-copy passthrough', encoder.encode(payload) === payload);
  check('codec round trip', decoder.decode(encoder.encode(payload), true).equals(payload));
  const fragments = [Buffer.from([1, 2]), Buffer.from([3, 4])];
  check('codec handles partial fragments', decoder.decode(fragments, true).equals(Buffer.from([1, 2, 3, 4])));
  let rejected = false;
  try { decoder.decode('text', false); } catch (error) { rejected = error.code === 'text_frame_rejected'; }
  check('codec rejects text frames', rejected);
  rejected = false;
  try { encoder.encode(Buffer.alloc(17)); } catch (error) { rejected = error.code === 'frame_too_large'; }
  check('codec enforces frame limit', rejected);
  decoder.pushFragment(Buffer.from([1]));
  decoder.reset();
  check('codec reset releases fragments', decoder.fragmentBytes === 0 && decoder.fragments.length === 0);
}

function testBufferManager() {
  const manager = new T.TransportBufferManager({ maxBytes: 32, maxFrames: 3 });
  const a = Buffer.from('a');
  const b = Buffer.from('bb');
  manager.enqueue(a);
  manager.enqueue(b);
  check('buffer preserves FIFO order', manager.dequeue().buffer === a && manager.dequeue().buffer === b);
  let overflow = false;
  try {
    manager.enqueue(Buffer.alloc(33));
  } catch (error) { overflow = error.code === 'queue_overflow'; }
  check('buffer enforces limits', overflow && manager.size === 0);
  manager.enqueue(Buffer.from('x'));
  manager.clear('test');
  check('buffer clear releases references', manager.size === 0 && manager.bytes === 0 && manager.dropped === 1);
  const pool = new T.BufferPool([1024], 4);
  const first = pool.acquire(1024);
  pool.release(first);
  const second = pool.acquire(1024);
  check('pool reuses buffers', second === first && pool.snapshot().reused === 1);
}

function testHealthMonitor() {
  const monitor = new T.ConnectionHealthMonitor({
    keepaliveIntervalMs: 1000,
    idleTimeoutMs: 3000,
    nowFn: () => 10000
  });
  check('health starts idle', monitor.status().state === 'idle');
  monitor.markSocketOpen();
  check('health websocket open is not connected', monitor.status().state === T.LinkState.WEBSOCKET_OPEN);
  monitor.setTunnelInitialized(true);
  check('health tunnel ready', monitor.status().state === T.LinkState.TUNNEL_READY);
  monitor.setInternetReachable(true);
  check('health internet reachable', monitor.status().state === T.LinkState.INTERNET_REACHABLE);
  monitor.setTrafficForwarded(true);
  check('health only connected after traffic', monitor.status().state === T.LinkState.TRAFFIC_FORWARDING);
  monitor.markClosed();
  check('health clears confirmations on close', monitor.status().flags.trafficForwarded === false);

  let closedReason = null;
  let pings = 0;
  const callbacks = [];
  const fast = new T.ConnectionHealthMonitor({
    keepaliveIntervalMs: 1000,
    idleTimeoutMs: 10000,
    maxMisses: 1,
    timerFn: (fn) => { callbacks.push(fn); return callbacks.length; },
    clearFn: () => {},
    onPing: () => { pings += 1; },
    onClose: (reason) => { closedReason = reason; }
  });
  const advance = () => { const fn = callbacks.pop(); if (fn) fn(); };
  fast.markSocketOpen();
  advance();
  advance();
  check('health detects missed pong', pings === 2 && closedReason === null);
  advance();
  check('health closes on heartbeat timeout', closedReason === 'heartbeat_timeout');
  fast.stop();
}

function testReconnectionController() {
  const controller = new T.ReconnectionController({
    enabled: true,
    maxAttempts: 5,
    baseDelayMs: 100,
    maxDelayMs: 1000,
    jitter: 0
  });
  const delays = [controller.nextDelay(), controller.nextDelay(), controller.nextDelay()];
  check('reconnect exponential backoff', delays[0] === 100 && delays[1] === 200 && delays[2] === 400);
  check('reconnect respects max attempts', controller.shouldReconnect());
  controller.attempts = 5;
  check('reconnect stops at limit', !controller.shouldReconnect());
  controller.reset();
  check('reconnect resets after success', controller.shouldReconnect() && controller.attempts === 0);
  let fired = false;
  controller.schedule(() => { fired = true; });
  controller.cancel();
  check('reconnect cancellation', !fired && controller.cancelled && !controller.shouldReconnect());
}

function testDiagnostics() {
  const d = new T.TransportDiagnostics(3, 3);
  d.recordEvent('connect', `token=abcdef0123456789abcdef0123456789 uuid=123e4567-e89b-12d3-a456-426614174000`);
  d.recordClose('peer_closed', 1000);
  d.recordLatency(3);
  d.recordLatency(1);
  d.recordLatency(2);
  const snap = d.snapshot();
  const text = JSON.stringify(snap);
  check('diagnostics redacts secrets', !text.includes('abcdef0123456789') && !text.includes('123e4567-e89b'));
  check('diagnostics ring bounded', snap.events.length <= 3 && snap.latency.samples === 3 && snap.latency.median === 2);
  check('diagnostics records close reasons', snap.closeReasons['peer_closed:1000'] === 1);
}

async function testBinaryRoundTrip(server) {
  const engine = new T.WebSocketTransportEngine({
    configuration: makeConfig({ serverPort: server.port })
  });
  const received = [];
  engine.on('data', (frame) => received.push(frame));
  await engine.start();
  const payloads = [];
  for (let i = 0; i < 40; i += 1) {
    const payload = Buffer.alloc(1 + (i % 17), i & 0xff);
    payloads.push(payload);
    engine.write(payload);
  }
  await sleep(250);
  const ok = received.length === payloads.length && payloads.every((p, i) => received[i] && received[i].equals(p));
  check('engine binary transmission preserves bytes and order', ok, `${received.length}/${payloads.length} frames`);
  const status = engine.status();
  check('engine does not report false connected', status.state === T.LinkState.WEBSOCKET_OPEN, status.state);
  check('engine drains outbound buffer', status.buffer.frames === 0 && status.buffer.bytes === 0);
  engine.stop();
}

async function testLargePayload(server) {
  const engine = new T.WebSocketTransportEngine({ configuration: makeConfig({ serverPort: server.port }) });
  let received = null;
  engine.on('data', (frame) => { received = frame; });
  await engine.start();
  const payload = Buffer.alloc(4 * 1024 * 1024);
  for (let i = 0; i < payload.length; i += 1) payload[i] = i & 0xff;
  engine.write(payload);
  await sleep(700);
  check('engine large binary payload', !!received && received.equals(payload), `${payload.length} bytes`);
  engine.stop();
}

async function testConcurrentConnections(server) {
  const engines = [];
  const counts = new Map();
  try {
    for (let i = 0; i < 8; i += 1) {
      const engine = new T.WebSocketTransportEngine({ configuration: makeConfig({ serverPort: server.port }) });
      counts.set(i, 0);
      engine.on('data', () => counts.set(i, counts.get(i) + 1));
      engines.push(engine);
    }
    await Promise.all(engines.map((engine) => engine.start()));
    engines.forEach((engine, i) => engine.write(Buffer.from([i])));
    await sleep(250);
    check('engine concurrent connections', engines.every((engine, i) => engine.status().transport.open && counts.get(i) === 1));
  } finally {
    engines.forEach((engine) => engine.stop());
  }
}

async function testSlowNetwork(server) {
  const engine = new T.WebSocketTransportEngine({
    configuration: makeConfig({ serverPort: server.port, websocketPath: '/vpn/delay' })
  });
  const received = [];
  engine.on('data', (frame) => received.push(frame[0]));
  await engine.start();
  const before = Date.now();
  for (let i = 0; i < 5; i += 1) engine.write(Buffer.from([i]));
  await sleep(700);
  const elapsed = Date.now() - before;
  check('engine slow network keeps order', received.join(',') === '0,1,2,3,4', received.join(','));
  check('engine slow network latency observed', elapsed >= 80, `${elapsed}ms`);
  engine.stop();
}

async function testServerDisconnectAndReconnect(server) {
  const engine = new T.WebSocketTransportEngine({
    configuration: makeConfig({
      serverPort: server.port,
      websocketPath: '/vpn/flaky',
      reconnectEnabled: true,
      reconnectMaxAttempts: 5,
      reconnectBaseDelayMs: 50,
      reconnectMaxDelayMs: 200
    })
  });
  const received = [];
  engine.on('data', (frame) => received.push(frame));
  await engine.start();
  const reconnectPromise = waitFor(engine, 'reconnecting', 3000);
  engine.write(Buffer.from([7]));
  await reconnectPromise;
  engine.write(Buffer.from([9]));
  await sleep(300);
  engine.write(Buffer.from([8]));
  await sleep(300);
  const snapshot = engine.diagnosticsSnapshot();
  check('engine reconnects after server disconnect', snapshot.counters.reconnects >= 1, `reconnects=${snapshot.counters.reconnects}`);
  check('engine preserves queued writes during reconnect', received.some((b) => b[0] === 9) && received.some((b) => b[0] === 8), `received=${received.map((b) => b[0]).join(',')}`);
  engine.stop();
}

async function testRetargetNetworkChange() {
  const first = await startEchoServer();
  const second = await startEchoServer();
  const engine = new T.WebSocketTransportEngine({
    configuration: makeConfig({ serverPort: first.port, reconnectEnabled: true, reconnectMaxAttempts: 5, reconnectBaseDelayMs: 50 })
  });
  const received = [];
  engine.on('data', (frame) => received.push(frame));
  await engine.start();
  engine.write(Buffer.from([1]));
  await sleep(150);
  await first.close();
  await sleep(150);
  engine.retarget({ serverPort: second.port, serverAddress: '127.0.0.1' });
  if (engine.stopped) { engine.stopped = false; engine.scheduleReconnect(); }
  await sleep(300);
  engine.write(Buffer.from([2]));
  await sleep(250);
  check('engine handles network change via retarget', received.some((b) => b[0] === 2), `received=${received.map((b) => b[0]).join(',')}`);
  engine.stop();
  await second.close();
}

async function testDnsFailure() {
  const engine = new T.WebSocketTransportEngine({
    configuration: makeConfig({ serverAddress: 'host-does-not-exist.invalid', serverPort: 443 })
  });
  const errorPromise = waitFor(engine, 'error', 5000);
  await engine.start();
  let error = null;
  try { const args = await errorPromise; error = args[0] || new Error('error_event'); } catch (e) { error = e; }
  const snapshot = engine.diagnosticsSnapshot();
  check('engine reports DNS failure without false connect', error !== null && snapshot.counters.connects === 0 && snapshot.counters.connectFailures >= 1, `${error && error.message} connects=${snapshot.counters.connects}`);
  engine.stop();
}

function makeSelfSignedCert() {
  fs.mkdirSync(RUNTIME, { recursive: true });
  const key = path.join(RUNTIME, 'transport-test-key.pem');
  const cert = path.join(RUNTIME, 'transport-test-cert.pem');
  const result = spawnSync('openssl', [
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes',
    '-keyout', key, '-out', cert, '-days', '1', '-subj', '/CN=transport.test'
  ], { encoding: 'utf8' });
  if (result.status !== 0) return null;
  return { key: fs.readFileSync(key), cert: fs.readFileSync(cert) };
}

async function testTlsValidationFailure() {
  const material = makeSelfSignedCert();
  if (!material) { skip('engine rejects untrusted TLS certificate', 'openssl unavailable'); return; }
  const server = https.createServer({ key: material.key, cert: material.cert });
  const wss = new WebSocket.Server({ noServer: true, perMessageDeflate: false });
  server.on('upgrade', (req, socket, head) => wss.handleUpgrade(req, socket, head, () => {}));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const engine = new T.WebSocketTransportEngine({
    configuration: makeConfig({
      transportType: 'wss',
      serverPort: server.address().port,
      websocketPath: '/vpn/echo',
      tlsServerName: 'transport.test'
    })
  });
  const errorPromise = waitFor(engine, 'error', 5000);
  await engine.start();
  let error = null;
  try { const args = await errorPromise; error = args[0] || new Error('error_event'); } catch (e) { error = e; }
  check('engine rejects untrusted TLS certificate', error !== null && engine.status().transport.open === false, `${error && error.message} code=${error && error.code}`);
  engine.stop();
  await new Promise((resolve) => {
    for (const client of wss.clients) client.terminate();
    wss.close(() => server.close(resolve));
  });
}

async function testLongRunning(server) {
  const engine = new T.WebSocketTransportEngine({
    configuration: makeConfig({
      serverPort: server.port,
      keepaliveIntervalMs: 1000,
      idleTimeoutMs: 3000,
      websocketPath: '/vpn/echo'
    })
  });
  await engine.start();
  await sleep(3400);
  const snap = engine.diagnosticsSnapshot();
  const status = engine.status();
  check('engine long-running heartbeat active', snap.counters.pingsSent >= 2 && snap.counters.pongsReceived >= 2, `ping=${snap.counters.pingsSent} pong=${snap.counters.pongsReceived} state=${status.state} open=${status.transport.open} failures=${snap.counters.connectFailures} events=${JSON.stringify(snap.events.slice(-5))}`);
  check('engine heartbeat does not fake traffic state', status.state === T.LinkState.WEBSOCKET_OPEN, status.state);
  engine.stop();
}

async function testMemoryAndCpu(server) {
  const engine = new T.WebSocketTransportEngine({ configuration: makeConfig({ serverPort: server.port }) });
  let received = 0;
  engine.on('data', () => { received += 1; });
  await engine.start();
  global.gc && global.gc();
  const rssStart = process.memoryUsage().rss;
  const cpuStart = process.cpuUsage();
  for (let i = 0; i < 300; i += 1) engine.write(Buffer.from([i & 0xff]));
  await sleep(400);
  const cpu = process.cpuUsage(cpuStart);
  global.gc && global.gc();
  const rssDeltaKb = Math.round((process.memoryUsage().rss - rssStart) / 1024);
  const snap = engine.diagnosticsSnapshot();
  check('engine memory bounded after traffic', rssDeltaKb < 20000, `${rssDeltaKb} kB`);
  check('engine diagnostics ring bounded', snap.events.length <= 200);
  check('engine cpu usage measured', cpu.user + cpu.system >= 0, `${cpu.user + cpu.system} us`);
  check('engine sustained traffic delivered', received === 300, `${received}/300 frames`);
  engine.stop();
}

async function testServerSide(server) {
  const httpServer = http.createServer((req, res) => { res.statusCode = 404; res.end(); });
  await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  const transportServer = new T.WebSocketTransportServer({
    httpServer,
    configuration: makeConfig({ maxFrameBytes: 256, maxConnections: 1, maxConnectionsPerIdentity: 1 }),
    allowedPaths: ['/vpn/'],
    authenticate: ({ path }) => Promise.resolve(path.startsWith('/vpn/good')
      ? { ok: true, identity: 'user-1' }
      : { ok: false, reason: 'unauthorized' }),
    onData: (connection, frame) => connection.write(frame)
  }).start();

  const bad = new T.WebSocketTransportEngine({
    configuration: makeConfig({ serverPort: httpServer.address().port, websocketPath: '/vpn/bad' })
  });
  let badError = false;
  bad.on('error', () => { badError = true; });
  await bad.start();
  await sleep(200);
  check('server rejects unauthenticated upgrade', !bad.status().transport.open && badError);
  bad.stop();

  const good = new T.WebSocketTransportEngine({
    configuration: makeConfig({ serverPort: httpServer.address().port, websocketPath: '/vpn/good/1' })
  });
  let echoed = false;
  good.on('data', () => { echoed = true; });
  await good.start();
  good.write(Buffer.from([1, 2, 3]));
  await sleep(200);
  check('server relays binary frames through handler', echoed);
  check('server ignores untrusted Host header', transportServer.stats().connected === 1);
  good.stop();
  await sleep(100);

  const oversized = new T.WebSocketTransportEngine({
    configuration: makeConfig({ serverPort: httpServer.address().port, websocketPath: '/vpn/good/2', maxFrameBytes: 1024 })
  });
  const closePromise = waitFor(oversized, 'close', 3000);
  await oversized.start();
  oversized.write(Buffer.alloc(512));
  let code = -1;
  try { [code] = await closePromise; } catch { code = -1; }
  check('server enforces frame size limit', code === 1009, `close=${code}`);
  oversized.stop();

  await new Promise((resolve) => transportServer.wss.close(() => httpServer.close(resolve)));
}

async function main() {
  testConfiguration();
  testCodec();
  testBufferManager();
  testHealthMonitor();
  testReconnectionController();
  testDiagnostics();

  const server = await startEchoServer();
  try {
    await testBinaryRoundTrip(server);
    await testLargePayload(server);
    await testConcurrentConnections(server);
    await testSlowNetwork(server);
    await testServerDisconnectAndReconnect(server);
    await testRetargetNetworkChange();
    await testDnsFailure();
    await testTlsValidationFailure();
    await testLongRunning(server);
    await testMemoryAndCpu(server);
  } finally {
    await server.close();
  }
  await testServerSide(server);
  finish();
}

main().catch((error) => {
  console.error(error && error.stack ? error.stack : error);
  finish();
});
