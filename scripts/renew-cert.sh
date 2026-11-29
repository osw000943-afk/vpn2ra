#!/usr/bin/env bash
# Optional certificate renewal. Uses certbot only if it is already installed;
# never installs system packages. The running port-mux reloads changed files
# automatically (or on SIGHUP), so no restart is required.
set -eu
if [ -n "${BASH_VERSION:-}" ]; then set -o pipefail; fi
. "$(dirname "$0")/common.sh"
if ! command -v certbot >/dev/null 2>&1; then
  echo "certbot not installed; place a valid certificate in config/tls/ or renew externally"
  exit 2
fi
: "${CERTBOT_DOMAIN:?set CERTBOT_DOMAIN}"
: "${CERTBOT_EMAIL:?set CERTBOT_EMAIL}"
: "${CERTBOT_WEBROOT:=/var/www/html}"
certbot certonly --webroot -w "$CERTBOT_WEBROOT" -d "$CERTBOT_DOMAIN" --email "$CERTBOT_EMAIL" \
  --agree-tos --non-interactive --keep-until-expiring
LE="/etc/letsencrypt/live/$CERTBOT_DOMAIN"
cp -f "$LE/fullchain.pem" "$ROOT/config/tls/fullchain.pem"
cp -f "$LE/privkey.pem" "$ROOT/config/tls/privkey.pem"
chmod 600 "$ROOT/config/tls/fullchain.pem" "$ROOT/config/tls/privkey.pem"
p="$(read_pid "$MUX_PID" || true)"
[ -n "$p" ] && kill -HUP "$p" 2>/dev/null || true
echo "certificate renewed and reload signal sent"
