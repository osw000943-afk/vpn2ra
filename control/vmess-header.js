'use strict';

/*
 * VMess AEAD request header parser (modern alterId=0 wire format).
 *
 * Used by the public port multiplexer to authenticate and attribute raw TCP
 * sessions before forwarding them to the loopback sing-box VMess inbound.
 *
 * Wire layout:
 *   [0..16)      AES-128-ECB auth block: int64 timestamp BE | 4 random | CRC32
 *   [16..34)     AES-128-GCM sealed uint16 header length
 *   [34..42)     8-byte connection nonce
 *   [42..58)     AES-128-GCM sealed VMess request header (length from above)
 *   [58+..]      encrypted application payload
 *
 * Header bytes are accounting overhead and must not be billed as user data.
 * Incomplete headers return null so the caller can keep buffering bytes.
 */

const crypto = require('node:crypto');

const KDF_SALT = 'VMess AEAD KDF';
const AUTH_SALT = 'AES Auth ID Encryption';
const CMD_KEY_SALT = 'c48619fe-8f02-49e0-b9e9-edf763e17e21';
const LENGTH_KEY_SALT = 'VMess Header AEAD Key_Length';
const LENGTH_NONCE_SALT = 'VMess Header AEAD Nonce_Length';
const HEADER_KEY_SALT = 'VMess Header AEAD Key';
const HEADER_NONCE_SALT = 'VMess Header AEAD Nonce';
const AUTH_WINDOW_SECONDS = 120;

function md5(buf) {
  return crypto.createHash('md5').update(buf).digest();
}

function xor(a, b) {
  const out = Buffer.alloc(a.length);
  for (let i = 0; i < a.length; i++) out[i] = a[i] ^ b[i];
  return out;
}

// Reimplementation of sing-vmess KDF: nested HMAC-SHA256 creators.
function kdf(key, salt, paths = []) {
  const values = [Buffer.from(KDF_SALT), Buffer.from(salt), ...paths.map((p) => Buffer.from(p))];
  function hashAt(level, data) {
    if (level === 0) return crypto.createHmac('sha256', values[0]).update(data).digest();
    let keyBytes = values[level];
    if (keyBytes.length > 64) keyBytes = hashAt(level - 1, keyBytes);
    const block = Buffer.concat([keyBytes, Buffer.alloc(64 - keyBytes.length)]);
    const inner = hashAt(level - 1, Buffer.concat([xor(block, Buffer.alloc(64, 0x36)), data]));
    return hashAt(level - 1, Buffer.concat([xor(block, Buffer.alloc(64, 0x5c)), inner]));
  }
  return hashAt(values.length - 1, key);
}

