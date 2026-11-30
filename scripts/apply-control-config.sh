#!/usr/bin/env bash
set -eu
if [ -n "${BASH_VERSION:-}" ]; then set -o pipefail; fi
. "$(dirname "$0")/common.sh"

cd "$ROOT"
trap 'rm -f "$APPLY_LOCK"' EXIT
touch "$APPLY_LOCK"
cp -f "$ROOT/config/sing-box.json" "$ROOT/backups/sing-box.last.json" 2>/dev/null || true
before="$(node -e "const c=require('crypto'),fs=require('fs');process.stdout.write(c.createHash('sha256').update(fs.readFileSync('$ROOT/config/sing-box.json')).digest('hex'))")"
node "$ROOT/server/render-control-config.js" >/dev/null
"$ROOT/bin/sing-box" check -c "$ROOT/config/sing-box.json" >/dev/null
after="$(node -e "const c=require('crypto'),fs=require('fs');process.stdout.write(c.createHash('sha256').update(fs.readFileSync('$ROOT/config/sing-box.json')).digest('hex'))")"

p="$(read_pid "$SB_PID" || true)"
# No restart when the rendered config is byte-identical and the tracked core
# is alive: restarting sing-box drops every active tunnel for every user.
cfg_mtime="$(stat -c %Y "$ROOT/config/sing-box.json" 2>/dev/null || echo 0)"
# The running core must have started AFTER the current config was written.
# Otherwise an old process with stale users would be mistaken for a valid one.
started="$(node - "$p" <<'NODE'
const fs = require('fs');
const pid = Number(process.argv[2] || 0);
try {
  const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
  const ticks = Number(stat.split(') ')[1].split(' ')[19]);
  const clk = Number(require('child_process').execSync('getconf CLK_TCK').toString().trim());
  const uptime = Number(fs.readFileSync('/proc/uptime', 'utf8').split(' ')[0]);
  process.stdout.write(String(Math.floor(Date.now() / 1000 - uptime + ticks / clk)));
} catch { process.stdout.write('0'); }
NODE
)"
[ -n "$started" ] || started=0
if [ "$before" = "$after" ] && [ -n "$p" ] && alive "$p" && [ "$started" -ge "$cfg_mtime" ]; then
  log_line "control config unchanged; core restart skipped"
  echo "control config unchanged; core restart skipped"
  exit 0
fi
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

port="$(node -p "require('$ROOT/config/runtime').control.singbox_ws_port")"
wait_port "$port" || { echo "sing-box restart failed"; exit 1; }
log_line "control config applied"
echo "control config applied"
