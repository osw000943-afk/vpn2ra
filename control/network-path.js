'use strict';

/*
 * Server-side network path discovery.
 *
 * Security contract:
 *  - Only destinations explicitly present in the allow-list are accepted.
 *  - The requested host is resolved once; every probe then uses the resolved
 *    public IP, never the user-supplied string.
 *  - Private, loopback, link-local, multicast and unspecified addresses are
 *    rejected. Nothing user-controlled reaches a shell.
 *  - traceroute/tracepath are spawned with a fixed argument vector and no
 *    shell. Missing binaries degrade to "observation limited", never to
 *    invented hops.
 *  - A per-hop "*" means "no ICMP/TTL response", not measured packet loss.
 *    Packet loss is only reported from the destination TCP probe.
 */

const net = require('node:net');
const dns = require('node:dns').promises;
const { spawn } = require('node:child_process');

const HOST_RE = /^[A-Za-z0-9](?:[A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$/;
const LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;

function normalizeHost(value) {
  const raw = String(value || '').trim().toLowerCase();
  if (!raw || raw.length > 253) return null;
  const host = raw.endsWith('.') ? raw.slice(0, -1) : raw;
  if (host === 'localhost' || host.endsWith('.localhost')) return null;
  if (net.isIP(host)) return host;
  if (!HOST_RE.test(host) || host.includes('..')) return null;
  const labels = host.split('.');
  if (labels.some((l) => !LABEL_RE.test(l))) return null;
  return host;
}

function isPrivateIPv4(ip) {
  return /^0\./.test(ip)
    || /^10\./.test(ip)
    || /^127\./.test(ip)
    || /^169\.254\./.test(ip)
    || /^192\.0\.0\./.test(ip)
    || /^192\.168\./.test(ip)
    || /^198\.1[89]\./.test(ip)
    || /^22[4-9]\./.test(ip)
    || /^2[3-5][0-9]\./.test(ip)
    || (() => { const m = ip.match(/^172\.(\d+)\./); return !!m && Number(m[1]) >= 16 && Number(m[1]) <= 31; })();
}

function isPrivateIPv6(ip) {
  const v = ip.toLowerCase();
  if (v === '::' || v === '::1') return true;
  if (/^f[cd][0-9a-f]{2}:/.test(v)) return true;
  if (/^fe[89ab][0-9a-f]:/.test(v)) return true;
  if (/^ff[0-9a-f]{2}:/.test(v)) return true;
  const v4 = v.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (v4) return isPrivateIPv4(v4[1]);
  return false;
}

function isPublicIp(ip) {
  const family = net.isIP(ip);
  if (family === 4) return !isPrivateIPv4(ip);
  if (family === 6) return !isPrivateIPv6(ip);
  return false;
}

async function resolvePublicAddress(host) {
  if (net.isIP(host)) return isPublicIp(host) ? { ip: host, family: net.isIP(host) } : null;
  try {
    const rows = await dns.lookup(host, { all: true, verbatim: true });
    const hit = rows.find((r) => isPublicIp(r.address));
    return hit ? { ip: hit.address, family: hit.family } : null;
  } catch {
    return null;
  }
}

function tcpProbe(ip, port, timeoutMs = 1200) {
  return new Promise((resolve) => {
    const started = process.hrtime.bigint();
    const socket = net.connect({ host: ip, port });
    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      try { socket.destroy(); } catch {}
      resolve(ok ? Number(process.hrtime.bigint() - started) / 1e6 : null);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
  });
}

function runTool(bin, args, timeoutMs) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'], env: { PATH: process.env.PATH || '/usr/bin:/bin' } });
    } catch (e) {
      resolve({ ok: false, error: e.code || 'spawn_failed', output: '' });
      return;
    }
    let out = '';
    let err = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { child.kill('SIGKILL'); } catch {}
      resolve({ ok: false, error: 'timeout', output: out });
    }, timeoutMs);
    child.stdout.on('data', (b) => { if (out.length < 65536) out += b.toString('utf8'); });
    child.stderr.on('data', (b) => { if (err.length < 8192) err += b.toString('utf8'); });
    child.once('error', (e) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ ok: false, error: e.code || e.message, output: out });
    });
    child.once('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ ok: code === 0, error: code === 0 ? null : `exit_${code}`, output: out, stderr: err });
    });
  });
}

function parseTraceOutput(output) {
  const hops = [];
  for (const line of String(output || '').split(/\r?\n/)) {
    const m = line.match(/^\s*(\d{1,2})\s+(.*)$/);
    if (!m) continue;
    const hop = Number(m[1]);
    if (!Number.isFinite(hop) || hop < 1 || hop > 64) continue;
    const rest = m[2].trim();
    const ipMatch = rest.match(/\b((?:\d{1,3}\.){3}\d{1,3}|[0-9a-f]{0,4}(?::[0-9a-f]{0,4}){2,7})\b/i);
    const msMatch = rest.match(/(\d+(?:\.\d+)?)\s*ms/);
    const isStar = /^\*\s/.test(rest) || rest === '*';
    const ip = ipMatch ? ipMatch[1] : null;
    const rtt = msMatch ? Number(msMatch[1]) : null;
    hops.push({
      hop,
      ip,
      rtt_ms: ip && rtt !== null ? +rtt.toFixed(2) : null,
      responded: !!ip,
      state: ip ? (rtt !== null && rtt >= 150 ? 'high_latency' : 'ok') : 'no_response',
      note: isStar ? 'no_ttl_response' : undefined
    });
  }
  hops.sort((a, b) => a.hop - b.hop);
  return hops;
}

