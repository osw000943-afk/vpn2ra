'use strict';

/*
 * VLESS request header parser.
 *
 * Layout verified against the bundled sing-box client for IPv4 and domain
 * destinations:
 *   [0]      version
 *   [1..17)  UUID (16 bytes)
 *   [17]     addons length N
 *   [18..18+N) addons
 *   [18+N]   command (1 TCP, 2 UDP, 3 Mux, 4 Rvs)
 *   [19+N..20+N] port (big endian)
 *   [21+N]   address type (1 IPv4, 2 domain, 3 IPv6), then address
 *
 * The header bytes are accounting overhead; they must be subtracted from the
 * billable payload. Incomplete headers return null so the caller can wait for
 * more bytes instead of guessing.
 */

function parseVlessHeader(head) {
  if (!head || head.length < 18) return null;
  const addons = head[17] || 0;
  const at = 18 + addons;
  if (at + 4 > head.length) return null;
  const cmd = head[at];
  const port = head.readUInt16BE(at + 1);
  if (cmd === 3 || cmd === 4) return { host: null, port, kind: 'unknown', cmd, headerBytes: at + 3 };
  const type = head[at + 3];
  let cursor = at + 4;
  let host = null;
  if (type === 1) {
    if (cursor + 4 > head.length) return null;
    host = Array.from(head.subarray(cursor, cursor + 4)).join('.');
    cursor += 4;
  } else if (type === 2) {
    const len = head[cursor];
    if (!len || cursor + 1 + len > head.length) return null;
    cursor += 1;
    host = head.toString('latin1', cursor, cursor + len);
    cursor += len;
  } else if (type === 3) {
    if (cursor + 16 > head.length) return null;
    const b = head.subarray(cursor, cursor + 16);
    const parts = [];
    for (let i = 0; i < 16; i += 2) parts.push(b[i].toString(16).padStart(2, '0') + b[i + 1].toString(16).padStart(2, '0'));
    host = parts.join(':');
    cursor += 16;
  } else return null;
  return { host, port, kind: type === 1 || type === 3 ? 'ip' : 'domain', cmd, headerBytes: cursor };
}

function vlessHeaderLength(head) {
  return parseVlessHeader(head)?.headerBytes || 0;
}

function parseVlessDestination(head) {
  const p = parseVlessHeader(head);
  return p ? { host: p.host, port: p.port, kind: p.kind } : null;
}

module.exports = { parseVlessHeader, vlessHeaderLength, parseVlessDestination };
