'use strict';

/*
 * TLS certificate loading, validation and hot reload.
 *
 * Production rules:
 *  - certificate and key must be readable files owned by the service user;
 *  - the certificate must currently be valid (not expired, not future-dated);
 *  - the private key must match the certificate;
 *  - SNI hostnames are checked against the configured allow-list and the
 *    certificate SAN list before a handshake is accepted.
 *
 * There is intentionally no "skip verification" switch. A bad certificate
 * stops the listener instead of silently degrading transport security.
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const tls = require('node:tls');

function readPem(file) {
  const text = fs.readFileSync(file, 'utf8');
  if (!/-----BEGIN [A-Z ]+-----/.test(text)) throw new Error(`not a PEM file: ${file}`);
  return text;
}

function parseSan(cert) {
  const raw = String(cert.subjectAltName || '');
  const dns = [];
  const ips = [];
  for (const part of raw.split(/,\s*/)) {
    const m = part.match(/^(DNS|IP Address):(.+)$/i);
    if (!m) continue;
    if (m[1].toLowerCase() === 'dns') dns.push(m[2].trim().toLowerCase());
    else ips.push(m[2].trim());
  }
  return { dns, ips };
}

function normalizeHost(host) {
  return String(host || '').trim().toLowerCase().replace(/\.$/, '');
}

function hostMatches(pattern, host) {
  const p = normalizeHost(pattern);
  const h = normalizeHost(host);
  if (!p || !h) return false;
  if (p === h) return true;
  if (p.startsWith('*.')) {
    const suffix = p.slice(1);
    return h.endsWith(suffix) && h.length > suffix.length && !h.slice(0, -suffix.length).includes('.');
  }
  return false;
}

function certificateInfo(cert, key, { hostnames = [], allowExpired = false, now = Date.now() } = {}) {
  const validFrom = Date.parse(cert.validFrom);
  const validTo = Date.parse(cert.validTo);
  const expired = !(Number.isFinite(validTo) && validTo > now);
  const notYetValid = !(Number.isFinite(validFrom) && validFrom <= now);
  const san = parseSan(cert);
  const configured = hostnames.map(normalizeHost).filter(Boolean);
  const names = configured.length ? configured : san.dns;
  const matched = names.length
    ? names.filter((name) => san.dns.some((candidate) => hostMatches(name, candidate)) || hostMatches(name, cert.subject?.CN || ''))
    : [];
  let keyMatches = true;
  try {
    if (key) keyMatches = cert.checkPrivateKey(key);
  } catch {
    keyMatches = false;
  }
  const daysLeft = Number.isFinite(validTo) ? Math.floor((validTo - now) / 86400e3) : null;
  return {
    subject: cert.subject,
    issuer: cert.issuer,
    valid_from: cert.validFrom,
    valid_to: cert.validTo,
    days_left: daysLeft,
    expired,
    not_yet_valid: notYetValid,
    key_matches: keyMatches,
    san,
    allowed_hostnames: names,
    hostname_matches: matched,
    fingerprint256: cert.fingerprint256,
    serial_number: cert.serialNumber
  };
}

class TlsManager {
  constructor(control) {
    this.control = control;
    this.certFile = control.tls_cert;
    this.keyFile = control.tls_key;
    this.hostnames = (control.tls_hostnames || []).map(normalizeHost).filter(Boolean);
    this.context = null;
    this.info = null;
    this.error = null;
    this.loadedAt = 0;
    this.mtimes = { cert: 0, key: 0 };
    this.reload();
    this.timer = setInterval(() => this.reloadIfChanged(), 30000);
    this.timer.unref();
  }

