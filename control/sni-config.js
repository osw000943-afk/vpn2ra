(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else if (root) root.TikTunnelSniConfig = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const FIELDS = [
    'customSniEnabled', 'sni', 'tlsServerName', 'wsHost', 'httpHost',
    'destinationDomain', 'dnsServer', 'alpn', 'tlsVerification', 'wsPath'
  ];

  const FIELD_META = [
    { key: 'customSniEnabled', label: 'Custom SNI', group: 'SNI & TLS', type: 'boolean', dependsOn: [] },
    { key: 'sni', label: 'TLS SNI', group: 'SNI & TLS', type: 'host', dependsOn: [] },
    { key: 'tlsServerName', label: 'TLS Server Name', group: 'SNI & TLS', type: 'host', dependsOn: ['sni'] },
    { key: 'tlsVerification', label: 'TLS Verification', group: 'SNI & TLS', type: 'boolean', dependsOn: [] },
    { key: 'alpn', label: 'ALPN', group: 'SNI & TLS', type: 'alpn', dependsOn: [] },
    { key: 'wsHost', label: 'WebSocket Host', group: 'WebSocket', type: 'host', dependsOn: ['sni'] },
    { key: 'httpHost', label: 'HTTP Host Header', group: 'WebSocket', type: 'host', dependsOn: ['wsHost', 'sni'] },
    { key: 'wsPath', label: 'WebSocket Path', group: 'WebSocket', type: 'path', dependsOn: [] },
    { key: 'destinationDomain', label: 'Destination Domain', group: 'Server', type: 'host', dependsOn: [] },
    { key: 'dnsServer', label: 'DNS Server', group: 'DNS', type: 'host', dependsOn: [] }
  ];

  const SYNC_FIELDS = ['tlsServerName', 'wsHost', 'httpHost'];
  const ALLOWED_ALPN = new Set(['h2', 'http/1.1', 'h3', 'spdy/3.1']);
  const INVALID_HOST_CHARS = /[\s@?#/\\]/;

  function defaultConfig() {
    return {
      customSniEnabled: false,
      autoSync: true,
      sni: '',
      tlsServerName: '',
      wsHost: '',
      httpHost: '',
      destinationDomain: '',
      dnsServer: '',
      alpn: '',
      tlsVerification: true,
      wsPath: '',
      sources: {}
    };
  }

  function normalizeSaved(saved) {
    const out = defaultConfig();
    if (!saved || typeof saved !== 'object') return out;
    for (const key of FIELDS) if (saved[key] !== undefined && saved[key] !== null) out[key] = saved[key];
    if (saved.autoSync !== undefined) out.autoSync = saved.autoSync !== false;
    out.tlsVerification = saved.tlsVerification !== false;
    const sources = {};
    if (saved.sources && typeof saved.sources === 'object') {
      for (const [k, v] of Object.entries(saved.sources)) {
        if (FIELDS.includes(k) && ['default', 'user', 'synced'].includes(v)) sources[k] = v;
      }
    }
    out.sources = sources;
    return out;
  }

  function isIpLiteral(host) {
    if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) return true;
    return host.includes(':');
  }

  function normalizeHost(value, opts = {}) {
    const raw = String(value ?? '').trim();
    if (!raw) return { ok: false, code: 'empty_host', host: '' };
    let host = raw;
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) {
      let parsed;
      try { parsed = new URL(raw); } catch { return { ok: false, code: 'invalid_host_url', host: '' }; }
      if (parsed.username || parsed.password) return { ok: false, code: 'credentials_in_host_url', host: '' };
      host = parsed.hostname;
    }
    host = host.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
    if (!host || host.length > 253) return { ok: false, code: 'invalid_host', host: '' };
    if (INVALID_HOST_CHARS.test(host) || host.includes('..')) return { ok: false, code: 'invalid_host', host: '' };
    const ip = isIpLiteral(host);
    if (opts.hostnameOnly && ip) return { ok: false, code: 'sni_must_be_hostname', host: '' };
    if (!ip && !/^[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])$/.test(host)) {
      return { ok: false, code: 'invalid_host', host: '' };
    }
    return { ok: true, host, ip };
  }

  function validateField(key, value, ctx) {
    const out = { ok: true, errors: [], warnings: [] };
    const fail = (code, description) => { out.ok = false; out.errors.push({ code, field: key, description }); return out; };
    if (key === 'customSniEnabled' || key === 'tlsVerification') {
      if (typeof value !== 'boolean') return fail('invalid_boolean', `${key} phải là true hoặc false.`);
      return out;
    }
    if (key === 'alpn') {
      const text = String(value || '').trim();
      if (!text) return out;
      const parts = text.split(',').map((x) => x.trim()).filter(Boolean);
      if (!parts.length || parts.some((p) => !ALLOWED_ALPN.has(p))) {
        return fail('invalid_alpn', 'ALPN chỉ nhận h2, http/1.1, h3 hoặc spdy/3.1, phân cách bằng dấu phẩy.');
      }
      return out;
    }
    if (key === 'wsPath') {
      const text = String(value || '').trim();
      if (!text) return out;
      if (!text.startsWith('/') || /\s/.test(text) || text.length > 512) {
        return fail('invalid_ws_path', 'WebSocket path phải bắt đầu bằng "/" và không chứa khoảng trắng.');
      }
      return out;
    }
    if (['sni', 'tlsServerName', 'wsHost', 'httpHost', 'destinationDomain', 'dnsServer'].includes(key)) {
      const text = String(value || '').trim();
      if (!text) return out;
      const hostnameOnly = ['sni', 'tlsServerName'].includes(key);
      const r = normalizeHost(text, { hostnameOnly });
      if (!r.ok) return fail(r.code, r.code === 'credentials_in_host_url'
        ? `${key} không được chứa thông tin xác thực trong URL.`
        : `${key} không phải hostname hợp lệ.`);
      return out;
    }
    return out;
  }

  function validate(config, ctx = {}) {
    const cfg = normalizeSaved(config);
    const errors = [];
    const warnings = [];
    const tls = ctx.tls === true;
    const network = String(ctx.network || 'tcp').toLowerCase();
    const protocol = String(ctx.protocol || 'vmess').toLowerCase();
    for (const key of FIELDS) {
      const r = validateField(key, cfg[key], ctx);
      errors.push(...r.errors);
      warnings.push(...r.warnings);
    }
    if (cfg.customSniEnabled && protocol === 'shadowsocks') {
      errors.push({ code: 'sni_unsupported_protocol', field: 'sni', description: 'Shadowsocks không có khái niệm SNI.' });
    }
    if (cfg.customSniEnabled && tls === false) {
      warnings.push({ code: 'sni_ignored_without_tls', field: 'sni', description: 'TLS đang tắt: SNI sẽ bị client bỏ qua. Không tự bật TLS.' });
    }
    if ((cfg.wantHost || cfg.wsHost || cfg.httpHost || cfg.wsPath) && network !== 'ws') {
      warnings.push({ code: 'ws_fields_ignored_on_tcp', field: 'wsHost', description: 'Transport TCP: WebSocket Host/HTTP Host/path không được dùng.' });
    }
    if (cfg.tlsVerification === false) {
      errors.push({ code: 'tls_verification_required', field: 'tlsVerification', description: 'Không cho phép tắt xác thực chứng chỉ: kết nối sẽ bị từ chối.' });
    }
    if (cfg.customSniEnabled && !String(cfg.sni || '').trim()) {
      errors.push({ code: 'custom_sni_empty', field: 'sni', description: 'Custom SNI đang bật nhưng chưa nhập SNI.' });
    }
    const sniHost = String(cfg.sni || '').trim();
    if (sniHost && cfg.destinationDomain && String(cfg.destinationDomain).trim().toLowerCase() === sniHost.toLowerCase()) {
      warnings.push({ code: 'sni_equals_destination', field: 'destinationDomain', description: 'SNI trùng Destination Domain: hợp lệ nhưng hai trường này độc lập.' });
    }
    return { ok: errors.length === 0, errors, warnings };
  }

  function resolve(defaults = {}, saved = {}) {
    const cfg = normalizeSaved(saved);
    const src = cfg.sources || {};
    const d = {
      sni: defaults.sni || '',
      tlsServerName: defaults.tlsServerName || defaults.sni || '',
      wsHost: defaults.wsHost || defaults.host || '',
      httpHost: defaults.httpHost || defaults.wsHost || defaults.host || '',
      destinationDomain: defaults.destinationDomain || defaults.host || '',
      dnsServer: defaults.dnsServer || '',
      alpn: defaults.alpn || '',
      wsPath: defaults.wsPath || '',
      tlsVerification: defaults.tlsVerification !== false
    };
    const custom = cfg.customSniEnabled === true && !!String(cfg.sni || '').trim();
    const sniValue = custom ? String(cfg.sni).trim().toLowerCase() : d.sni;
    const out = {
      customSniEnabled: custom,
      autoSync: cfg.autoSync !== false,
      sni: sniValue,
      tlsServerName: d.tlsServerName,
      wsHost: d.wsHost,
      httpHost: d.httpHost,
      destinationDomain: d.destinationDomain,
      dnsServer: d.dnsServer,
      alpn: d.alpn,
      tlsVerification: d.tlsVerification,
      wsPath: d.wsPath,
      sources: { ...src }
    };
    for (const key of ['destinationDomain', 'dnsServer', 'alpn', 'tlsVerification', 'wsPath']) {
      if (cfg[key] !== undefined && cfg[key] !== '' && cfg[key] !== null) {
        out[key] = cfg[key];
        out.sources[key] = src[key] || 'user';
      }
    }
    for (const key of SYNC_FIELDS) {
      const explicit = src[key] === 'user' && cfg[key];
      if (explicit) {
        out[key] = cfg[key];
      } else if (out.autoSync && (custom || src[key] === 'synced')) {
        out[key] = sniValue;
        out.sources[key] = 'synced';
      } else if (cfg[key]) {
        out[key] = cfg[key];
      }
    }
    if (src.sni === 'user' && cfg.sni && custom) out.sources.sni = 'user';
    if (custom && !out.sources.sni) out.sources.sni = 'user';
    return out;
  }

  function applySync(config = {}, options = {}) {
    const cfg = normalizeSaved(config);
    if (options.autoSync === false || cfg.autoSync === false) return cfg;
    const source = String(cfg.sni || '').trim().toLowerCase();
    if (!source) return cfg;
    for (const key of SYNC_FIELDS) {
      if (cfg.sources[key] === 'user') continue;
      cfg[key] = source;
      cfg.sources[key] = 'synced';
    }
    cfg.customSniEnabled = true;
    cfg.sources.sni = cfg.sources.sni || 'user';
    return cfg;
  }

  function describe(config = {}, defaults = {}) {
    const raw = normalizeSaved(config);
    const resolved = resolve(defaults, config);
    return FIELD_META.map((meta) => {
      const value = resolved[meta.key];
      const explicit = raw[meta.key] !== undefined && raw[meta.key] !== '' && raw[meta.key] !== null;
      const source = resolved.sources[meta.key] || (explicit ? 'user' : 'default');
      return {
        key: meta.key,
        label: meta.label,
        group: meta.group,
        dependsOn: meta.dependsOn,
        value: value === undefined || value === null ? '' : value,
        source,
        status: meta.dependsOn.length && source === 'synced' ? 'synchronized'
          : source === 'user' ? 'independent' : 'default'
      };
    });
  }

  return {
    FIELDS, FIELD_META, SYNC_FIELDS, ALLOWED_ALPN: [...ALLOWED_ALPN],
    defaultConfig, normalizeSaved, normalizeHost, isIpLiteral, validateField,
    validate, resolve, applySync, describe
  };
});
