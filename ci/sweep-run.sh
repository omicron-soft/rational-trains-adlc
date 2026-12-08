#!/usr/bin/env bash
# The mobile sweep's step in the Playwright image, on the build served locally or SWEEP_URL's preview; with
# its argument factory, the Factory Center's layout check on its fixture instead (#1261). Exits with the sweep's own
# status (2: it could not run), or 3 when the report or findings.json did not upload.
set -uo pipefail
mode=${1:-}
src=$PWD
# The system's folder from this script's place: rational-trains in a product, . at its own root.
rt=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)
rt=${rt#"$(pwd -P)"}; rt=${rt#/}; rt=${rt:-.}
out="$src/sweep-out"
mkdir -p "$out"
if [ "$mode" = factory ]; then
  # #1261: no app, no QA folder, no accounts; the package beside the upload, never in it.
  pw=$src/.sweep-playwright
else
  qa=$(node "$rt/lib/product.mjs" qaDir) || exit 2
  pw=$src/$qa
fi
# The playwright package of the image's own version, next to the script that imports it.
export PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1
if ! npm install --silent --no-audit --no-fund --no-save --prefix "$pw" "playwright@${PLAYWRIGHT_VERSION:?}" > "$out/npm.txt" 2>&1; then
  cat "$out/npm.txt"
  exit 2
fi
if [ "$mode" = factory ]; then
  node "$rt/ci/ops-layout.mjs" --out "$out" --playwright "$pw"
  status=$?
else
  if [ -n "${SWEEP_URL:-}" ]; then
    base=$SWEEP_URL
  else
    node "$qa/serve.mjs" sweep-build 4173 &
    for _ in $(seq 1 50); do node -e 'fetch("http://127.0.0.1:4173/").then(() => process.exit(0), () => process.exit(1))' && break; sleep 0.2; done
    base=http://127.0.0.1:4173
  fi
  node "$qa/sweep.mjs" --base "$base" --out "$out" --pages "${SWEEP_PAGES:-}" --run "${RUN_DIR:?}" --branch "${RUN_BRANCH:-}" --commit "${RUN_COMMIT:-}"
  status=$?
fi
rm -f "$out/npm.txt"
# findings.json goes up last, after everything else: the wrapper reads it as the verdict, never beside a partial report.
# The folder that holds it meanwhile is removed on every way out.
last=$(mktemp -d)
trap 'rm -rf "$last"' EXIT
[ -f "$out/findings.json" ] && mv "$out/findings.json" "$last/"
if ! node "$rt/ci/upload-report.mjs" "$out" "${REPORTS_BUCKET:?}" "${RUN_DIR:?}"; then echo "== the report did not upload"; exit 3; fi
if [ -f "$last/findings.json" ] && ! node "$rt/ci/upload-report.mjs" "$last" "$REPORTS_BUCKET" "$RUN_DIR"; then echo "== findings.json did not upload"; exit 3; fi
exit $status
