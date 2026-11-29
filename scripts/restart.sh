#!/usr/bin/env bash
set -eu
if [ -n "${BASH_VERSION:-}" ]; then set -o pipefail; fi
. "$(dirname "$0")/common.sh"
TIKTUNNEL_NO_WATCHDOG=1 "$ROOT/scripts/stop.sh" >/dev/null
"$ROOT/scripts/start.sh"
