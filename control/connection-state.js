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
    return Math.min(cap, base * (2 ** n));
  }

  function derive(e = {}) {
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

  return { STATES, LABELS, derive, nextBackoff };
});
