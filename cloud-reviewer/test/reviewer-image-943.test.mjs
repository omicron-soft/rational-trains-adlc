import { NAMES_ENV } from '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { OWN_PRODUCT_CONF } from '../../move/rehearse.mjs';
import { TEST_CHECKOUT } from '../../lib/settings.mjs';
import { copySystem } from '../../ci/test/fixtures/product.mjs';

const tmp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
const box = tmp('rt-943-image-');
after(() => fs.rmSync(box, { recursive: true, force: true }));

const REPO = path.join(box, 'repo');
copySystem(REPO, { tests: false });
fs.writeFileSync(path.join(REPO, 'rational-trains.product.conf'), OWN_PRODUCT_CONF);
const git = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: REPO, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
git('init', '-q', '-b', 'main');
git('add', '-A');
git('commit', '-qm', 'the release');
const VERSION = fs.readFileSync(path.join(REPO, 'VERSION'), 'utf8').trim();
const RELEASE = `v${VERSION}`;
git('tag', '-a', RELEASE, '-m', VERSION);
const AT_TAG = git('rev-parse', 'HEAD');

/** @param {string} file */
function commitChange(file) {
  fs.appendFileSync(path.join(REPO, file), '\n');
  git('commit', '-qam', `change ${file}`);
  return git('rev-parse', '--short', 'HEAD');
}

/** Artifact Registry as a folder of tag files holding digests; `RACE` is the digest another deploy tags first. */
const GCLOUD = `#!/usr/bin/env bash
echo "$*" >> "$REG/calls"
arg() { local want=$1; shift; while [ $# -gt 0 ]; do [ "$1" = "$want" ] && { printf '%s' "$2"; return; }; shift; done; }
case "$1 $2 $3 $4" in
  "builds submit "*)
    image=$(arg --substitutions "$@"); image=\${image#_IMAGE=}
    printf 'sha256:%s' "$(date +%s%N | sha256sum | cut -c1-64)" > "$REG/\${image##*:}" ;;
  "artifacts docker images describe")
    [ -f "$REG/\${5##*:}" ] || { echo "ERROR: (gcloud.artifacts.docker.images.describe) NOT_FOUND: Requested entity was not found." >&2; exit 1; }
    cat "$REG/\${5##*:}" ;;
  "artifacts tags create "*)
    if [ -n "$RACE" ] && [ ! -f "$REG/$4" ]; then printf '%s' "$RACE" > "$REG/$4"; fi
    [ -f "$REG/$4" ] && { echo "ERROR: (gcloud.artifacts.tags.create) ALREADY_EXISTS: the tag already exists" >&2; exit 1; }
    arg --version "$@" > "$REG/$4" ;;
  "run jobs deploy "*)
    arg --image "$@" > "$REG/job-image"
    for a in "$@"; do case "$a" in *REVIEW_MODEL=*) printf '%s' "\${a##*REVIEW_MODEL=}" > "$REG/job-model" ;; esac; done ;;
  "run jobs describe "*)
    [ -f "$REG/job-model" ] || { echo "ERROR: (gcloud.run.jobs.describe) Cannot find job [gemini-reviewer]." >&2; exit 1; }
    printf '{"spec":{"template":{"spec":{"template":{"spec":{"containers":[{"env":[{"name":"REVIEW_MODEL","value":"%s"}]}]}}}}}}' "$(cat "$REG/job-model")" ;;
esac
`;

/** @param {string} reg @param {Record<string, string>} [env] */
function deploy(reg, env = {}) {
  fs.mkdirSync(reg, { recursive: true });
  const bin = tmp('rt-943-bin-');
  fs.writeFileSync(path.join(bin, 'gcloud'), GCLOUD, { mode: 0o755 });
  try {
    const r = spawnSync('bash', [path.join(REPO, 'cloud-reviewer/deploy.sh'), 'gemini'], { encoding: 'utf8', cwd: REPO, timeout: 120_000, env: { PATH: `${bin}:${process.env.PATH}`, HOME: bin, XDG_CACHE_HOME: path.join(bin, 'cache'), TMPDIR: bin, RT_QUALITY_OFF: '1', [TEST_CHECKOUT]: REPO, ...NAMES_ENV, REG: reg, ...env } });
    const read = (f) => (fs.existsSync(path.join(reg, f)) ? fs.readFileSync(path.join(reg, f), 'utf8').trim() : null);
    const calls = (read('calls') ?? '').split('\n').filter(Boolean);
    return { status: r.status, out: r.stdout + r.stderr, read, builds: calls.filter((c) => c.startsWith('builds submit')).length, creates: calls.filter((c) => c.startsWith('artifacts tags create')) };
  } finally {
    fs.rmSync(bin, { recursive: true, force: true });
  }
}

