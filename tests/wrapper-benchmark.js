'use strict';

const fs = require('node:fs');
const path = require('node:path');
const cdb = require('../control/db');
const wrapper = require('../control/global-wrapper');

const ROOT = path.resolve(__dirname, '..');
const ITERATIONS = 2000;

const BASE_URI = 'vmess://' + Buffer.from(JSON.stringify({
  v: '2', ps: 'Gaming', add: 'vpn.example.com', port: '443',
  id: 'b831381d-6324-4d53-ad4f-8cda48b30811', aid: '0', scy: 'auto', net: 'tcp',
  type: 'none', host: '', path: '', tls: '', sni: ''
})).toString('base64');
const GAMING_PROFILE = {
  outbounds: [{
    type: 'vmess', tag: 'gaming-proxy', server: 'vpn.example.com', server_port: 443,
    uuid: 'b831381d-6324-4d53-ad4f-8cda48b30811', security: 'auto', packet_encoding: 'xudp'
  }],
  route: { final: 'gaming-proxy' }
};

function median(list) {
  if (!list.length) return null;
  const sorted = list.slice().sort((a, b) => a - b);
  return Number(sorted[Math.floor(sorted.length / 2)].toFixed(4));
}

function measure(label, fn) {
  const rssStart = process.memoryUsage().rss;
  const cpuStart = process.cpuUsage();
  const t0 = process.hrtime.bigint();
  for (let i = 0; i < ITERATIONS; i += 1) fn(i);
  const elapsedMs = Number(process.hrtime.bigint() - t0) / 1e6;
  const cpu = process.cpuUsage(cpuStart);
  const rssDeltaKb = Math.round((process.memoryUsage().rss - rssStart) / 1024);
  return {
    label,
    iterations: ITERATIONS,
    elapsed_ms: Number(elapsedMs.toFixed(2)),
    per_op_ms: Number((elapsedMs / ITERATIONS).toFixed(4)),
    cpu_user_us: cpu.user,
    cpu_system_us: cpu.system,
    rss_delta_kb: rssDeltaKb
  };
}

function main() {
  const previous = cdb.getSetting(wrapper.SETTING_KEY, null);
  try {
    wrapper.setConfig({
      ...wrapper.getConfig(),
      enabled: true, type: 'ws', path: '/vpn/wrapped', host: '',
      tls_enabled: false, binary_mode: true, scope: 'all'
    });
    const samples = [];
    const uriSamples = [];
    const latency = [];
    for (let i = 0; i < 200; i += 1) {
      const t0 = process.hrtime.bigint();
      wrapper.applyUri(BASE_URI, { serverType: 'gaming' });
      latency.push(Number(process.hrtime.bigint() - t0) / 1e6);
    }
    samples.push(measure('applyUri', () => wrapper.applyUri(BASE_URI, { serverType: 'gaming' })));
    samples.push(measure('applyProfile (gaming outbound)', () => wrapper.applyProfile(GAMING_PROFILE, { serverType: 'gaming' })));

    cdb.setSetting(wrapper.SETTING_KEY, JSON.stringify({ ...wrapper.getConfig(), enabled: false }));
    samples.push(measure('disabled no-op applyUri', () => wrapper.applyUri(BASE_URI, { serverType: 'gaming' })));

    let transportReference = null;
    try {
      const t = JSON.parse(fs.readFileSync(path.join(ROOT, 'reports', 'runtime', 'transport-benchmark.json'), 'utf8'));
      transportReference = {
        measured_at: t.measured_at,
        raw_rtt_median_ms: t.current_raw_ws.roundTripMs.median,
        engine_rtt_median_ms: t.websocket_transport_engine.roundTripMs.median,
        raw_throughput_mbps: t.current_raw_ws.throughputMbps.median,
        engine_throughput_mbps: t.websocket_transport_engine.throughputMbps.median
      };
    } catch {}

    const report = {
      measured_at: new Date().toISOString(),
      conditions: {
        iterations: ITERATIONS,
        workload: 'gaming profile wrap + VMess URI wrap (main/gaming/personal use the same transform)',
        note: 'Real measurements on this host. Transform overhead is CPU-only config work; live tunnel latency/throughput is referenced from transport-benchmark.json (loopback, same host). No synthetic numbers.'
      },
      uri_latency_ms: { samples: latency.length, median: median(latency) },
      transforms: samples,
      transport_reference: transportReference,
      interpretation: {
        binary_frames: 'The wrapper never converts payload to Base64; it only rewrites URI/profile transport fields.',
        enabled_cost: 'Per-operation cost is measured above; it happens once when a client config is generated, not per packet.',
        disabled_cost: 'With WRAPPER_ENABLED=0 the transform returns the original URI/profile untouched.'
      }
    };
    fs.mkdirSync(path.join(ROOT, 'reports', 'runtime'), { recursive: true });
    fs.writeFileSync(path.join(ROOT, 'reports', 'runtime', 'wrapper-benchmark.json'), JSON.stringify(report, null, 2) + '\n');
    console.log(JSON.stringify({ uri_latency_median_ms: report.uri_latency_ms.median, transforms: samples.map((s) => ({ label: s.label, per_op_ms: s.per_op_ms, cpu_us: s.cpu_user_us + s.cpu_system_us, rss_delta_kb: s.rss_delta_kb })) }, null, 2));
  } finally {
    if (previous === null) cdb.setSetting(wrapper.SETTING_KEY, '');
    else cdb.setSetting(wrapper.SETTING_KEY, previous);
  }
}

try { main(); } catch (error) { console.error(error && error.stack ? error.stack : error); process.exitCode = 1; }
