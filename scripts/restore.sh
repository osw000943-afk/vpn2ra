#!/usr/bin/env bash
# Restore from a backup archive. Requires explicit --confirm to overwrite.
set -eu
if [ -n "${BASH_VERSION:-}" ]; then set -o pipefail; fi
. "$(dirname "$0")/common.sh"

ARCHIVE="${1:-}"
[ "${2:-}" = "--confirm" ] || { echo "usage: restore.sh <archive.tar.gz> --confirm"; exit 2; }
[ -f "$ARCHIVE" ] || { echo "archive not found"; exit 2; }

if [ -f "$ARCHIVE.sha256" ]; then
  (cd "$(dirname "$ARCHIVE")" && sha256sum -c "$(basename "$ARCHIVE.sha256")") || { echo "checksum verification failed"; exit 2; }
fi

"$ROOT/scripts/stop.sh" >/dev/null || true
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
mkdir -p "$ROOT/backups/pre-restore-$STAMP"
cp -a "$ROOT/config" "$ROOT/database" "$ROOT/subscriptions" "$ROOT/backups/pre-restore-$STAMP/" 2>/dev/null || true
tar -xzf "$ARCHIVE" -C "$ROOT"
chmod 600 "$ROOT/config/secrets.env" 2>/dev/null || true
chmod 600 "$ROOT"/database/*.db "$ROOT"/database/*.db-* 2>/dev/null || true
chmod 700 "$ROOT/config/tls" 2>/dev/null || true
chmod 600 "$ROOT"/config/tls/* 2>/dev/null || true
node -e "const d=require('$ROOT/control/db'); const r=d.checkIntegrity(); if(!r.ok){console.error(JSON.stringify(r));process.exit(1)}"
"$ROOT/scripts/start.sh"
echo "restore complete; pre-restore snapshot: backups/pre-restore-$STAMP"
log_line "restore complete"
