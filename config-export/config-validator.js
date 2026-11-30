(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else {
    root.TikTunnelConfigExport = root.TikTunnelConfigExport || {};
    root.TikTunnelConfigExport.validator = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  // Real compatibility scope. Anything outside this set must be rejected,
  // not silently converted into a config the target app cannot import.
  const SUPPORTED_PROTOCOLS = new Set(['vless', 'vmess', 'trojan', 'shadowsocks']);
  const SUPPORTED_NETWORKS = new Set(['tcp', 'ws']);
  const RESEARCH_ONLY_HOSTS = new Set(['api24-normal-alisg.tiktokv.com']);
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

  function fail(error, reason) {
    return { ok: false, error, reason };
  }

  // Client-facing configs must never point at loopback or a LAN address: an
  // iOS device outside the server cannot route to them.
  function isPrivateHost(host) {
    const h = String(host || '').toLowerCase().replace(/^\[|\]$/g, '');
    if (h === 'localhost' || h.endsWith('.local') || h === '::1') return true;
    if (/^127\./.test(h) || /^10\./.test(h) || /^192\.168\./.test(h)) return true;
    const m = h.match(/^172\.(\d+)\./);
    if (m && Number(m[1]) >= 16 && Number(m[1]) <= 31) return true;
    return /^(0\.|169\.254\.|100\.64\.)/.test(h);
  }

  function validate(input) {
    if (!input || typeof input !== 'object') return fail('invalid_input', 'Thiếu dữ liệu cấu hình server.');
    const protocol = String(input.protocol || '').trim().toLowerCase();
    if (!SUPPORTED_PROTOCOLS.has(protocol)) {
      return fail('unsupported_protocol', `Giao thức "${protocol || '(trống)'}" không nằm trong danh sách hỗ trợ (VLESS, VMess, Trojan, Shadowsocks).`);
    }
    const server = String(input.server || '').trim();
    if (!server) return fail('invalid_server', 'Thiếu địa chỉ server.');
    if (/[\s/@?#]/.test(server)) return fail('invalid_server', 'Địa chỉ server chứa ký tự không hợp lệ.');
    if (RESEARCH_ONLY_HOSTS.has(server.toLowerCase())) {
      return fail('research_only_host', 'Host này chỉ dùng cho nghiên cứu API24, không phải server VPN và không được xuất cấu hình.');
    }
    if (isPrivateHost(server)) {
      return fail('private_endpoint', 'Endpoint là localhost/private IP; client iOS bên ngoài không kết nối được. Hãy dùng hostname public của VPS.');
    }
    const port = Number(input.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      return fail('invalid_port', `Port "${String(input.port)}" không hợp lệ (phải là số nguyên 1–65535).`);
    }

    let uuid = '';
    let password = '';
    let method = '';
    if (protocol === 'vless' || protocol === 'vmess') {
      uuid = String(input.uuid || '').trim();
      // An absent UUID must never become an empty credential in the output.
      if (!uuid) return fail('missing_uuid', 'Thiếu UUID của người dùng; không tạo cấu hình giả.');
      if (!UUID_RE.test(uuid)) return fail('invalid_uuid', 'UUID không đúng định dạng.');
    }
    if (protocol === 'trojan') {
      password = String(input.password || '');
      if (!password) return fail('missing_password', 'Thiếu mật khẩu Trojan; không tạo cấu hình giả.');
    }
    if (protocol === 'shadowsocks') {
      password = String(input.password || '');
      method = String(input.method || '').trim();
      if (!password) return fail('missing_password', 'Thiếu mật khẩu Shadowsocks; không tạo cấu hình giả.');
      if (!method) return fail('missing_method', 'Thiếu phương thức mã hoá Shadowsocks; không tạo cấu hình giả.');
    }

    const network = String(input.network || 'tcp').trim().toLowerCase();
    if (!SUPPORTED_NETWORKS.has(network)) {
      return fail('unsupported_network', `Transport "${network}" không được xuất (chỉ hỗ trợ TCP và WebSocket).`);
    }

    // TLS is taken verbatim from the source. Port 443 never enables TLS here.
    const tls = input.tls === true || input.tls === 'tls';
    const sni = tls && input.sni ? String(input.sni).trim() : '';
    if (tls && sni && /[\s]/.test(sni)) return fail('invalid_sni', 'SNI chứa ký tự không hợp lệ.');

    let host = '';
    let path = '';
    if (network === 'ws') {
      host = input.host ? String(input.host).trim() : '';
      path = String(input.path || '').trim();
      if (!path) path = '/';
      if (!path.startsWith('/')) return fail('invalid_path', 'WebSocket path phải bắt đầu bằng "/".');
      if (/\s/.test(path)) return fail('invalid_path', 'WebSocket path chứa ký tự không hợp lệ.');
    }

    return {
      ok: true,
      config: {
        protocol, server, port, uuid, password, method, network, tls,
        sni, host, path,
        flow: input.flow ? String(input.flow) : '',
        encryption: input.encryption ? String(input.encryption) : '',
        name: String(input.name || '')
      }
    };
  }

  // Accept either a bare hostname or a pasted URL, but keep ONLY the hostname.
  // Scheme, path, query, fragment and credentials are discarded, never emitted.
  function normalizeSniOverride(value) {
    const raw = String(value == null ? '' : value).trim();
    if (!raw) return fail('empty_sni', 'Chưa nhập SNI.');
    if (raw.length > 253) return fail('invalid_sni', 'SNI quá dài (tối đa 253 ký tự).');
    let host = raw;
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) {
      let parsed;
      try { parsed = new URL(raw); }
      catch { return fail('invalid_sni_url', 'URL không hợp lệ.'); }
      if (parsed.username || parsed.password) {
        return fail('credentials_in_sni_url', 'URL chứa username/password; chỉ được dán hostname hoặc URL thường.');
      }
      host = parsed.hostname;
    }
    host = String(host || '').toLowerCase().replace(/^\[|\]$/g, '');
    if (!host || host.includes('..') || !/^[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])$/.test(host)) {
      return fail('invalid_sni', 'SNI phải là hostname hợp lệ (không có port, path, @, ? hoặc #).');
    }
    // SNI is just a name sent inside TLS. It is not a connection endpoint and
    // does not grant access to anything, so any well-formed hostname is
    // allowed here (including localhost/IP). Only format and injection are
    // validated; the connection address itself is still checked separately.
    return { ok: true, host };
  }

  return { validate, fail, isPrivateHost, normalizeSniOverride,
    SUPPORTED_PROTOCOLS, SUPPORTED_NETWORKS, RESEARCH_ONLY_HOSTS, UUID_RE };
});