function readDefaultGateway() {
  try {
    const fs = require('node:fs');
    const rows = fs.readFileSync('/proc/net/route', 'utf8').split('\n').slice(1);
    for (const row of rows) {
      const cols = row.trim().split(/\s+/);
      if (cols.length < 3 || cols[1] !== '00000000') continue;
      const hex = cols[2];
      if (!/^[0-9A-Fa-f]{8}$/.test(hex)) continue;
      const ip = [6, 4, 2, 0].map((i) => parseInt(hex.slice(i, i + 2), 16)).join('.');
      return { ip, iface: cols[0] || null };
    }
  } catch {}
  return null;
}

async function discoverPath({ host, port = 443, allowlist = [], maxHops = 16, timeoutMs = 1500 } = {}) {
  const wanted = normalizeHost(host);
  if (!wanted) return { ok: false, error: 'invalid_target' };
  const allowed = new Set((allowlist || []).map((h) => normalizeHost(h)).filter(Boolean));
  if (!allowed.size) return { ok: false, error: 'no_targets_allowed' };
  if (!allowed.has(wanted)) return { ok: false, error: 'target_not_allowed' };

  const resolved = await resolvePublicAddress(wanted);
  if (!resolved) return { ok: false, error: 'target_not_public' };
  const ip = resolved.ip;
  const safePort = Number.isInteger(Number(port)) && Number(port) > 0 && Number(port) < 65536 ? Number(port) : 443;

  const gateway = readDefaultGateway();
  const tools = [
    { name: 'traceroute', args: ['-n', '-q', '1', '-w', String(Math.max(1, Math.round(timeoutMs / 1000))), '-m', String(maxHops), ip] },
    { name: 'tracepath', args: ['-n', '-m', String(maxHops), ip] }
  ];

  let toolUsed = null;
  let traceError = null;
  let hops = [];
  for (const tool of tools) {
    const started = Date.now();
    const r = await runTool(tool.name, tool.args, Math.min(28000, timeoutMs * maxHops + 2500));
    if (r.error === 'ENOENT' || r.error === 'spawn_failed') { traceError = `${tool.name}_unavailable`; continue; }
    toolUsed = { name: tool.name, duration_ms: Date.now() - started };
    hops = parseTraceOutput(r.output);
    if (!hops.length) traceError = r.error || 'no_hops_parsed';
    else break;
  }

  const sampleCount = 4;
  const samples = [];
  for (let i = 0; i < sampleCount; i++) samples.push(await tcpProbe(ip, safePort, Math.min(2000, timeoutMs + 500)));
  const okSamples = samples.filter((x) => x !== null);
  const avg = okSamples.length ? okSamples.reduce((a, b) => a + b, 0) / okSamples.length : null;
  const jitter = okSamples.length > 1
    ? okSamples.slice(1).reduce((sum, x, i) => sum + Math.abs(x - okSamples[i]), 0) / (okSamples.length - 1)
    : null;
  const lossPct = +(((samples.length - okSamples.length) / samples.length) * 100).toFixed(1);

  const responded = hops.filter((h) => h.responded);
  const rtts = responded.map((h) => h.rtt_ms).filter((x) => typeof x === 'number');
  const maxHopRtt = rtts.length ? Math.max(...rtts) : null;
  const limitation = [];
  if (!toolUsed) {
    limitation.push('Traceroute/tracepath is not installed on the cloud host; intermediate hops are unavailable, not empty.');
  } else if (!hops.length) {
    limitation.push('Traceroute ran but returned no parseable hops. No hops are drawn.');
  }
  limitation.push('A hop shown as "no response" may still forward traffic; it is not proof of packet loss or congestion.');
  limitation.push('Destination latency/loss below is measured with TCP connect probes from the cloud VPN server, not from the client device.');

  return {
    ok: true,
    target: { host: wanted, ip, port: safePort, family: resolved.family, allowlisted: true },
    observed_at: new Date().toISOString(),
    vantage: 'cloud-vpn-server',
    gateway: gateway ? { ...gateway, source: '/proc/net/route' } : null,
    tool: toolUsed,
    trace_error: traceError,
    hops,
    destination_probe: {
      method: 'tcp_connect', samples: samples.map((x) => (x === null ? null : +x.toFixed(2))),
      reachable: okSamples.length > 0,
      avg_ms: avg === null ? null : +avg.toFixed(2),
      jitter_ms: jitter === null ? null : +jitter.toFixed(2),
      loss_pct: lossPct,
      source: 'server-side'
    },
    summary: {
      hop_count: hops.length,
      responded_count: responded.length,
      no_response_count: hops.length - responded.length,
      max_hop_rtt_ms: maxHopRtt === null ? null : +maxHopRtt.toFixed(2),
      destination_reachable: okSamples.length > 0,
      high_latency: (avg !== null && avg >= 150) || (maxHopRtt !== null && maxHopRtt >= 150),
      congestion_evidence: okSamples.length > 0 && (lossPct >= 5 || (jitter !== null && jitter >= 40))
    },
    limitations: limitation
  };
}

module.exports = { discoverPath, normalizeHost, isPublicIp, isPrivateIPv4, isPrivateIPv6, readDefaultGateway };
