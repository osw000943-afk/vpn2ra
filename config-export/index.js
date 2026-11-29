(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(
      require('./config-validator'),
      require('./uri-builder'),
      require('./base-serializer'),
      require('./shadowrocket-serializer'),
      require('./v2box-serializer')
    );
  } else {
    root.TikTunnelConfigExport = root.TikTunnelConfigExport || {};
    Object.assign(root.TikTunnelConfigExport, factory(
      root.TikTunnelConfigExport.validator,
      root.TikTunnelConfigExport.uri,
      root.TikTunnelConfigExport.base,
      root.TikTunnelConfigExport.shadowrocket,
      root.TikTunnelConfigExport.v2box
    ));
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (validator, urib, base, shadowrocket, v2box) {
  'use strict';

  const APPS = {
    shadowrocket: { label: 'Shadowrocket', scheme: 'shadowrocket://add/', serialize: shadowrocket.serialize },
    v2box: { label: 'V2BOX', scheme: 'v2box://install-config?url=', serialize: v2box.serialize }
  };

  function serialize(input, app, opts) {
    const key = String(app || '').toLowerCase();
    const target = APPS[key];
    if (!target) return { ok: false, error: 'unsupported_app', reason: `Ứng dụng "${app}" không được hỗ trợ.` };
    return target.serialize(input, opts);
  }

  return {
    APPS,
    serialize,
    validator,
    uri: urib,
    base,
    shadowrocket,
    v2box,
    SUPPORTED_PROTOCOLS: [...validator.SUPPORTED_PROTOCOLS],
    SUPPORTED_NETWORKS: [...validator.SUPPORTED_NETWORKS],
    QR_AVAILABLE: false
  };
});