const imagePath = (out) => out.match(/deployed gemini-reviewer at (\S+?)[@:]/)?.[1];

// protects: only the release's own inputs are published as its version; another tree with the same VERSION is a commit tag alone
test('#943 two committed trees with one VERSION: the tag\'s inputs publish v<VERSION>, other inputs only their commit tag', () => {
  git('checkout', '-q', AT_TAG);
  const reg = path.join(box, 'reg-trees');
  const first = deploy(reg);
  assert.equal(first.status, 0, first.out);
  const short = git('rev-parse', '--short', 'HEAD');
  assert.equal(first.builds, 1);
  assert.equal(first.creates.length, 1);
  assert.match(first.creates[0], new RegExp(`^artifacts tags create ${RELEASE.replaceAll('.', '\\.')} .*--package gemini-reviewer --version ${first.read(short)} `));
  assert.equal(first.read(RELEASE), first.read(short), "the version tag names the commit's image");
  assert.equal(first.read('job-image'), `${imagePath(first.out)}@${first.read(RELEASE)}`, 'the job runs the published digest');

  git('checkout', '-q', '-B', 'later', AT_TAG);
  const other = commitChange('cloud-reviewer/review.mjs');
  const later = deploy(reg);
  assert.equal(later.status, 0, later.out);
  assert.equal(later.builds, 2);
  assert.equal(later.creates.length, 1, 'no version tag for inputs that are not the release\'s');
  assert.match(later.out, new RegExp(`the image's inputs are not those of ${RELEASE.replaceAll('.', '\\.')} in this checkout, so the image is tagged ${other} alone`));
  assert.equal(later.read(RELEASE), first.read(RELEASE), "the version's image is not moved");
  assert.equal(later.read('job-image'), `${imagePath(later.out)}:${other}`);
});

// protects: a version once published keeps its first image: a repeat deployment reuses it, a concurrent one never replaces it
test('#943 a published version is reused as it is, and one published meanwhile by another deploy stays', () => {
  git('checkout', '-q', '-B', 'docs', AT_TAG);
  commitChange('README.md');
  const reg = path.join(box, 'reg-repeat');
  const first = deploy(reg);
  assert.equal(first.status, 0, first.out);
  const digest = first.read(RELEASE);
  const again = deploy(reg);
  assert.equal(again.status, 0, again.out);
  assert.deepEqual([again.builds, again.creates.length], [1, 1], 'nothing built or tagged the second time');
  assert.match(again.out, new RegExp(`${RELEASE.replaceAll('.', '\\.')} is published as ${digest}, its first image: deployed as it is, never rebuilt or moved`));
  assert.equal(again.read('job-image'), `${imagePath(again.out)}@${digest}`);

  const RACE = `sha256:${'e'.repeat(64)}`;
  const raced = deploy(path.join(box, 'reg-race'), { RACE });
  assert.equal(raced.status, 0, raced.out);
  assert.equal(raced.read(RELEASE), RACE, 'the first publication stays');
  assert.match(raced.out, new RegExp(`was published meanwhile as ${RACE}, which stays its image; this build keeps \\w+ alone`));
  assert.equal(raced.read('job-image'), `${imagePath(raced.out)}@${RACE}`);
});

// protects: a build submitted by hand with a version tag never pushes that tag past deploy.sh's checks
test('#943 the Cloud Build config refuses an image tagged with a version', () => {
  const config = fs.readFileSync(path.join(REPO, 'cloud-reviewer/cloudbuild.yaml'), 'utf8');
  const script = config.match(/args: \['-c', '(.*)'\]\n/)?.[1].replaceAll('$$', '$');
  assert.ok(script, 'a guard step before the build');
  assert.ok(config.indexOf(script.replaceAll('$', '$$')) < config.indexOf("'build'"), 'the guard runs before the build');
  const run = (image) => spawnSync('bash', ['-c', script], { encoding: 'utf8', env: { IMAGE: image } });
  for (const tag of [RELEASE, `rt-${RELEASE}`]) {
    const r = run(`europe-docker.pkg.dev/p/r/gemini-reviewer:${tag}`);
    assert.equal(r.status, 1, tag);
    assert.match(r.stderr, /names a version: the build pushes a commit tag alone/);
  }
  assert.equal(run('europe-docker.pkg.dev/p/r/gemini-reviewer:abc1234').status, 0);
});
