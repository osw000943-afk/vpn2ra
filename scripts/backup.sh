#!/usr/bin/env bash
# Consistent backup of code, configuration, TLS material and SQLite data.
set -eu
if [ -n "${BASH_VERSION:-}" ]; then set -o pipefail; fi
. "$(dirname "$0")/common.sh"

TS="$(date -u +%Y%m%dT%H%M%SZ)"
OUT="$ROOT/backups/tiktunnel-$TS.tar.gz"
STAGE="$ROOT/backups/.stage-$TS"
TMPDB="$ROOT/backups/.backup-$TS.db"
umask 077

# Verify the live database before archiving it.
node -e "const d=require('$ROOT/control/db'); const r=d.checkIntegrity(); if(!r.ok){console.error(JSON.stringify(r));process.exit(1)}" >/dev/null

# SQLite online backup is safer than copying a live WAL database.
DB="$(node -p "require('$ROOT/config/runtime').control.db_path")"
node -e "const {DatabaseSync}=require('node:sqlite'); const src=new DatabaseSync(process.argv[1]); src.exec(\"VACUUM INTO '\"+process.argv[2].replace(/'/g,\"''\")+\"'\"); src.close();" "$DB" "$TMPDB"

rm -rf "$STAGE"; mkdir -p "$STAGE"
while IFS= read -r f; do
  [ -z "$f" ] && continue
  [ -e "$ROOT/$f" ] || continue
  mkdir -p "$STAGE/$(dirname "$f")"
  cp -a "$ROOT/$f" "$STAGE/$f"
done <<'INCLUDE_EOF'
config/settings.json
config/env
config/runtime.js
config/control.json
config/secrets.env
config/sing-box.json
config/tls
control
web
server
api
scripts
subscriptions
package.json
package-lock.json
README.md
ARCHITECTURE.md
API.md
APP_API.md
INCLUDE_EOF
mkdir -p "$STAGE/database"
cp "$TMPDB" "$STAGE/database/control.db"
tar -czf "$OUT" -C "$STAGE" . >/dev/null
rm -rf "$STAGE" "$TMPDB"
chmod 600 "$OUT"
sha256sum "$OUT" > "$OUT.sha256"
chmod 600 "$OUT.sha256"
echo "backup created: $OUT"
echo "checksum: $(cat "$OUT.sha256")"
log_line "backup created"
