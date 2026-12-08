#!/bin/bash
# bash rational-trains/train/doctor.sh [--json] [--before-setup]: Node's own check, for a machine whose Node is missing or
# too old, then the doctor itself (train/doctor.mjs). Bash 3.2 and POSIX tools only: it runs before anything is installed.
case "$0" in
  */*) here=${0%/*} ;;
  *) here=. ;;
esac
floor=$(sed -n 's/^[[:space:]]*"node":[[:space:]]*">=[[:space:]]*\([0-9][0-9]*\).*/\1/p' "$here/../package.json" 2>/dev/null)
if [ -n "$floor" ]; then
  label="Node $floor or newer installed"
  fix="     fix: nvm install $floor (on macOS, brew install node@$floor), then run this again"
else
  label='Node installed'
  fix='     fix: nvm install --lts (on macOS, brew install node), then run this again'
fi
if ! command -v node >/dev/null 2>&1; then
  printf 'FAIL %s (no node on the PATH)\n%s\n' "$label" "$fix"
  exit 1
fi
major=$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null)
case "$major" in
  '' | *[!0-9]*) major=0 ;;
esac
if [ -n "$floor" ] && [ "$major" -lt "$floor" ]; then
  printf 'FAIL %s (Node %s)\n%s\n' "$label" "$major" "$fix"
  exit 1
fi
exec node "$here/doctor.mjs" "$@"
