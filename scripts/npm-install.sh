#!/usr/bin/env bash
# Install dependencies from package.json / package-lock.json only.
# Never parses a shell-provided package list or untrusted comma-separated string.
set -eu
if [ -n "${BASH_VERSION:-}" ]; then set -o pipefail; fi

SCRIPT_PATH="$0"
if [ -n "${BASH_VERSION:-}" ]; then eval 'SCRIPT_PATH="${BASH_SOURCE[0]}"'; fi
ROOT="$(CDPATH= cd "$(dirname "$SCRIPT_PATH")/.." && pwd)"
cd "$ROOT"

node -e '
const fs = require("fs");
const pkg = JSON.parse(fs.readFileSync("package.json", "utf8"));
const deps = pkg.dependencies && typeof pkg.dependencies === "object" ? pkg.dependencies : {};
const bad = Object.keys(deps).filter((k) => !k.trim() || !deps[k] || String(k).includes(","));
if (bad.length) {
  console.error("invalid package.json dependencies: empty name/version or comma in name");
  process.exit(1);
}
if (fs.existsSync("package-lock.json")) {
  const lock = JSON.parse(fs.readFileSync("package-lock.json", "utf8"));
  const locked = (lock.packages && lock.packages[""] && lock.packages[""].dependencies) || {};
  const a = Object.keys(deps).sort();
  const b = Object.keys(locked).sort();
  if (JSON.stringify(a) !== JSON.stringify(b) || a.some((k) => deps[k] !== locked[k])) {
    console.error("package-lock.json dependencies do not match package.json");
    process.exit(1);
  }
}
'

if [ -f "$ROOT/package-lock.json" ]; then
  echo "installing npm dependencies from package-lock.json (npm ci)"
  npm ci --omit=dev --no-audit --no-fund
else
  echo "installing npm dependencies from package.json"
  npm install --omit=dev --no-audit --no-fund
fi

npm ls --omit=dev --depth=0