  reload() {
    try {
      const certPem = readPem(this.certFile);
      const keyPem = readPem(this.keyFile);
      const cert = new crypto.X509Certificate(certPem);
      const key = crypto.createPrivateKey(keyPem);
      const info = certificateInfo(cert, key, {
        hostnames: this.hostnames,
        allowExpired: this.control.tls_allow_expired === true
      });
      if (info.expired) throw new Error(`certificate expired at ${info.valid_to}`);
      if (info.not_yet_valid) throw new Error(`certificate not valid before ${info.valid_from}`);
      if (!info.key_matches) throw new Error('private key does not match certificate');
      if (!this.hostnames.length) this.hostnames = info.san.dns.slice();
      if (this.hostnames.length) {
        const matched = this.hostnames.some((name) => this.hostnameAllowed(name));
        if (!matched) throw new Error(`certificate SAN does not cover configured hostname(s): ${this.hostnames.join(', ')}`);
      }
      const context = tls.createSecureContext({
        key: keyPem,
        cert: certPem,
        minVersion: this.control.tls_min_version || 'TLSv1.2',
        maxVersion: this.control.tls_max_version || 'TLSv1.3',
        honorCipherOrder: true
      });
      this.context = context;
      this.info = info;
      this.error = null;
      this.loadedAt = Date.now();
      const cs = fs.statSync(this.certFile);
      const ks = fs.statSync(this.keyFile);
      this.mtimes = { cert: cs.mtimeMs, key: ks.mtimeMs };
      return info;
    } catch (e) {
      this.error = e.message;
      // Keep the previous valid context if a hot reload produced a bad file.
      if (!this.context) throw e;
      process.stderr.write(`tls reload rejected, keeping previous certificate: ${e.message}\n`);
      return this.info;
    }
  }

  reloadIfChanged() {
    try {
      const cs = fs.statSync(this.certFile);
      const ks = fs.statSync(this.keyFile);
      if (cs.mtimeMs !== this.mtimes.cert || ks.mtimeMs !== this.mtimes.key) {
        const info = this.reload();
        if (info && !this.error) process.stdout.write(`tls certificate reloaded (expires ${info.valid_to})\n`);
      }
    } catch (e) {
      this.error = e.message;
    }
  }

  hostnameAllowed(servername) {
    const host = normalizeHost(servername);
    if (!host) return this.control.tls_allow_no_sni === true;
    if (!this.hostnames.length) {
      return (this.info?.san?.dns || []).some((name) => hostMatches(name, host));
    }
    return this.hostnames.some((name) => hostMatches(name, host));
  }

  sniCallback(servername, cb) {
    if (!this.context) return cb(new Error('tls_not_ready'));
    if (!this.hostnameAllowed(servername)) {
      const err = new Error(`sni_not_allowed:${servername || '(none)'}`);
      err.code = 'SNI_NOT_ALLOWED';
      return cb(err);
    }
    return cb(null, this.context);
  }

  secureContextFor(servername) {
    if (!this.context) throw new Error('tls_not_ready');
    if (!this.hostnameAllowed(servername)) {
      const err = new Error(`sni_not_allowed:${servername || '(none)'}`);
      err.code = 'SNI_NOT_ALLOWED';
      throw err;
    }
    return this.context;
  }

  status() {
    const info = this.info;
    return {
      enabled: true,
      cert_file: this.certFile,
      key_file: this.keyFile,
      loaded_at: this.loadedAt ? new Date(this.loadedAt).toISOString() : null,
      error: this.error,
      hostnames: this.hostnames,
      subject: info?.subject || null,
      issuer: info?.issuer || null,
      valid_from: info?.valid_from || null,
      valid_to: info?.valid_to || null,
      days_left: info?.days_left ?? null,
      fingerprint256: info?.fingerprint256 || null,
      key_matches: info?.key_matches ?? null,
      expired: info?.expired ?? null,
      min_version: this.control.tls_min_version,
      max_version: this.control.tls_max_version,
      require_sni: this.control.tls_require_sni !== false
    };
  }

  close() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}

function loadTlsManager(control) {
  if (!control.tls_enabled) return null;
  return new TlsManager(control);
}

module.exports = { TlsManager, loadTlsManager, certificateInfo, hostMatches, normalizeHost, parseSan };
