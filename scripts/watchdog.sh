#!/usr/bin/env bash
# Background watchdog: checks every 20s. Requires 2 consecutive failures before
# acting, never acts during an expected config change (apply lock), and applies
# a restart budget with exponential backoff to avoid restart loops.
set -u
. "$(dirname "$0")/common.sh"

PORT="$(node -p "require('$ROOT/config/runtime').control.singbox_ws_port")"
APORT="$(node -p "require('$ROOT/config/runtime').control.app_internal_port")"
MPORT="$(node -p "require('$ROOT/config/runtime').control.app_port")"
MAX_RESTARTS="${TIKTUNNEL_MAX_RESTARTS_PER_HOUR:-6}"
RESTART_WINDOW=3600
MAX_RSS_KB="${TIKTUNNEL_MAX_RSS_KB:-524288}"
SB_FAIL=0
API_FAIL=0
MUX_FAIL=0
TICK=0

recent_restarts() {
  local f="$ROOT/logs/watchdog-$1.restarts"
  [ -f "$f" ] || { echo 0; return; }
  local now; now="$(date +%s)"
  awk -v now="$now" -v win="$RESTART_WINDOW" '$1 > now-win {n++} END {print n+0}' "$f"
}
record_restart() {
  local f="$ROOT/logs/watchdog-$1.restarts"
  local now; now="$(date +%s)"
  echo "$now" >> "$f"
  tail -n 50 "$f" > "$f.tmp" && mv "$f.tmp" "$f"
  # Cooldown is recorded, not slept through: API and mux checks keep running.
  local n secs; n="$(recent_restarts "$1")"
  secs=$((20 * (1 << (n < 5 ? n : 4))))
  [ "$secs" -gt 300 ] && secs=300
  echo "$((now + secs))" > "$ROOT/logs/watchdog-$1.cooldown"
}
can_restart() {
  local n until; n="$(recent_restarts "$1")"
  [ "$n" -lt "$MAX_RESTARTS" ] || return 1
  until="$(cat "$ROOT/logs/watchdog-$1.cooldown" 2>/dev/null || echo 0)"
  [ "$(date +%s)" -ge "$until" ]
}
log_restart() {
  local pid rss
  pid="$(read_pid "$API_PID" || true)"
  rss="$([ -n "$pid" ] && awk '/VmRSS/{print $2}' "/proc/$pid/status" 2>/dev/null || echo 0)"
  printf '[%s] watchdog: restart component=%s cause=%s api_rss_kb=%s conntrack=%s\n' \
    "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$1" "$2" "$rss" \
    "$(cat /proc/sys/net/nf_conntrack_count 2>/dev/null || echo unknown)" >> "$ROOT/logs/watchdog.log"
}

restart_singbox_only() {
  local p
  # Render and validate BEFORE killing the running core: a broken config must
  # not leave the host without any VPN process.
  node "$ROOT/server/render-control-config.js" >/dev/null 2>&1 || return 1
  "$ROOT/bin/sing-box" check -c "$ROOT/config/sing-box.json" >/dev/null 2>&1 || return 1
  p="$(read_pid "$SB_PID" || true)"
  if [ -n "$p" ]; then
    kill "$p" 2>/dev/null || true
    for _ in $(seq 1 20); do alive "$p" || break; sleep 0.1; done
    alive "$p" && kill -9 "$p" 2>/dev/null || true
  fi
  rm -f "$SB_PID"
  for x in $(sb_pids); do kill "$x" 2>/dev/null || true; done
  setsid nohup "$ROOT/bin/sing-box" run -c "$ROOT/config/sing-box.json" \
    >> "$ROOT/logs/sing-box-stdout.log" 2>&1 < /dev/null &
  echo $! > "$SB_PID"
  wait_port "$PORT" 40
}

check_cert() {
  node -e "const r=require('$ROOT/config/runtime'); if(!r.control.tls_enabled) process.exit(0); const {loadTlsManager}=require('$ROOT/control/tls'); const m=loadTlsManager(r.control); const s=m.status(); m.close(); if(s.days_left!==null && s.days_left<7){console.error('CERT_EXPIRES_SOON '+s.days_left);process.exit(2)}" 2>>"$ROOT/logs/watchdog.log"
}

