# The image the app's tests run in (#468): Node, pnpm, git and the workspace's
# installed node_modules, so a test run spends no time installing.
#
# Built by rational-trains/ci/cloud-test.sh from the manifests alone (no source), and tagged
# with a hash of them and of this file: it is rebuilt only when the lockfile,
# a package.json or this file changes.
#
# Pinned by its multi-platform index (#1502). To move it: node rational-trains/ci/image-pins.mjs --resolve
# node:24-bookworm-slim, then the new reference in every file naming the image (node rational-trains/ci/image-pins.mjs holds them).
FROM node:24-bookworm-slim@sha256:01d566e8d94d8c619591d78652babfccd3c6992a3dffa9ed5ab39e11cf6c70e9

# git: the reviewer lane's tests build throwaway repositories.
# curl, python3 and python3-venv: the static-analysis tools below (#670).
RUN apt-get update \
 && apt-get install -y --no-install-recommends git ca-certificates curl python3 python3-venv \
 && rm -rf /var/lib/apt/lists/*

# ---- Static analysis (#670): the tools that are not npm packages ----
#
# Everything is pinned by version, so a rebuild of this image (any change to
# the lockfile or a manifest) brings the same tools and the same rules, and a
# rule's count moves only when the code does. The npm tools (ESLint's sonarjs
# plugin, knip, jscpd, dependency-cruiser) are in the lockfile, installed with
# the workspace below. A tool is switched on by its own car, in
# rational-trains/ci/static/baseline/<tool>.json; nothing here runs by itself.
#
# To move a pin: change it here, in a PR that also updates the tool's baseline
# from that PR's own cloud run. docs/designs/static-analysis.md has the steps.

# Semgrep CE (#672), in a virtual environment of its own. The run needs no
# Semgrep account and no network: its metrics and its version check are off
# for every call, and the rules are in the image. The pin is Semgrep's own
# version, which fixes the engine that does the matching (semgrep-core, inside
# that wheel); pip resolves the Python libraries around it within the ranges
# the release declares.
ARG SEMGREP_VERSION=1.178.0
ENV SEMGREP_SEND_METRICS=off SEMGREP_ENABLE_VERSION_CHECK=0
RUN python3 -m venv /opt/semgrep \
 && /opt/semgrep/bin/pip install --no-cache-dir --disable-pip-version-check "semgrep==${SEMGREP_VERSION}" \
 && ln -s /opt/semgrep/bin/semgrep /usr/local/bin/semgrep \
 && semgrep --version

# Semgrep's open rules for JavaScript, TypeScript, React (inside both) and
# secrets in code: the folders javascript/, typescript/ and generic/secrets/ of
# github.com/semgrep/semgrep-rules AT ONE COMMIT, kept as /opt/semgrep-rules/
# with the repository's own layout. Not the registry's packs (semgrep.dev/p/…):
# those are selections from these same rules, they have no version, and a
# rebuild would bring whatever is served that day, so a count could rise with no
# change to the code. Only the rule files are kept (.yaml), not their tests.
# The last line runs them once, so an image whose rules do not load never
# reaches a test run.
ARG SEMGREP_RULES_COMMIT=a84ff9cc2453ca91d581380de4b8b3f272f6f4be
ENV RT_SEMGREP_RULES=/opt/semgrep-rules
RUN mkdir -p /tmp/semgrep-rules /opt/semgrep-rules \
 && curl -fsSL --retry 3 "https://codeload.github.com/semgrep/semgrep-rules/tar.gz/${SEMGREP_RULES_COMMIT}" -o /tmp/semgrep-rules.tgz \
 && tar -xzf /tmp/semgrep-rules.tgz -C /tmp/semgrep-rules --strip-components=1 \
 && (cd /tmp/semgrep-rules && cp -r --parents javascript typescript generic/secrets /opt/semgrep-rules/) \
 && find /opt/semgrep-rules -type f ! -name '*.yaml' ! -name '*.yml' -delete \
 && echo "${SEMGREP_RULES_COMMIT}" > /opt/semgrep-rules.commit \
 && rm -rf /tmp/semgrep-rules /tmp/semgrep-rules.tgz \
 && printf 'eval(input);\n' > /tmp/probe.js \
 && semgrep scan --config /opt/semgrep-rules --metrics=off --quiet --json --output /tmp/probe.json /tmp/probe.js \
 && grep -c 'eval-detected' /tmp/probe.json \
 && rm -f /tmp/probe.js /tmp/probe.json

# crapper and mutator (#742, #690), one venv: mutator imports crapper from it.
# Pinned by commit, they have no releases. Their grammars are fetched here, so a
# run never downloads; the probe's dead manifest URL fails the build if one would.
ARG CRAPPER_COMMIT=6fd92c4c9bcc56efb64a2f8743d5a2993bcfd42d
ARG MUTATOR_COMMIT=a5a0cb803b66e0cdb8bf471b3b08af701d424a41
ENV TREE_SITTER_LANGUAGE_PACK_CACHE_DIR=/opt/unclebob/grammars
RUN python3 -m venv /opt/unclebob \
 && PIP_NO_CACHE_DIR=1 /opt/unclebob/bin/pip install --disable-pip-version-check \
      "tree-sitter==0.26.0" "tree-sitter-language-pack==1.25.0" \
      "crapper @ git+https://github.com/unclebob/crapper@${CRAPPER_COMMIT}" \
      "mutator @ git+https://github.com/unclebob/mutator@${MUTATOR_COMMIT}" \
 && /opt/unclebob/bin/python -c "import tree_sitter_language_pack as p; p.download(['javascript', 'typescript', 'tsx', 'python'])" \
 && ln -s /opt/unclebob/bin/crapper /usr/local/bin/crapper \
 && ln -s /opt/unclebob/bin/mutator /usr/local/bin/mutator \
 && crapper --help > /dev/null \
 && mutator --help > /dev/null \
 && mkdir /tmp/unclebob-probe \
 && printf 'export const f = (a) => (a ? 1 : 2);\n' > /tmp/unclebob-probe/probe.js \
 && TREE_SITTER_LANGUAGE_PACK_MANIFEST_URL=http://127.0.0.1:9 crapper --no-coverage --root /tmp/unclebob-probe /tmp/unclebob-probe/probe.js \
 && rm -rf /tmp/unclebob-probe

# OSV-Scanner (#676): one binary, checked against the release's own SHA-256.
ARG OSV_SCANNER_VERSION=2.6.0
ARG OSV_SCANNER_SHA256=ca69b3d3cd08f889a49dc0a383122f71cc528b83803671df5fd874d97485b108
RUN curl -fsSL --retry 3 "https://github.com/google/osv-scanner/releases/download/v${OSV_SCANNER_VERSION}/osv-scanner_linux_amd64" -o /usr/local/bin/osv-scanner \
 && echo "${OSV_SCANNER_SHA256}  /usr/local/bin/osv-scanner" | sha256sum -c - \
 && chmod +x /usr/local/bin/osv-scanner \
 && osv-scanner --version

# gitleaks (#673): one binary from the release's archive, checked against the
# SHA-256 in the release's own checksums file. Its default rules are inside
# the binary, so the pin fixes the rules too; .gitleaks.toml at the
# repository's root adds only what is not a leak.
ARG GITLEAKS_VERSION=8.30.1
ARG GITLEAKS_SHA256=551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb
RUN curl -fsSL --retry 3 "https://github.com/gitleaks/gitleaks/releases/download/v${GITLEAKS_VERSION}/gitleaks_${GITLEAKS_VERSION}_linux_x64.tar.gz" -o /tmp/gitleaks.tgz \
 && echo "${GITLEAKS_SHA256}  /tmp/gitleaks.tgz" | sha256sum -c - \
 && tar -xzf /tmp/gitleaks.tgz -C /usr/local/bin gitleaks \
 && rm -f /tmp/gitleaks.tgz \
 && gitleaks version

# runner-tag.mjs: the package manager Node does not bring, at the version the product pins (#1936)

WORKDIR /app
COPY manifests/ ./
# runner-tag.mjs: the product's install, by its adapter and RT_INSTALL_FILTERS (#1936)
