(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else if (root) root.TikTunnelConnectionState = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const STATES = [
    'disconnected', 'connecting', 'establishing_tunnel', 'handshaking',
    'connected', 'reconnecting', 'connection_failed'
  ];

  const LABELS = {
    disconnected: 'Disconnected',
    connecting: 'Connecting',
    establishing_tunnel: 'Establishing Tunnel',
    handshaking: 'Handshaking',
    connected: 'Connected',
    reconnecting: 'Reconnecting',
    connection_failed: 'Connection Failed'
  };

  function nextBackoff(attempt, options = {}) {
    const base = Math.max(100, Number(options.baseMs) || 1000);
    const cap = Math.max(base, Number(options.capMs) || 30000);
    const maxAttempts = Math.max(1, Number(options.maxAttempts) || 5);
    const n = Math.max(0, Math.floor(Number(attempt) || 0));
    if (n >= maxAttempts) return null;
    const jitter = Math.min(0.99, Math.max(0, Number(options.jitter) || 0));
    const factor = 1 + (Math.random() * 2 - 1) * jitter;
    return Math.round(Math.min(cap, Math.max(100, base * (2 ** n) * factor)));
  }

  // Additive health taxonomy. The lowercase `state` stays unchanged so the
  // existing dashboard contract keeps working; `health_state` gives operators
  // one signal per failure class with an explicit cause and timestamp.
  const HEALTH = {
    ONLINE: 'ONLINE', CONNECTING: 'CONNECTING', CONNECTED: 'CONNECTED',
    DEGRADED: 'DEGRADED', NO_TRAFFIC: 'NO_TRAFFIC', SERVER_UNREACHABLE: 'SERVER_UNREACHABLE',
    AUTHENTICATION_FAILED: 'AUTHENTICATION_FAILED', DNS_FAILURE: 'DNS_FAILURE',
    TUNNEL_FAILURE: 'TUNNEL_FAILURE', RECONNECTING: 'RECONNECTING', OFFLINE: 'OFFLINE'
  };
  function healthState(result, e) {
    const last = Number(e.lastTrafficAt) || 0;
    const stale = Math.max(1000, Number(e.staleMs) || 30000);
    const live = Number(e.lastLivenessAt) || 0;
    const liveAge = live ? Date.now() - live : Infinity;
    // NO_TRAFFIC means "a tunnel is (or just was) up but carries no payload".
    // It must never describe an account that simply has no live socket: that
    // is OFFLINE/CONNECTING, and reporting NO_TRAFFIC there pushed clients into
    // pointless reconnect cycles. An open socket that still answers keepalives
    // is healthy-but-idle, not quiet/stale.
    const quietStale = e.wsOpen === true && e.bytesObserved === true && last > 0 &&
      Date.now() - last > stale && liveAge > stale;
    if (quietStale) return HEALTH.NO_TRAFFIC;
    if (!e.desired) return HEALTH.OFFLINE;
    if (e.authFailure === true) return HEALTH.AUTHENTICATION_FAILED;
    if (e.dnsFailure === true) return HEALTH.DNS_FAILURE;
    if (e.serverReady === false) return HEALTH.SERVER_UNREACHABLE;
    if (e.internetReachable === false) return HEALTH.DEGRADED;
    if (result.cause === 'tunnel_quiet' || result.cause === 'tunnel_stale_no_recent_bytes') return HEALTH.NO_TRAFFIC;
    if (e.lastError && !result.verified) return HEALTH.TUNNEL_FAILURE;
    if (result.state === 'connected') return HEALTH.ONLINE;
    if (result.state === 'reconnecting') return HEALTH.RECONNECTING;
    if (result.state === 'connecting' || result.state === 'handshaking' || result.state === 'establishing_tunnel') return HEALTH.CONNECTING;
    return HEALTH.OFFLINE;
  }

  function deriveLegacy(e = {}) {
    const now = Number(e.now) || Date.now();
    const desired = e.desired === true;
    const wsOpen = e.wsOpen === true;
    const lastTraffic = Number(e.lastTrafficAt) || 0;
    const hasBytes = lastTraffic > 0 && e.bytesObserved === true;
    const age = lastTraffic ? now - lastTraffic : Infinity;
    const freshMs = Math.max(1000, Number(e.freshMs) || 10000);
    const staleMs = Math.max(freshMs, Number(e.staleMs) || 30000);
    const internetReachable = e.internetReachable;
    const lastError = e.lastError ? String(e.lastError) : '';
    const attempts = Math.max(0, Number(e.attempts) || 0);
    // Socket liveness (WS ping/pong or any frame) is independent from payload
    // traffic. An idle-but-open tunnel answers keepalives, so it must never be
    // reported as a dead tunnel and must never trigger a client reconnect.
    const lastLiveness = Number(e.lastLivenessAt) || 0;
    const livenessAge = lastLiveness ? now - lastLiveness : Infinity;
    const socketAlive = wsOpen && livenessAge <= staleMs;

    if (!desired) return { state: 'disconnected', label: LABELS.disconnected, cause: null, verified: false };
    if (internetReachable === false) {
      return { state: 'connection_failed', label: LABELS.connection_failed,
        cause: 'internet_unreachable', verified: false };
    }
    if (lastError && !hasBytes) {
      return { state: 'connection_failed', label: LABELS.connection_failed,
        cause: lastError, verified: false };
    }
    if (wsOpen && hasBytes && age <= freshMs) {
      return { state: 'connected', label: LABELS.connected, cause: null, verified: true };
    }
    if (socketAlive && hasBytes) {
      // Open socket that still answers keepalives: healthy but idle. Report it
      // as connected with an explicit idle cause instead of "reconnecting".
      return { state: 'connected', label: LABELS.connected, cause: 'tunnel_idle', verified: true };
    }
    if (wsOpen && hasBytes) {
      return { state: 'reconnecting', label: LABELS.reconnecting,
        cause: age > staleMs ? 'tunnel_stale_no_recent_bytes' : 'tunnel_quiet', verified: false };
    }
    if (wsOpen) {
      return { state: e.handshaking ? 'handshaking' : 'establishing_tunnel',
        label: LABELS[e.handshaking ? 'handshaking' : 'establishing_tunnel'],
        cause: hasBytes ? 'tunnel_stale' : null, verified: false };
    }
    if (attempts > 0) {
      return { state: 'reconnecting', label: LABELS.reconnecting,
        cause: lastError || 'tunnel_closed', verified: false };
    }
    return { state: 'connecting', label: LABELS.connecting, cause: null, verified: false };
  }

  function derive(e = {}) {
    const base = deriveLegacy(e);
    const now = Number(e.now) || Date.now();
    return {
      ...base,
      health_state: healthState(base, e),
      timestamp: new Date(now).toISOString(),
      last_check_at: new Date(now).toISOString(),
      signals: {
        process: e.serverReady === undefined ? null : e.serverReady === true,
        tcp: e.internetReachable === undefined ? null : e.internetReachable === true,
        dns: e.dnsFailure === undefined ? null : e.dnsFailure === false,
        transport: e.wsOpen === true,
        tunnel: e.wsOpen === true && e.bytesObserved === true,
        traffic: e.bytesObserved === true && !!e.lastTrafficAt
      }
    };
  }

  return { STATES, HEALTH, LABELS, derive, deriveLegacy, nextBackoff };
});
