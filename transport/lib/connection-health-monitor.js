'use strict';

const LinkState = Object.freeze({
  IDLE: 'idle',
  CONNECTING: 'connecting',
  WEBSOCKET_OPEN: 'websocket_open',
  TUNNEL_READY: 'tunnel_ready',
  INTERNET_REACHABLE: 'internet_reachable',
  TRAFFIC_FORWARDING: 'traffic_forwarding',
  DEGRADED: 'degraded',
  CLOSED: 'closed'
});

const LABELS = Object.freeze({
  [LinkState.IDLE]: 'Idle',
  [LinkState.CONNECTING]: 'Connecting',
  [LinkState.WEBSOCKET_OPEN]: 'WebSocket open - tunnel not initialized',
  [LinkState.TUNNEL_READY]: 'Tunnel initialized - internet not verified',
  [LinkState.INTERNET_REACHABLE]: 'Internet reachable - no traffic forwarded',
  [LinkState.TRAFFIC_FORWARDING]: 'Connected - traffic forwarding',
  [LinkState.DEGRADED]: 'Degraded - heartbeat missed',
  [LinkState.CLOSED]: 'Closed'
});

class ConnectionHealthMonitor {
  constructor(options = {}) {
    this.keepaliveIntervalMs = Math.max(1000, Number(options.keepaliveIntervalMs) || 20000);
    this.idleTimeoutMs = Math.max(this.keepaliveIntervalMs * 3, Number(options.idleTimeoutMs) || 120000);
    this.maxMisses = Math.max(1, Number(options.maxMisses) || 2);
    this.nowFn = options.nowFn || Date.now;
    this.timerFn = options.timerFn || ((fn, ms) => setTimeout(fn, ms));
    this.clearFn = options.clearFn || ((handle) => clearTimeout(handle));
    this.onPing = options.onPing || (() => {});
    this.onClose = options.onClose || (() => {});
    this.flags = {
      socketOpen: false,
      tunnelInitialized: false,
      internetReachable: false,
      trafficForwarded: false
    };
    this.misses = 0;
    this.pendingPong = false;
    this.lastActivity = this.nowFn();
    this.lastPongAt = this.nowFn();
    this.timer = null;
    this.heartbeatMisses = 0;
  }

  start() {
    this.stop();
    this.timer = this.timerFn(() => this.tick(), this.keepaliveIntervalMs);
    if (this.timer && typeof this.timer.unref === 'function') this.timer.unref();
  }

  stop() {
    if (this.timer !== null) {
      this.clearFn(this.timer);
      this.timer = null;
    }
  }

  tick() {
    const now = this.nowFn();
    if (this.flags.socketOpen && now - this.lastActivity >= this.idleTimeoutMs) {
      this.onClose('idle_timeout');
      return;
    }
    if (this.flags.socketOpen && this.pendingPong) {
      this.misses += 1;
      this.heartbeatMisses += 1;
      if (this.misses > this.maxMisses) {
        this.onClose('heartbeat_timeout');
        return;
      }
    }
    if (this.flags.socketOpen) {
      this.pendingPong = true;
      this.onPing();
    }
    this.start();
  }

  noteActivity() {
    this.lastActivity = this.nowFn();
    this.misses = 0;
    this.pendingPong = false;
  }

  notePong() {
    this.pendingPong = false;
    this.misses = 0;
    this.lastPongAt = this.nowFn();
    this.noteActivity();
  }

  markSocketOpen() {
    this.flags.socketOpen = true;
    this.lastActivity = this.nowFn();
    this.lastPongAt = this.nowFn();
    this.misses = 0;
    this.pendingPong = false;
    this.start();
  }

  markClosed() {
    this.flags.socketOpen = false;
    this.flags.tunnelInitialized = false;
    this.flags.internetReachable = false;
    this.flags.trafficForwarded = false;
    this.pendingPong = false;
    this.stop();
  }

  setTunnelInitialized(value) {
    this.flags.tunnelInitialized = !!value && this.flags.socketOpen;
  }

  setInternetReachable(value) {
    this.flags.internetReachable = !!value && this.flags.tunnelInitialized;
  }

  setTrafficForwarded(value) {
    this.flags.trafficForwarded = !!value && this.flags.internetReachable;
    if (value) this.noteActivity();
  }

  status() {
    const f = this.flags;
    let state = LinkState.IDLE;
    if (f.socketOpen) state = LinkState.WEBSOCKET_OPEN;
    if (f.socketOpen && f.tunnelInitialized) state = LinkState.TUNNEL_READY;
    if (f.socketOpen && f.tunnelInitialized && f.internetReachable) state = LinkState.INTERNET_REACHABLE;
    if (f.socketOpen && f.tunnelInitialized && f.internetReachable && f.trafficForwarded) state = LinkState.TRAFFIC_FORWARDING;
    if (this.misses > 0 && f.socketOpen) state = LinkState.DEGRADED;
    return {
      state,
      label: LABELS[state],
      flags: { ...f },
      misses: this.misses,
      heartbeatMisses: this.heartbeatMisses,
      idleMs: this.nowFn() - this.lastActivity,
      lastPongMs: this.nowFn() - this.lastPongAt
    };
  }
}

module.exports = { ConnectionHealthMonitor, LinkState, LABELS };
