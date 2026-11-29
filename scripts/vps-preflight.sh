#!/usr/bin/env bash
# Read-only preflight for a remote VPN server deployment.
# It never changes SSH, firewall, network settings or the remote filesystem.
set -u
if [ -n "${BASH_VERSION:-}" ]; then set -o pipefail; fi
. "$(dirname "$0")/common.sh"

HOST="${VPS_HOST:-$(node -p "require('$ROOT/config/runtime').control.public_tcp_host" 2>/dev/null || true)}"
PORT="${VPS_PORT:-$(node -p "require('$ROOT/config/runtime').control.app_port" 2>/dev/null || echo 23952)}"
fail=0

report() { printf '%s  %s\n' "$1" "$2"; [ "$1" = FAIL ] && fail=$((fail + 1)); return 0; }

if [ -z "$HOST" ]; then
  report FAIL "SERVER_HOST chưa được đặt (đặt hostname public của VPS trong .env)"
  exit 1
fi

if printf '%s' "$HOST" | grep -Eq '^(localhost|127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2[0-9]|3[01])\.)'; then
  report FAIL "SERVER_HOST=$HOST là loopback/private — client iOS bên ngoài không kết nối được"
else
  report PASS "SERVER_HOST=$HOST là endpoint public"
fi

IP="$(getent ahostsv4 "$HOST" 2>/dev/null | awk 'NR==1{print $1}')"
if [ -n "$IP" ]; then report PASS "DNS $HOST -> $IP"; else report FAIL "DNS phân giải thất bại: $HOST"; fi

if timeout 5 bash -c "cat < /dev/null > /dev/tcp/$HOST/$PORT" 2>/dev/null; then
  report PASS "TCP $HOST:$PORT reachable"
else
  report FAIL "TCP $HOST:$PORT unreachable"
fi

HEALTH="$(curl -fsS -m 6 "http://${HOST}:${PORT}/health" 2>/dev/null || true)"
if printf '%s' "$HEALTH" | grep -q '"ok":true'; then
  report PASS "GET /health trả ok=true"
else
  report FAIL "GET /health không trả ok=true"
fi

DISCOVERY="$(curl -fsS -m 6 "http://${HOST}:${PORT}/api" 2>/dev/null || true)"
if printf '%s' "$DISCOVERY" | grep -q '"service":"tiktunnel-control"'; then
  report PASS "GET /api là TikTunnel Control (cùng codebase)"
  printf '%s\n' "$DISCOVERY" | grep -o '"public_endpoint":"[^"]*"' | head -1 || true
else
  report FAIL "GET /api không xác định được dịch vụ TikTunnel"
fi

if [ -d "$HOME/.ssh" ] || [ -n "${SSH_AUTH_SOCK:-}" ]; then
  report PASS "Có sẵn SSH key/agent trên máy này (chỉ kiểm tra sự tồn tại, không đọc nội dung)"
else
  report "INFO" "Không có SSH key/agent — không thể tự deploy code/DB; cần cung cấp quyền phù hợp"
fi

printf '\nPreflight failures=%s. Không có thay đổi nào được thực hiện trên VPS.\n' "$fail"
exit "$fail"
