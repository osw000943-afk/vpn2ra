(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./base-serializer'), require('./uri-builder'));
  } else {
    root.TikTunnelConfigExport = root.TikTunnelConfigExport || {};
    root.TikTunnelConfigExport.shadowrocket = factory(root.TikTunnelConfigExport.base, root.TikTunnelConfigExport.uri);
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (base, urib) {
  'use strict';

  function serialize(input, opts) {
    const prepared = base.prepare(input, opts);
    if (!prepared.ok) return prepared;
    const result = base.baseResult('shadowrocket', prepared);
    // Verified scheme already used by the existing TikTunnl import flow.
    result.deep_link = `shadowrocket://add/${prepared.uri}`;
    result.open_supported = true;
    result.notes.push('URI gốc được giữ nguyên; chỉ đổi tên hiển thị thành tên server (metadata).');
    result.notes.push('iOS: nếu không mở được app, dùng Copy link hoặc tải file rồi dán vào Shadowrocket.');
    if (prepared.unsupported.length) {
      result.notes.push('Các trường sau không nằm trong share link: ' + prepared.unsupported.join(', ') + '. Dùng profile JSON đầy đủ nếu cần.');
    }
    return result;
  }

  function subscriptionLink(subscriptionUrl, name) {
    const url = String(subscriptionUrl || '').trim();
    if (!/^https?:\/\//i.test(url)) {
      return { ok: false, error: 'invalid_subscription', reason: 'Subscription URL phải bắt đầu bằng http:// hoặc https://.' };
    }
    return { ok: true, uri: `shadowrocket://add/sub/${urib.b64(url)}?remark=${urib.encodeName(name || 'TikTunnl')}` };
  }

  return { serialize, subscriptionLink };
});
