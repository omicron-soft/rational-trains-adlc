import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { boundaryFor } from '../../cloud-reviewer/lib/prompt.mjs';
import * as before from '../../cloud-reviewer/test/fixtures/prompt-before-1444.mjs';
import { systemRoot } from '../../lib/system-root.mjs';

const read = (rel) => fs.readFileSync(path.join(systemRoot(), rel), 'utf8');
const CLOUD_TEST = read('ci/cloud-test.sh');
const code = (text) => text.split('\n').filter((l) => !/^\s*#/.test(l));
const made = [];
after(() => made.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

/** @param {string} script @param {string} [from] @returns {string} */
function rtOf(script, from = '.') {
  const lines = code(CLOUD_TEST);
  const block = lines.slice(lines.findIndex((l) => l.startsWith('rt=$(cd')), lines.findIndex((l) => l.startsWith('rt=${rt#')) + 1);
  assert.equal(block.length, 4, block.join('\n'));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-2207-'));
  made.push(dir);
  execFileSync('git', ['init', '-q'], { cwd: dir });
  fs.mkdirSync(path.join(dir, path.dirname(script)), { recursive: true });
  fs.mkdirSync(path.join(dir, from), { recursive: true });
  fs.writeFileSync(path.join(dir, script), `set -euo pipefail\n${block.join('\n')}\nprintf '%s' "$rt"\n`);
  const r = spawnSync('bash', [path.relative(path.join(dir, from), path.join(dir, script))], { cwd: path.join(dir, from), encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout;
}

// protects: cloud-test.sh finds the system's folder from its own place, in a product and at the system's own root
test('#2207 cloud-test.sh: rational-trains in a product, . at the root, wherever it is called from', () => {
  assert.equal(rtOf('rational-trains/ci/cloud-test.sh'), 'rational-trains');
  assert.equal(rtOf('rational-trains/ci/cloud-test.sh', 'apps/web'), 'rational-trains');
  assert.equal(rtOf('ci/cloud-test.sh'), '.');
  assert.equal(rtOf('ci/cloud-test.sh', 'docs'), '.');
});

// protects: no path of the launcher, its shared lib or the build's step names the folder literally
test('#2207 cloud-test.sh, lib.sh and the build name the system through $rt', () => {
  for (const [file, text] of [['ci/cloud-test.sh', CLOUD_TEST], ['ci/lib.sh', read('ci/lib.sh')]]) {
    assert.deepEqual(code(text).filter((l) => l.includes('rational-trains/')), [], file);
  }
  assert.match(CLOUD_TEST, /~_RT=\$rt~/);
  const build = read('ci/cloudbuild-tests.yaml');
  assert.match(build, /^ {4}args: \['\$\{_RT\}\/ci\/run-tests\.sh'\]$/m);
  assert.match(build, /^ {2}_RT: rational-trains$/m, "a submitter that passes none runs a product's layout");
});

// protects: the reviewers' boundary reads as before in a product, and leaves the root's own folders under review (#81)
test("#2207 the review boundary: byte for byte in a product, no system folder at the root", () => {
  assert.equal(boundaryFor('rational-trains/'), before.BOUNDARY);
  assert.match(boundaryFor(''), /, \.claude\/skills\/ or agents\/:/);
});
