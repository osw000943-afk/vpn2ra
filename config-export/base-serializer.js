(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./config-validator'), require('./uri-builder'));
  } else {
    root.TikTunnelConfigExport = root.TikTunnelConfigExport || {};
    root.TikTunnelConfigExport.base = factory(root.TikTunnelConfigExport.validator, root.TikTunnelConfigExport.uri);
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (validator, urib) {
  'use strict';

  // Both apps consume share links. Fields that only exist in a full Xray JSON
  // profile cannot be promised through a URI, so they are reported instead.
  const SHARE_LINK_UNSUPPORTED = [
    ['packet_encoding', 'UDP packet encoding (xudp)'],
    ['mux', 'Mux'],
    ['udp', 'UDP-only flags'],
    ['domain_resolver', 'domain_resolver'],
    ['route', 'route rules']
  ];

  function detectUnsupported(profile) {
    const found = [];
    if (!profile) return found;
    let text = '';
    try { text = JSON.stringify(profile); } catch { return found; }
    for (const [key, label] of SHARE_LINK_UNSUPPORTED) {
      if (text.includes(`"${key}"`)) found.push(label);
    }
    return found;
  }

  function prepare(input, opts = {}) {
    let raw = '';
    let profile = null;
    let meta = {};
    let explicit = null;

    if (typeof input === 'string') {
      raw = input;
    } else if (input && typeof input === 'object') {
      profile = input.profile || null;
      meta = {
        name: input.server_name || input.name || '',
        server_type: input.server_type || input.kind || '',
        id: input.id || ''
      };
      raw = input.uri || input.uri_ip || '';
      // Explicit structured input is used by tests and by future callers that
      // already hold a parsed source config.
      if (!raw && input.protocol) explicit = input;
      if (!raw && input.config && input.config.uri) raw = input.config.uri;
    }

    let parsed = null;
    if (raw) {
      parsed = urib.parseShareUri(raw);
      if (!parsed.ok) return parsed;
    }

    const candidate = { ...(parsed ? parsed.config : (explicit || {})), profile };
    if (meta.name) candidate.name = meta.name;
    const checked = validator.validate(candidate);
    if (!checked.ok) return checked;

    // Fall back to rebuilding from validated fields only when no source URI
    // existed. With a source URI we keep its raw bytes (minus the #name).
    const uri = raw ? urib.renameShareUri(raw, checked.config.name || meta.name, parsed) : { ok: true, uri: urib.fromConfig(checked.config) };
    if (!uri.ok) return uri;

    // Manual SNI is opt-in and never enables TLS by itself.
    let finalUri = uri.uri;
    let sniOverride = '';
    if (opts && opts.sni) {
      const normalized = validator.normalizeSniOverride(opts.sni);
      if (!normalized.ok) return normalized;
      const applied = urib.applySni(finalUri, normalized.host);
      if (!applied.ok) return applied;
      finalUri = applied.uri;
      sniOverride = normalized.host;
      checked.config.sni = normalized.host;
    }

    return {
      ok: true,
      config: checked.config,
      meta,
      raw,
      uri: finalUri,
      sni_override: sniOverride,
      unsupported: detectUnsupported(profile)
    };
  }

  function baseResult(app, prepared) {
    const c = prepared.config;
    const name = prepared.meta.name || c.name || c.server;
    const suffix = prepared.meta.server_type || c.protocol;
    return {
      ok: true,
      app,
      server_id: prepared.meta.id || '',
      server_type: prepared.meta.server_type || '',
      server_name: name,
      protocol: c.protocol,
      server: c.server,
      port: c.port,
      network: c.network,
      tls: c.tls,
      sni: c.sni,
      sni_override: prepared.sni_override || '',
      http_host: c.host,
      path: c.path,
      uri: prepared.uri,
      unsupported: prepared.unsupported,
      qr: { available: false, reason: 'QR chưa khả dụng: dự án không có thư viện tạo QR và không cài dependency mới.' },
      file_name: `tiktunnel-${String(suffix).replace(/[^a-z0-9_-]+/gi, '-').toLowerCase()}-${app}.txt`,
      file_content: `${prepared.uri}\n`,
      notes: []
    };
  }

  return { prepare, detectUnsupported, baseResult, SHARE_LINK_UNSUPPORTED };
});
