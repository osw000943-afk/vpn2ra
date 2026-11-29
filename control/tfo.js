'use strict';

/*
 * TCP Fast Open capability detection.
 *
 * Linux exposes a bitmask in /proc/sys/net/ipv4/tcp_fastopen:
 *   bit 0 (1) = client-side TFO enabled
 *   bit 1 (2) = server-side TFO enabled
 *
 * Enabling server-side TFO without the kernel bit does not make the connection
 * faster; at best the option is ignored, at worst the listener fails to bind.
 * This module therefore never turns TFO on blindly: callers get an explicit
 * capability object and a safe fallback decision.
 */

const fs = require('node:fs');

const SYSCTL = '/proc/sys/net/ipv4/tcp_fastopen';

function readKernelTfo() {
  let value = null;
  let error = null;
  try {
    const raw = fs.readFileSync(SYSCTL, 'utf8').trim();
    value = Number(raw);
    if (!Number.isFinite(value)) { error = 'not_a_number'; value = null; }
  } catch (e) {
    error = e.code || e.message;
  }
  const bits = value === null ? 0 : value;
  return {
    available: value !== null,
    sysctl_value: value,
    client_enabled: (bits & 1) === 1,
    server_enabled: (bits & 2) === 2,
    source: SYSCTL,
    error
  };
}

function parseMode(mode) {
  const m = String(mode || 'auto').toLowerCase();
  if (m === 'off' || m === '0' || m === 'false') return 'off';
  if (m === 'on' || m === '1' || m === 'true') return 'on';
  return 'auto';
}

/*
 * resolve(mode) returns the decision for server and client use.
 * - auto: enable only when the matching kernel bit is set.
 * - on:   request it when the kernel supports it; otherwise fall back to false.
 * - off:  never enable.
 * The `fallback` flag is true whenever the caller asked for TFO but the kernel
 * cannot provide it, so the failure is visible in logs/API instead of silent.
 */
function resolve(mode = 'auto') {
  const kernel = readKernelTfo();
  const wanted = parseMode(mode);
  const server = wanted === 'off' ? false : kernel.server_enabled;
  const client = wanted === 'off' ? false : kernel.client_enabled;
  return {
    mode: wanted,
    kernel,
    server,
    client,
    fallback: wanted === 'on' && !(kernel.server_enabled || kernel.client_enabled),
    reason: wanted === 'off'
      ? 'disabled_by_configuration'
      : kernel.available
        ? (server || client ? 'kernel_support_detected' : 'kernel_bits_not_enabled')
        : 'kernel_sysctl_unavailable'
  };
}

function serverEnabled(mode = 'auto') {
  return resolve(mode).server;
}

function clientEnabled(mode = 'auto') {
  return resolve(mode).client;
}

function status(mode = 'auto') {
  return resolve(mode);
}

module.exports = { SYSCTL, readKernelTfo, parseMode, resolve, serverEnabled, clientEnabled, status };
