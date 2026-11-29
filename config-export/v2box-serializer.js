(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./base-serializer'), require('./uri-builder'));
  } else {
    root.TikTunnelConfigExport = root.TikTunnelConfigExport || {};
    root.TikTunnelConfigExport.v2box = factory(root.TikTunnelConfigExport.base, root.TikTunnelConfigExport.uri);
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (base, urib) {
  'use strict';

  function serialize(input, opts) {
    const prepared = base.prepare(input, opts);
    if (!prepared.ok) return prepared;
    const result = base.baseResult('v2box', prepared);
    const name = result.server_name;
    // Official, documented V2Box scheme. The inner share link is
    // percent-encoded so its own ? and # do not terminate install-config.
    result.deep_link = `v2box://install-config?url=${encodeURIComponent(prepared.uri)}#${urib.encodeName(name)}`;
    result.open_supported = true;
    result.notes.push('V2Box (Xray core) nhận trực tiếp các share link vless://, vmess://, trojan:// và ss:// trên iOS.');
    result.notes.push('Không tự động bật TLS; giá trị TLS/SNI lấy nguyên từ cấu hình gốc.');
    if (prepared.unsupported.length) {
      result.notes.push('Không đảm bảo share link giữ: ' + prepared.unsupported.join(', ') + '. Cần cấu hình Xray JSON đầy đủ cho các trường này.');
    }
    return result;
  }

  function subscriptionLink(subscriptionUrl, name) {
    const url = String(subscriptionUrl || '').trim();
    if (!/^https?:\/\//i.test(url)) {
      return { ok: false, error: 'invalid_subscription', reason: 'Subscription URL phải bắt đầu bằng http:// hoặc https://.' };
    }
    return { ok: true, uri: `v2box://install-sub?url=${encodeURIComponent(url)}&name=${urib.encodeName(name || 'TikTunnl')}` };
  }

  return { serialize, subscriptionLink };
});
