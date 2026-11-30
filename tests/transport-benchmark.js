'use strict';

const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const WebSocket = require('ws');
const T = require('../transport');

const ROOT = path.resolve(__dirname, '..');
const ITERATIONS = 100;
const PAYLOAD_BYTES = 1000;
const CHUNKS = 24;
const CHUNK_BYTES = 256 * 1024;

function median(list) {
  if (!list.length) return null;
  const sorted = list.slice().sort((a, b) => a - b);
  return Number(sorted[Math.floor(sorted.length / 2)].toFixed(3));
}

function percentile(list, pct) {
  if (!list.length) return null;
  const sorted = list.slice().sort((a, b) => a - b);
  return Number(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * pct / 100))].toFixed(3));
}

function average(list) {
  if (!list.length) return null;
  return Number((list.reduce((sum, n) => sum + n, 0) / list.length).toFixed(3));
}

function waitFor(emitter, event, timeout = 5000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { cleanup(); reject(new Error(`timeout:${event}`)); }, timeout);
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

function engineConfig(port) {
  return new T.TransportConfiguration({
    transportType: 'ws',
    serverAddress: '127.0.0.1',
    serverPort: port,
    websocketPath: '/vpn/bench',
    maxFrameBytes: 2 * 1024 * 1024,
    maxQueueBytes: 16 * 1024 * 1024,
    maxQueueFrames: 1024,
    reconnectEnabled: false
  });
}

function rawUrl(port) {
  return `ws://127.0.0.1:${port}/vpn/bench`;
}

function rawOpen(port) {
  const ws = new WebSocket(rawUrl(port), { perMessageDeflate: false, maxPayload: 2 * 1024 * 1024 });
  return waitFor(ws, 'open').then(() => ws);
}

