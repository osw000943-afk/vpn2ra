'use strict';

function redact(text) {
  if (typeof text !== 'string') return '';
  return text
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '[uuid]')
    .replace(/\b[0-9a-f]{32,}\b/gi, '[hex]')
    .replace(/\b(sk|pk|api[_-]?key|token|secret|authorization|password)[=:]\s*\S+/gi, '$1=[redacted]');
}

class TransportDiagnostics {
  constructor(maxEvents = 200, maxLatencySamples = 100) {
    this.maxEvents = maxEvents;
    this.maxLatencySamples = maxLatencySamples;
    this.counters = {
      connectAttempts: 0,
      connects: 0,
      reconnects: 0,
      connectFailures: 0,
      framesSent: 0,
      framesReceived: 0,
      bytesSent: 0,
      bytesReceived: 0,
      pingsSent: 0,
      pongsReceived: 0,
      heartbeatMisses: 0,
      idleCloses: 0,
      overflows: 0,
      frameErrors: 0,
      backpressureEvents: 0,
      reconnectsExhausted: 0
    };
    this.closeReasons = new Map();
    this.events = [];
    this.latencies = [];
    this.startedAt = Date.now();
  }

  inc(key, amount = 1) {
    if (!Object.prototype.hasOwnProperty.call(this.counters, key)) return;
    this.counters[key] += amount;
  }

  recordEvent(type, detail = '') {
    this.events.push({ at: Date.now(), type, detail: redact(detail).slice(0, 300) });
    if (this.events.length > this.maxEvents) this.events.shift();
  }

  recordClose(reason = 'unknown', code = 1000) {
    const key = `${reason}:${code}`;
    this.closeReasons.set(key, (this.closeReasons.get(key) || 0) + 1);
    this.recordEvent('close', `${reason} (${code})`);
  }

  recordLatency(ms) {
    if (!Number.isFinite(ms)) return;
    this.latencies.push(ms);
    if (this.latencies.length > this.maxLatencySamples) this.latencies.shift();
  }

  latencySummary() {
    if (this.latencies.length === 0) return { samples: 0, min: null, median: null, max: null };
    const sorted = this.latencies.slice().sort((a, b) => a - b);
    return {
      samples: sorted.length,
      min: Number(sorted[0].toFixed(2)),
      median: Number(sorted[Math.floor(sorted.length / 2)].toFixed(2)),
      max: Number(sorted[sorted.length - 1].toFixed(2))
    };
  }

  snapshot() {
    return {
      uptimeMs: Date.now() - this.startedAt,
      counters: { ...this.counters },
      closeReasons: Object.fromEntries(this.closeReasons),
      latency: this.latencySummary(),
      events: this.events.slice()
    };
  }
}

module.exports = { TransportDiagnostics, redact };
