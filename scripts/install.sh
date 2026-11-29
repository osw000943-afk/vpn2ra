#!/usr/bin/env bash
# User-only installer. Never uses sudo/root/apt/systemd.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"
cd "$ROOT"
umask 077

command -v node >/dev/null || { echo "Node.js >= 22.5 is required"; exit 1; }
node -e "const [a,b]=process.versions.node.split('.').map(Number); if(a<22||(a===22&&b<5)){console.error('Node.js >= 22.5 required');process.exit(1)}"

mkdir -p node_modules bin config database subscriptions logs backups reports tests/runtime config/tls

if [ ! -f "$ROOT/.env" ] && [ ! -f "$ROOT/config/env" ]; then
  PW="Adm!$(node -e "console.log(require('crypto').randomBytes(12).toString('base64url'))")"
  {
    echo "ADMIN_USERNAME=admin"
    echo "ADMIN_PASSWORD=$PW"
    echo "MAX_USERS=3"
  } > "$ROOT/.env"
  chmod 600 "$ROOT/.env"
  echo "Generated .env with admin password: $PW"
  echo "Store it now; it is not written to any log."
fi

if [ ! -d "$ROOT/node_modules/fastify" ]; then
  npm install --omit=dev --no-audit --no-fund
fi

if [ ! -x "$ROOT/bin/sing-box" ] || ! "$ROOT/bin/sing-box" version >/dev/null 2>&1; then
  node "$ROOT/scripts/get-singbox.js"
fi

node "$ROOT/server/render-control-config.js" >/dev/null
"$ROOT/bin/sing-box" check -c "$ROOT/config/sing-box.json" >/dev/null
chmod 600 "$ROOT"/config/sing-box.json "$ROOT"/database/*.db "$ROOT"/database/*.db-* 2>/dev/null || true
chmod 600 "$ROOT"/config/tls/* 2>/dev/null || true
chmod 750 "$ROOT"/scripts/*.sh
node -e "const d=require('$ROOT/control/db'); const r=d.checkIntegrity(); if(!r.ok){console.error(JSON.stringify(r));process.exit(1)}"
echo "install complete. TLS is $([ -f "$ROOT/config/tls/fullchain.pem" ] && echo configured || echo 'not configured (place fullchain.pem + privkey.pem in config/tls/ or set TIKTUNNEL_TLS_CERT/KEY)')"
