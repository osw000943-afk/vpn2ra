(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else {
    root.TikTunnelConfigExport = root.TikTunnelConfigExport || {};
    root.TikTunnelConfigExport.uri = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  function fail(error, reason) { return { ok: false, error, reason }; }
  function encodeName(name) { return encodeURIComponent(String(name || '')); }
  function decodeName(value) {
    try { return decodeURIComponent(String(value || '')); } catch { return String(value || ''); }
  }
  function b64(str) {
    const bytes = new TextEncoder().encode(String(str));
    if (typeof Buffer !== 'undefined') return Buffer.from(bytes).toString('base64');
    let binary = '';
    for (const b of bytes) binary += String.fromCharCode(b);
    return btoa(binary);
  }
  function b64url(str) {
    return b64(str).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
  }
  function unb64(input) {
    let s = String(input || '').replace(/-/g, '+').replace(/_/g, '/');
    while (s.length % 4) s += '=';
    if (typeof Buffer !== 'undefined') return Buffer.from(s, 'base64').toString('utf8');
    const binary = atob(s);
    const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
    return new TextDecoder().decode(bytes);
  }
  function hostSegment(host) {
    const h = String(host || '').trim();
    return h.includes(':') && !h.startsWith('[') ? `[${h}]` : h;
  }

  function getParam(params, key) {
    const k = String(key).toLowerCase();
    for (const [name, value] of params) if (String(name).toLowerCase() === k) return value;
    return '';
  }

  function parseShareUri(raw) {
    const uri = String(raw || '').trim();
    if (!uri) return fail('missing_uri', 'Không có URI cấu hình để đọc.');
    const scheme = (uri.slice(0, uri.indexOf('://')).toLowerCase());

    if (scheme === 'vmess') {
      let parsed;
      try { parsed = JSON.parse(unb64(uri.slice('vmess://'.length))); }
      catch { return fail('invalid_vmess', 'VMess không phải JSON được mã hoá base64 hợp lệ.'); }
      return {
        ok: true, kind: 'vmess-json', raw,
        config: {
          protocol: 'vmess', server: parsed.add, port: parsed.port, uuid: parsed.id,
          network: parsed.net || 'tcp', tls: parsed.tls === 'tls', sni: parsed.sni || '',
          host: parsed.host || '', path: parsed.path || '', name: parsed.ps || '',
          alter_id: parsed.aid || '0', cipher: parsed.scy || 'auto'
        },
        original: parsed
      };
    }
    if (scheme === 'ss') {
      let parsed;
      try { parsed = new URL(uri); }
      catch { return fail('invalid_uri', 'URI Shadowsocks không hợp lệ.'); }
      let creds = '';
      try { creds = unb64(parsed.username); } catch {}
      let method = '', password = '';
      const firstColon = creds.indexOf(':');
      if (firstColon > 0) {
        method = creds.slice(0, firstColon);
        password = creds.slice(firstColon + 1);
      } else {
        const plain = `${decodeName(parsed.username)}${parsed.password ? ':' + decodeName(parsed.password) : ''}`;
        const i = plain.indexOf(':');
        if (i > 0) { method = plain.slice(0, i); password = plain.slice(i + 1); }
      }
      return {
        ok: true, kind: 'url', raw,
        config: {
          protocol: 'shadowsocks', server: parsed.hostname, port: parsed.port,
          method, password, network: 'tcp', tls: false,
          name: decodeName(parsed.hash.slice(1)),
          plugin: parsed.searchParams.get('plugin') || ''
        }
      };
    }
    if (scheme !== 'vless' && scheme !== 'trojan') {
      return fail('unsupported_protocol', `Scheme "${scheme || '(không rõ)'}" không phải cấu hình server được hỗ trợ.`);
    }
    let parsed;
    try { parsed = new URL(uri); }
    catch { return fail('invalid_uri', 'URI không hợp lệ.'); }
    const q = parsed.searchParams;
    return {
      ok: true, kind: 'url', raw,
      config: {
        protocol: scheme,
        server: String(parsed.hostname || '').replace(/^\[|\]$/g, ''),
        port: parsed.port,
        uuid: scheme === 'vless' ? decodeName(parsed.username) : '',
        password: scheme === 'trojan' ? decodeName(parsed.username) : '',
        network: getParam(q, 'type') || 'tcp',
        tls: getParam(q, 'security').toLowerCase() === 'tls',
        sni: getParam(q, 'sni'),
        host: getParam(q, 'host'),
        path: getParam(q, 'path'),
        flow: getParam(q, 'flow'),
        encryption: getParam(q, 'encryption'),
        name: decodeName(parsed.hash.slice(1))
      }
    };
  }

  // Change only the human-readable name. Every credential, host, port and
  // transport parameter stays byte-for-byte identical to the source URI.
  function renameShareUri(raw, name, parsed) {
    const info = parsed || parseShareUri(raw);
    if (!info.ok) return info;
    if (info.kind === 'vmess-json') {
      const obj = { ...(info.original || {}) };
      obj.ps = String(name || obj.ps || '');
      return { ok: true, uri: `vmess://${b64(JSON.stringify(obj))}` };
    }
    const index = String(raw).indexOf('#');
    const base = index >= 0 ? String(raw).slice(0, index) : String(raw);
    return { ok: true, uri: `${base}#${encodeName(name)}` };
  }

  function fromConfig(cfg) {
    const c = cfg || {};
    const protocol = String(c.protocol || '').toLowerCase();
    const name = encodeName(c.name);
    const server = hostSegment(c.server);
    const port = Number(c.port);
    if (protocol === 'vmess') {
      return `vmess://${b64(JSON.stringify({
        v: '2', ps: c.name || '', add: c.server, port: String(port), id: c.uuid,
        aid: c.alter_id || '0', scy: c.cipher || 'auto', net: c.network || 'tcp',
        type: 'none', host: c.host || '', path: c.path || '', tls: c.tls ? 'tls' : '',
        sni: c.sni || ''
      }))}`;
    }
    if (protocol === 'shadowsocks') {
      return `ss://${b64url(`${c.method}:${c.password}`)}@${server}:${port}${name ? '#' + name : ''}`;
    }
    const q = [];
    if (protocol === 'vless') {
      q.push(`encryption=${encodeURIComponent(c.encryption || 'none')}`);
      if (c.flow) q.push(`flow=${encodeURIComponent(c.flow)}`);
    }
    q.push(`type=${encodeURIComponent(c.network || 'tcp')}`);
    if (c.network === 'ws') {
      q.push(`path=${encodeURIComponent(c.path || '/')}`);
      if (c.host) q.push(`host=${encodeURIComponent(c.host)}`);
    }
    if (c.tls) { q.push('security=tls'); if (c.sni) q.push(`sni=${encodeURIComponent(c.sni)}`); }
    else q.push('security=none');
    const auth = protocol === 'vless' ? encodeURIComponent(c.uuid || '') : encodeURIComponent(c.password || '');
    return `${protocol}://${auth}@${server}:${port}?${q.join('&')}${name ? '#' + name : ''}`;
  }

  // Rewrite only the sni parameter. All other query parameters (including
  // unknown ones) keep their original bytes; nothing is reserialised.
  function setQueryParam(uri, key, value) {
    const s = String(uri || '');
    const hashIdx = s.indexOf('#');
    const head = hashIdx >= 0 ? s.slice(0, hashIdx) : s;
    const fragment = hashIdx >= 0 ? s.slice(hashIdx) : '';
    const qIdx = head.indexOf('?');
    const base = qIdx >= 0 ? head.slice(0, qIdx) : head;
    const query = qIdx >= 0 ? head.slice(qIdx + 1) : '';
    const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const replacement = `${key}=${encodeURIComponent(value)}`;
    const pattern = new RegExp(`(^|&)${escaped}=[^&]*`, 'gi');
    let seen = false;
    const replaced = query.replace(pattern, (_m, sep) => {
      if (seen) return '';
      seen = true;
      return `${sep}${replacement}`;
    });
    const nextQuery = seen ? replaced : (query ? `${query}&${replacement}` : replacement);
    return `${base}?${nextQuery}${fragment}`;
  }

  function applySni(uri, host) {
    const info = parseShareUri(uri);
    if (!info.ok) return info;
    if (info.config.protocol === 'shadowsocks') {
      return fail('sni_unsupported', 'Shadowsocks không có SNI; không thể áp dụng tuỳ chỉnh này.');
    }
    if (info.kind === 'vmess-json') {
      const obj = { ...(info.original || {}) };
      obj.sni = String(host);
      return { ok: true, uri: `vmess://${b64(JSON.stringify(obj))}` };
    }
    return { ok: true, uri: setQueryParam(uri, 'sni', host) };
  }

  return {
    fail, encodeName, decodeName, b64, b64url, unb64, hostSegment,
    parseShareUri, renameShareUri, fromConfig, setQueryParam, applySni
  };
});
