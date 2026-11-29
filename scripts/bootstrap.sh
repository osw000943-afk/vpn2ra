#!/usr/bin/env bash
# One-time bootstrap. Never overwrites existing secrets or user data.
set -eu
if [ -n "${BASH_VERSION:-}" ]; then set -o pipefail; fi
. "$(dirname "$0")/common.sh"

cd "$ROOT"
mkdir -p node_modules bin config database subscriptions logs backups reports scripts server api tests

if [ ! -f "$ROOT/config/secrets.env" ]; then
  TOKEN="$(python3 -c 'import secrets; print(secrets.token_urlsafe(32))')"
  umask 077
  printf 'TIKTUNNEL_ADMIN_TOKEN=%s\n' "$TOKEN" > "$ROOT/config/secrets.env"
  chmod 600 "$ROOT/config/secrets.env"
  log_line "generated admin secret (not logged)"
else
  chmod 600 "$ROOT/config/secrets.env"
  log_line "existing admin secret preserved"
fi

sh "$ROOT/scripts/npm-install.sh"

chmod 600 "$ROOT"/database/*.db "$ROOT"/database/*.db-* 2>/dev/null || true
chmod 600 "$ROOT"/subscriptions/*.txt 2>/dev/null || true
chmod 750 "$ROOT"/scripts/*.sh

if [ ! -x "$ROOT/bin/sing-box" ] || ! "$ROOT/bin/sing-box" version >/dev/null 2>&1; then
  echo "sing-box binary missing; downloading prebuilt release..."
  node "$ROOT/scripts/get-singbox.js"
fi

node "$ROOT/server/render-control-config.js"
"$ROOT/bin/sing-box" check -c "$ROOT/config/sing-box.json"
echo "bootstrap OK (admin token stored in config/secrets.env, chmod 600)"
log_line "bootstrap OK"
