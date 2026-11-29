#!/usr/bin/env bash
# Lightweight health check. Auto-restart is opt-in via AUTO_RESTART=1.
set -u
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"

fail=0
check() {
  local label="$1"; shift
  if "$@" >/dev/null 2>&1; then
    printf 'PASS %s\n' "$label"
  else
    printf 'FAIL %s\n' "$label"
    fail=$((fail + 1))
  fi
}

check 'sing-box process' bash -c 'test -n "$(pgrep -f "'"$ROOT"'/bin/sing-box run" 2>/dev/null)"'
check 'sing-box config' "$ROOT/bin/sing-box" check -c "$ROOT/config/sing-box.json"
PORT="$(node -p "require('$ROOT/config/runtime').control.singbox_ws_port")"
APORT="$(node -p "require('$ROOT/config/runtime').control.app_internal_port")"
MPORT="$(node -p "require('$ROOT/config/runtime').control.app_port")"
VPORT="$(node -p "require('$ROOT/config/runtime').control.vless_tcp_port")"
check "port $PORT listening" bash -c "python3 -c 'import socket; s=socket.create_connection((\"127.0.0.1\",$PORT),1); s.close()'"
check "vless tcp port listening" bash -c "python3 -c 'import socket; s=socket.create_connection((\"127.0.0.1\",$VPORT),1); s.close()'"
check "port-mux $MPORT" bash -c "python3 -c 'import socket; s=socket.create_connection((\"127.0.0.1\",$MPORT),1); s.close()'"
check "api $APORT health" curl -fsS -m 3 "http://127.0.0.1:${APORT}/health"
check 'sqlite integrity' node -e "const d=require('$ROOT/control/db'); const r=d.checkIntegrity(); if(!r.ok){console.error(JSON.stringify(r));process.exit(1)}"
check 'tls certificate' node -e "const r=require('$ROOT/config/runtime'); if(!r.control.tls_enabled) process.exit(0); const {loadTlsManager}=require('$ROOT/control/tls'); const m=loadTlsManager(r.control); const s=m.status(); m.close(); if(!s.days_left || s.days_left < 0) process.exit(1)"
check 'public transport discovery' node -e "fetch('http://127.0.0.1:${APORT}/api/transport').then(r=>r.json()).then(j=>{if(!j.ok)process.exit(1)}).catch(()=>process.exit(1))"

printf '[%s] health-check failures=%s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$fail" >> "$ROOT/logs/health-check.log"
rotate_logs

if [ "$fail" -gt 0 ] && [ "${AUTO_RESTART:-0}" = "1" ]; then
  log_line "health-check failed ($fail); restarting"
  "$ROOT/scripts/restart.sh" >/dev/null 2>&1 || true
fi

exit "$fail"
