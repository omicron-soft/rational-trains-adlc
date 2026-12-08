#!/usr/bin/env bash
# The mobile sweep's build step: the app built by RT_SWEEP_BUILD against the DEV Supabase into ./sweep-build. Refuses any other env: the
# sweep's accounts exist on production too. The Factory Center's check (its argument factory, #1261) builds nothing.
set -euo pipefail
if [ "${1:-}" = factory ]; then
  echo "== the Factory Center's layout check: nothing to build"
  exit 0
fi
if [ -n "${SWEEP_URL:-}" ]; then
  echo "== sweeping ${SWEEP_URL}: nothing to build"
  exit 0
fi
src=$PWD
cp -a "$src/." /app/
cd /app
app=$(node rational-trains/lib/product.mjs appDir) || exit 1
qa=$(node rational-trains/lib/product.mjs qaDir) || exit 1
# The app's .env: none writes no .env, so there is no Supabase it could point at.
if [ "${RUN_APP_ENV_SECRET:-}" != none ]; then
  printf '%s\n' "${APP_ENV:?APP_ENV is not set}" > "$app/.env"
  if ! QA=$qa APP=$app node --input-type=module -e 'import path from "node:path"; import fs from "node:fs"; const { envIsDev } = await import(path.resolve(process.env.QA, "sweep-lib.mjs")); process.exit(envIsDev(fs.readFileSync(path.join(process.env.APP, ".env"), "utf8")) ? 0 : 3);'; then
    echo "== refusing to build: $app/.env does not point at the dev Supabase (RT_SUPABASE_DEV)" >&2
    exit 3
  fi
fi
# The build in force as the launcher resolved it (#1937), default included; empty: a manual submit, the file decides.
RT_SWEEP_BUILD=${RUN_SWEEP_BUILD:-} node rational-trains/ci/sweep-build.mjs --app "$app" --out "$src/sweep-build" --log "$src/sweep-build.log" || exit 1
[ -d "$src/sweep-build" ] && echo "== built: $(du -sh "$src/sweep-build" | cut -f1)"
exit 0
