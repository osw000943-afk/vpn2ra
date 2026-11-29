#!/usr/bin/env bash
# Real measurements only. Requires the service to be running.
set -eu
if [ -n "${BASH_VERSION:-}" ]; then set -o pipefail; fi
. "$(dirname "$0")/common.sh"
cd "$ROOT"
node tests/network-benchmark.js
if [ -f tests/tls-ws-benchmark.js ]; then
  if node -e "const c=require('./config/runtime').control;process.exit(c.public_transport==='ws'&&c.tls_enabled?0:1)"; then
    node tests/tls-ws-benchmark.js
  else
    echo "TLS/WSS benchmark skipped: TLS test stack is not active"
  fi
fi