async function startServer() {
  const server = http.createServer((req, res) => { res.statusCode = 404; res.end(); });
  const wss = new WebSocket.Server({ noServer: true, perMessageDeflate: false, maxPayload: 4 * 1024 * 1024 });
  server.on('upgrade', (req, socket, head) => {
    if (!req.url.startsWith('/vpn/bench')) { socket.destroy(); return; }
    wss.handleUpgrade(req, socket, head, (ws) => {
      ws.on('message', (data, isBinary) => {
        if (isBinary) ws.send(data, { binary: true });
      });
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    port: server.address().port,
    wss,
    close: () => new Promise((resolve) => {
      for (const client of wss.clients) client.terminate();
      wss.close(() => server.close(resolve));
    })
  };
}

function serverBytesRead(wss) {
  let bytes = 0;
  for (const client of wss.clients) bytes += client._socket ? client._socket.bytesRead : 0;
  return bytes;
}

async function benchRaw(server) {
  const samples = { connectMs: [], rttMs: [], throughputMbps: [] };
  const payload = Buffer.alloc(PAYLOAD_BYTES, 7);
  const big = Buffer.alloc(CHUNK_BYTES, 3);

  for (let i = 0; i < 6; i += 1) {
    const start = process.hrtime.bigint();
    const ws = await rawOpen(server.port);
    samples.connectMs.push(Number(process.hrtime.bigint() - start) / 1e6);
    ws.close();
  }

  const ws = await rawOpen(server.port);
  let pending = 0;
  const latencies = [];
  const startTimes = new Map();
  ws.on('message', (data) => {
    const index = startTimes.get(data[0]);
    if (index !== undefined) {
      latencies.push(Number(process.hrtime.bigint() - index) / 1e6);
      startTimes.delete(data[0]);
      pending -= 1;
    }
  });
  for (let i = 0; i < ITERATIONS; i += 1) {
    const frame = Buffer.from(payload);
    frame[0] = i % 256;
    startTimes.set(frame[0], process.hrtime.bigint());
    pending += 1;
    ws.send(frame, { binary: true });
    while (pending > 4) await new Promise((resolve) => setTimeout(resolve, 1));
  }
  while (pending > 0) await new Promise((resolve) => setTimeout(resolve, 5));
  samples.rttMs = latencies;

  const bytesBefore = serverBytesRead(server.wss);
  const t0 = process.hrtime.bigint();
  let received = 0;
  const onData = () => { received += 1; };
  ws.on('message', onData);
  for (let i = 0; i < CHUNKS; i += 1) ws.send(big, { binary: true });
  while (received < CHUNKS) await new Promise((resolve) => setTimeout(resolve, 5));
  const seconds = Number(process.hrtime.bigint() - t0) / 1e9;
  samples.throughputMbps.push((CHUNKS * CHUNK_BYTES * 8) / seconds / 1e6);
  samples.overheadBytesPerFrame = Math.round((serverBytesRead(server.wss) - bytesBefore - CHUNKS * CHUNK_BYTES) / CHUNKS);
  ws.close();

  return {
    connectMs: { samples: samples.connectMs.length, median: median(samples.connectMs), average: average(samples.connectMs) },
    roundTripMs: { samples: samples.rttMs.length, median: median(samples.rttMs), p95: percentile(samples.rttMs, 95) },
    throughputMbps: { samples: samples.throughputMbps.length, median: median(samples.throughputMbps) },
    measuredFrameOverheadBytes: samples.overheadBytesPerFrame
  };
}

async function benchEngine(server) {
  const samples = { connectMs: [], rttMs: [], throughputMbps: [] };
  const payload = Buffer.alloc(PAYLOAD_BYTES, 7);
  const big = Buffer.alloc(CHUNK_BYTES, 3);

  for (let i = 0; i < 6; i += 1) {
    const engine = new T.WebSocketTransportEngine({ configuration: engineConfig(server.port) });
    const start = process.hrtime.bigint();
    await engine.start();
    samples.connectMs.push(Number(process.hrtime.bigint() - start) / 1e6);
    engine.stop();
  }

  const engine = new T.WebSocketTransportEngine({ configuration: engineConfig(server.port) });
  const latencies = [];
  const startTimes = new Map();
  let pending = 0;
  engine.on('data', (frame) => {
    const index = startTimes.get(frame[0]);
    if (index !== undefined) {
      latencies.push(Number(process.hrtime.bigint() - index) / 1e6);
      startTimes.delete(frame[0]);
      pending -= 1;
    }
  });
  await engine.start();
  for (let i = 0; i < ITERATIONS; i += 1) {
    const frame = Buffer.from(payload);
    frame[0] = i % 256;
    startTimes.set(frame[0], process.hrtime.bigint());
    pending += 1;
    engine.write(frame);
    while (pending > 4) await new Promise((resolve) => setTimeout(resolve, 1));
  }
  while (pending > 0) await new Promise((resolve) => setTimeout(resolve, 5));
  samples.rttMs = latencies;

  const bytesBefore = serverBytesRead(server.wss);
  const t0 = process.hrtime.bigint();
  let received = 0;
  engine.on('data', () => { received += 1; });
  for (let i = 0; i < CHUNKS; i += 1) engine.write(big);
  while (received < CHUNKS) await new Promise((resolve) => setTimeout(resolve, 5));
  const seconds = Number(process.hrtime.bigint() - t0) / 1e9;
  samples.throughputMbps.push((CHUNKS * CHUNK_BYTES * 8) / seconds / 1e6);
  samples.overheadBytesPerFrame = Math.round((serverBytesRead(server.wss) - bytesBefore - CHUNKS * CHUNK_BYTES) / CHUNKS);
  const diagnostics = engine.diagnosticsSnapshot();
  engine.stop();

  return {
    connectMs: { samples: samples.connectMs.length, median: median(samples.connectMs), average: average(samples.connectMs) },
    roundTripMs: { samples: samples.rttMs.length, median: median(samples.rttMs), p95: percentile(samples.rttMs, 95) },
    throughputMbps: { samples: samples.throughputMbps.length, median: median(samples.throughputMbps) },
    measuredFrameOverheadBytes: samples.overheadBytesPerFrame,
    engineCounters: diagnostics.counters
  };
}

async function main() {
  const server = await startServer();
  try {
    const raw = await benchRaw(server);
    const engine = await benchEngine(server);
    const report = {
      measured_at: new Date().toISOString(),
      conditions: {
        host: '127.0.0.1 loopback',
        tls: false,
        transport: 'ws binary frames',
        server: 'single local echo WebSocketServer shared by both runs',
        payload_bytes: PAYLOAD_BYTES,
        rtt_iterations: ITERATIONS,
        throughput_chunks: CHUNKS,
        chunk_bytes: CHUNK_BYTES,
        note: 'Real measurements on loopback only. This is a transport microbenchmark, not a VPN end-to-end test. No synthetic values.'
      },
      current_raw_ws: raw,
      websocket_transport_engine: engine,
      comparison: {
        connect_median_ratio: Number((engine.connectMs.median / raw.connectMs.median).toFixed(3)),
        rtt_median_ratio: Number((engine.roundTripMs.median / raw.roundTripMs.median).toFixed(3)),
        throughput_ratio: Number((engine.throughputMbps.median / raw.throughputMbps.median).toFixed(3)),
        overhead_equal: engine.measuredFrameOverheadBytes === raw.measuredFrameOverheadBytes
      }
    };
    fs.mkdirSync(path.join(ROOT, 'reports', 'runtime'), { recursive: true });
    fs.writeFileSync(
      path.join(ROOT, 'reports', 'runtime', 'transport-benchmark.json'),
      JSON.stringify(report, null, 2) + '\n'
    );
    console.log(JSON.stringify(report.comparison, null, 2));
    console.log(`report: reports/runtime/transport-benchmark.json`);
  } finally {
    await server.close();
  }
}

main().catch((error) => {
  console.error(error && error.stack ? error.stack : error);
  process.exitCode = 1;
});
