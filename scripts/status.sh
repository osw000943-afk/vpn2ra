#!/usr/bin/env bash
set -u
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"

SB="$(read_pid "$SB_PID" || true)"
API="$(read_pid "$API_PID" || true)"
MUX="$(read_pid "$MUX_PID" || true)"
WD="$(read_pid "$WD_PID" || true)"
WSPORT="$(node -p "require('$ROOT/config/runtime').control.singbox_ws_port" 2>/dev/null || echo '?')"
VLESS_PORT="$(node -p "require('$ROOT/config/runtime').control.vless_tcp_port" 2>/dev/null || echo '?')"
APORT="$(node -p "require('$ROOT/config/runtime').control.app_internal_port" 2>/dev/null || echo '?')"
MPORT="$(node -p "require('$ROOT/config/runtime').control.app_port" 2>/dev/null || echo '?')"
TLSINFO="$(node -e "const r=require('$ROOT/config/runtime');const c=r.control;console.log(c.tls_enabled?('tls=on transport='+c.public_transport+' host='+(c.tls_hostname||c.tls_hostnames.join(','))):'tls=off transport='+c.public_transport)" 2>/dev/null || echo 'config-error')"
WS_STATE="closed"; port_listening "$WSPORT" && WS_STATE="listening"
VLESS_STATE="closed"; port_listening "$VLESS_PORT" && VLESS_STATE="listening"
MUX_STATE="closed"; port_listening "$MPORT" && MUX_STATE="listening"
OBSERVED="$(node -e "try{const s=require('$ROOT/logs/mux-status.json');console.log('tls='+(s.tls&&s.tls.enabled?'on':'off')+' transport='+(s.tls&&s.tls.enabled?'ws/tls':'tcp')+' updated='+s.ts)}catch(e){console.log('unknown')}" 2>/dev/null || echo unknown)"

printf 'TikTunnel status\n'
printf '  sing-box : %s\n' "${SB:-stopped}"
printf '  api      : %s\n' "${API:-stopped}"
printf '  port-mux : %s\n' "${MUX:-stopped}"
printf '  watchdog : %s\n' "${WD:-stopped}"
printf '  transport: %s\n' "$TLSINFO"
printf '  observed : %s\n' "$OBSERVED"
printf '  ws %s    : %s\n' "$WSPORT" "$WS_STATE"
printf '  vless %s : %s\n' "$VLESS_PORT" "$VLESS_STATE"
printf '  mux %s   : %s\n' "$MPORT" "$MUX_STATE"
printf '  api %s   : %s\n' "$APORT" "$(curl -fsS -m 2 "http://127.0.0.1:${APORT}/health" >/dev/null 2>&1 && echo ok || echo unreachable)"
printf '  config   : '; "$ROOT/bin/sing-box" check -c "$ROOT/config/sing-box.json" >/dev/null 2>&1 && echo valid || echo invalid
printf '  db       : '; node -e "const d=require('$ROOT/control/db');const r=d.checkIntegrity();console.log(r.ok?'ok':'FAIL '+JSON.stringify(r))" 2>/dev/null || echo unreachable
printf '  processes: sing-box=%s api=%s mux=%s (expected 1 each)\n' "$(sb_pids | wc -l)" "$(api_pids | wc -l)" "$(mux_pids | wc -l)"
