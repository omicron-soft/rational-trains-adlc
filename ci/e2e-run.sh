#!/usr/bin/env bash
# The end-to-end flows' step in the Playwright image, on the build served locally or E2E_URL's preview. The verdict is
# in findings.json: this exits non-zero only when the flows could not run.
set -uo pipefail
src=$PWD
out="$src/e2e-out"
mkdir -p "$out"
qa=$(node rational-trains/lib/product.mjs qaDir) || exit 2
# The playwright package of the image's own version, next to the script that imports it.
export PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1
if ! npm install --silent --no-audit --no-fund --no-save --prefix "$src/$qa" "playwright@${PLAYWRIGHT_VERSION:?}" > "$out/npm.txt" 2>&1; then
  cat "$out/npm.txt"
  exit 2
fi
build=""
if [ -n "${E2E_URL:-}" ]; then
  base=$E2E_URL
else
  # The build step's output (rational-trains/ci/sweep-build.sh), served as Cloudflare serves it.
  node "$qa/serve.mjs" sweep-build 4173 &
  for _ in $(seq 1 50); do node -e 'fetch("http://127.0.0.1:4173/").then(() => process.exit(0), () => process.exit(1))' && break; sleep 0.2; done
  base=http://127.0.0.1:4173
  # The served folder itself, for the flow that stages a deploy window in it (second-visit).
  build=$src/sweep-build
fi
node "$qa/e2e.mjs" --base "$base" ${build:+--build "$build"} --out "$out" --flows "${E2E_FLOWS:-}" --run "${RUN_DIR:?}" --branch "${RUN_BRANCH:-}" --commit "${RUN_COMMIT:-}"
status=$?
rm -f "$out/npm.txt"
# findings.json goes up last, after everything else: the wrapper reads it as the verdict, never beside a partial report.
last=$(mktemp -d)
[ -f "$out/findings.json" ] && mv "$out/findings.json" "$last/"
if ! node rational-trains/ci/upload-report.mjs "$out" "${REPORTS_BUCKET:?}" "$RUN_DIR" ${RUN_EVIDENCE:+"$RUN_EVIDENCE"}; then echo "== the report did not upload"; exit 3; fi
if [ -f "$last/findings.json" ] && ! node rational-trains/ci/upload-report.mjs "$last" "$REPORTS_BUCKET" "$RUN_DIR" ${RUN_EVIDENCE:+"$RUN_EVIDENCE"}; then echo "== findings.json did not upload"; exit 3; fi
exit $status