function crc32(buf) {
  let crc = ~0;
  for (const byte of buf) {
    crc ^= byte;
    for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (crc ^ -1) >>> 0;
}

function fnv1a(buf) {
  let hash = 0x811c9dc5;
  for (const byte of buf) {
    hash ^= byte;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

function uuidBytes(uuid) {
  return Buffer.from(String(uuid || '').replace(/-/g, ''), 'hex');
}

function userKey(uuid) {
  return md5(Buffer.concat([uuidBytes(uuid), Buffer.from(CMD_KEY_SALT)]));
}

function authCipherKey(key) {
  return kdf(key, AUTH_SALT).subarray(0, 16);
}

function buildAuthId(uuid, timestamp = Math.floor(Date.now() / 1000), cmdKey) {
  const block = Buffer.alloc(16);
  block.writeBigUInt64BE(BigInt(timestamp), 0);
  crypto.randomFillSync(block, 8, 4);
  block.writeUInt32BE(crc32(block.subarray(0, 12)), 12);
  const key = cmdKey || authCipherKey(userKey(uuid));
  const cipher = crypto.createCipheriv('aes-128-ecb', key, null);
  cipher.setAutoPadding(false);
  return Buffer.concat([cipher.update(block), cipher.final()]);
}

// Identify the authenticated user from the first 16 bytes of a VMess stream.
// `users` is an array of { id, uuid } or { id, key } (precomputed command key).
function identifyUser(head, users) {
  if (!head || head.length < 16 || !Array.isArray(users)) return null;
  const auth = head.subarray(0, 16);
  const now = Math.floor(Date.now() / 1000);
  for (const user of users) {
    const key = user.key || userKey(user.uuid);
    const authKey = user.authKey || authCipherKey(key);
    try {
      const decipher = crypto.createDecipheriv('aes-128-ecb', authKey, null);
      decipher.setAutoPadding(false);
      const plain = Buffer.concat([decipher.update(auth), decipher.final()]);
      const expected = plain.readUInt32BE(12);
      if (crc32(plain.subarray(0, 12)) !== expected) continue;
      const ts = Number(plain.readBigUInt64BE(0));
      if (!Number.isSafeInteger(ts) || Math.abs(ts - now) > AUTH_WINDOW_SECONDS) continue;
      return { userId: user.id, key, authKey, authId: Buffer.from(auth), timestamp: ts };
    } catch {}
  }
  return null;
}

function gcmDecrypt(ciphertext, tag, key, nonce, aad) {
  const decipher = crypto.createDecipheriv('aes-128-gcm', key, nonce);
  decipher.setAuthTag(tag);
  if (aad) decipher.setAAD(aad);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

function parseAddress(plain, cursor) {
  const type = plain[cursor];
  let pos = cursor + 1;
  if (type === 1) {
    if (pos + 4 > plain.length) return null;
    const host = Array.from(plain.subarray(pos, pos + 4)).join('.');
    return { host, kind: 'ip', cursor: pos + 4 };
  }
  if (type === 2) {
    if (pos >= plain.length) return null;
    const len = plain[pos];
    pos += 1;
    if (!len || pos + len > plain.length) return null;
    return { host: plain.toString('latin1', pos, pos + len), kind: 'domain', cursor: pos + len };
  }
  if (type === 3) {
    if (pos + 16 > plain.length) return null;
    const bytes = plain.subarray(pos, pos + 16);
    const parts = [];
    for (let i = 0; i < 16; i += 2) {
      parts.push(bytes[i].toString(16).padStart(2, '0') + bytes[i + 1].toString(16).padStart(2, '0'));
    }
    return { host: parts.join(':'), kind: 'ip', cursor: pos + 16 };
  }
  return null;
}

function parseVmessHeader(head, identity) {
  if (!head || head.length < 58 || !identity) return null;
  const { key, authId } = identity;
  const sealedLength = head.subarray(16, 34);
  const nonce = head.subarray(34, 42);
  let headerLen;
  try {
    const lenPlain = gcmDecrypt(
      sealedLength.subarray(0, 2), sealedLength.subarray(2),
      kdf(key, LENGTH_KEY_SALT, [authId, nonce]).subarray(0, 16),
      kdf(key, LENGTH_NONCE_SALT, [authId, nonce]).subarray(0, 12),
      authId
    );
    headerLen = lenPlain.readUInt16BE(0);
  } catch { return null; }
  if (headerLen < 45 || headerLen > 4096) return null;
  const total = 58 + headerLen;
  if (head.length < total) return null;
  let plain;
  try {
    plain = gcmDecrypt(
      head.subarray(42, 42 + headerLen), head.subarray(42 + headerLen, total),
      kdf(key, HEADER_KEY_SALT, [authId, nonce]).subarray(0, 16),
      kdf(key, HEADER_NONCE_SALT, [authId, nonce]).subarray(0, 12),
      authId
    );
  } catch { return null; }
  if (plain.length !== headerLen) return null;
  const body = plain.subarray(0, headerLen - 4);
  if (fnv1a(body) !== plain.readUInt32BE(headerLen - 4)) return null;
  // version(1) | request nonce(16) | request key(16) | response V(1) |
  // option(1) | padding/security(1) | reserved(1) | command(1) | port(2) | addr
  const cmd = body[37];
  const port = body.readUInt16BE(38);
  const address = cmd === 3 ? null : parseAddress(body, 40);
  if (cmd !== 3 && !address) return null;
  return {
    host: address ? address.host : null,
    port,
    kind: address ? address.kind : 'unknown',
    cmd,
    security: body[35] & 0x0f,
    headerBytes: total
  };
}

function vmessDestination(identity, head) {
  const parsed = parseVmessHeader(head, identity);
  return parsed ? { host: parsed.host, port: parsed.port, kind: parsed.kind } : null;
}

module.exports = {
  userKey, authCipherKey, buildAuthId, identifyUser, parseVmessHeader,
  vmessDestination, crc32, fnv1a, kdf,
  AUTH_WINDOW_SECONDS
};
