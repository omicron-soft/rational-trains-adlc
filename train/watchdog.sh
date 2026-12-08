#!/usr/bin/env bash
# What the watchdog's systemd user timer or macOS LaunchAgent runs (watchdog.mjs): notifies, never restarts.
set -u
here=$(cd "$(dirname "$0")" && pwd)
exec node "$here/watchdog.mjs" "$@"
