#!/usr/bin/env bash
# Check the configured TLS certificate without starting the listener.
set -eu
if [ -n "${BASH_VERSION:-}" ]; then set -o pipefail; fi
. "$(dirname "$0")/common.sh"
cd "$ROOT"
node - <<'NODE'
const runtime = require('./config/runtime');
const { loadTlsManager } = require('./control/tls');
if (!runtime.control.tls_enabled) {
  console.log(JSON.stringify({ enabled: false, reason: 'no certificate configured' }, null, 2));
  process.exit(0);
}
try {
  const m = loadTlsManager(runtime.control);
  console.log(JSON.stringify(m.status(), null, 2));
  m.close();
} catch (e) {
  console.error(JSON.stringify({ enabled: true, ok: false, error: e.message }, null, 2));
  process.exit(1);
}
NODE
