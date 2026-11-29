#!/usr/bin/env bash
# TEST ONLY: generate a local CA and localhost certificate for automated tests.
# Never use this certificate for a public production endpoint.
set -eu
if [ -n "${BASH_VERSION:-}" ]; then set -o pipefail; fi
. "$(dirname "$0")/common.sh"
DIR="${1:-$ROOT/tests/runtime/tls}"
mkdir -p "$DIR"
umask 077
if [ ! -f "$DIR/ca.pem" ]; then
  openssl req -x509 -newkey rsa:2048 -nodes -keyout "$DIR/ca-key.pem" -out "$DIR/ca.pem" \
    -days 30 -subj "/CN=TikTunnel Test CA" >/dev/null 2>&1
fi
cat > "$DIR/server.ext" <<'EXT'
basicConstraints=CA:FALSE
keyUsage=digitalSignature,keyEncipherment
extendedKeyUsage=serverAuth
subjectAltName=DNS:localhost,IP:127.0.0.1,IP:::1
EXT
openssl req -newkey rsa:2048 -nodes -keyout "$DIR/privkey.pem" -out "$DIR/server.csr" \
  -subj "/CN=localhost" >/dev/null 2>&1
openssl x509 -req -in "$DIR/server.csr" -CA "$DIR/ca.pem" -CAkey "$DIR/ca-key.pem" \
  -CAcreateserial -out "$DIR/fullchain.pem" -days 30 -sha256 -extfile "$DIR/server.ext" >/dev/null 2>&1
chmod 600 "$DIR"/*.pem "$DIR"/*.csr "$DIR"/*.ext 2>/dev/null || true
echo "test certificate written to $DIR (TEST ONLY)"