check_memory() {
  local pid rss
  pid="$(read_pid "$API_PID" || true)"
  [ -n "$pid" ] || return 0
  rss="$(awk '/VmRSS/{print $2}' "/proc/$pid/status" 2>/dev/null || echo 0)"
  [ -n "$rss" ] || rss=0
  if [ "$rss" -gt "$MAX_RSS_KB" ]; then
    printf '[%s] watchdog: api RSS %s kB exceeds %s kB\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$rss" "$MAX_RSS_KB" >> "$ROOT/logs/watchdog.log"
    if [ "${TIKTUNNEL_RESTART_ON_MEMORY:-0}" = "1" ] && can_restart memory; then
      record_restart memory
      kill "$pid" 2>/dev/null || true
    fi
  fi
}

while true; do
  sleep 20
  TICK=$((TICK + 1))
  rotate_logs
  [ -f "$APPLY_LOCK" ] && { SB_FAIL=0; API_FAIL=0; MUX_FAIL=0; continue; }
  [ $((TICK % 15)) -eq 0 ] && check_cert
  [ $((TICK % 3)) -eq 0 ] && check_memory

  if [ -z "$(sb_pids)" ] || ! port_listening "$PORT"; then
    SB_FAIL=$((SB_FAIL + 1))
  else
    SB_FAIL=0
  fi

  if ! curl -fsS -m 2 "http://127.0.0.1:${APORT}/health" >/dev/null 2>&1; then
    API_FAIL=$((API_FAIL + 1))
  else
    API_FAIL=0
  fi

  if [ -z "$(mux_pids)" ] || ! port_listening "$MPORT"; then
    MUX_FAIL=$((MUX_FAIL + 1))
  else
    MUX_FAIL=0
  fi

  if [ "$SB_FAIL" -ge 2 ]; then
    printf '[%s] watchdog: sing-box down (%s checks)\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$SB_FAIL" >> "$ROOT/logs/watchdog.log"
    if can_restart singbox; then
      record_restart singbox
      log_restart singbox "process_or_port_down"
      if restart_singbox_only; then
        printf '[%s] watchdog: sing-box recovered\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" >> "$ROOT/logs/watchdog.log"
      fi
    else
      printf '[%s] watchdog: restart budget exhausted for sing-box; manual action required\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" >> "$ROOT/logs/watchdog.log"
    fi
    SB_FAIL=0
  fi

  if [ "$API_FAIL" -ge 2 ]; then
    printf '[%s] watchdog: api down (%s checks)\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$API_FAIL" >> "$ROOT/logs/watchdog.log"
    if can_restart api; then
      record_restart api
      log_restart api "health_check_failed"
      for x in $(api_pids); do kill "$x" 2>/dev/null || true; done
      setsid nohup node "$ROOT/control/server.js" >> "$ROOT/logs/api.log" 2>&1 < /dev/null &
      echo $! > "$API_PID"
      ok=0
      for _ in $(seq 1 40); do
        curl -fsS -m 1 "http://127.0.0.1:${APORT}/health" >/dev/null 2>&1 && { ok=1; break; }
        sleep 0.25
      done
      [ "$ok" -eq 1 ] || printf '[%s] watchdog: api restart failed health check\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" >> "$ROOT/logs/watchdog.log"
    else
      printf '[%s] watchdog: restart budget exhausted for api; manual action required\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" >> "$ROOT/logs/watchdog.log"
    fi
    API_FAIL=0
  fi

  if [ "$MUX_FAIL" -ge 2 ]; then
    printf '[%s] watchdog: port-mux down\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" >> "$ROOT/logs/watchdog.log"
    if can_restart mux; then
      record_restart mux
      log_restart mux "process_or_port_down"
      for x in $(mux_pids); do kill "$x" 2>/dev/null || true; done
      setsid nohup node "$ROOT/control/port-mux.js" >> "$ROOT/logs/port-mux.log" 2>&1 < /dev/null &
      echo $! > "$MUX_PID"
      wait_port "$MPORT" 40 || printf '[%s] watchdog: port-mux restart failed to bind\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" >> "$ROOT/logs/watchdog.log"
    else
      printf '[%s] watchdog: restart budget exhausted for mux; manual action required\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" >> "$ROOT/logs/watchdog.log"
    fi
    MUX_FAIL=0
  fi
done
