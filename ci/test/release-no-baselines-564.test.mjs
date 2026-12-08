import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { formatBaseline, lowerBaselines, NO_BASELINES, releaseLines, releaseSection } from '../static/ratchet.mjs';

const SHA = 'abc1234e5f60718293a4b5c6d7e8f90123456789';
const RUN = `2026-11-06T01-00-00Z_train-0.7.17_${SHA.slice(0, 8)}_0a1b2c`;

const made = [];
const scratch = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-564-'));
  made.push(dir);
  return dir;
};
after(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});

function noStatic(fetched) {
  return (run) => {
    fetched.push(run);
    throw new Error(`ENOENT: no such file or directory, lstat 'reports/${run}/static'`);
  };
}

// protects: a product with RT_STATIC_BASELINES=none releases, its run's missing static/ never fetched
test('no baseline folder to lower: no fetch, nothing written, the release says why', () => {
  const fetched = [];
  const r = lowerBaselines({ commit: SHA, write: true, baselineDir: [], copy: true, findRunImpl: () => RUN, fetchRunImpl: noStatic(fetched) });
  assert.deepEqual(fetched, []);
  assert.equal(r.run, RUN);
  assert.deepEqual([r.lowered, r.files, r.writes, r.didNotRun, r.above, r.invalid, r.kept], [[], [], [], [], [], [], []]);
  assert.equal(r.noBaselines, NO_BASELINES);
  assert.equal(releaseLines(r)[0], `== static baselines, from the cloud run ${RUN}: nothing to lower: ${NO_BASELINES}`);
  assert.match(releaseSection(r), new RegExp(`\\n\\nNothing to lower: no baselines \\(RT_STATIC_BASELINES=none\\)\\.$`));
});

// protects: the release still needs a run of exactly its commit when it lowers nothing
test('no baseline folder and no run of the commit: the release stops as before', () => {
  const fetched = [];
  assert.throws(() => lowerBaselines({ commit: SHA, baselineDir: [], copy: true, findRunImpl: () => null, fetchRunImpl: noStatic(fetched) }), /no cloud run of abc1234e/);
  assert.deepEqual(fetched, []);
});

// protects: a copy whose only folder is the system's kept one fetches nothing either
test('every folder kept by a copy: no fetch, the kept folder named', () => {
  const system = path.join(scratch(), 'rational-trains', 'ci', 'static', 'system-baseline');
  fs.mkdirSync(system, { recursive: true });
  const fetched = [];
  const r = lowerBaselines({ commit: SHA, write: false, baselineDir: [system], systemBaselineDir: system, copy: true, findRunImpl: () => RUN, fetchRunImpl: noStatic(fetched) });
  assert.deepEqual(fetched, []);
  assert.equal(r.kept.length, 1);
  assert.deepEqual(r.lowered, []);
});

// protects: a product that keeps baselines and whose run lacks static/ still fails, unchanged
test('baselines kept and the run has no static/: the same error as today', () => {
  const dir = scratch();
  fs.writeFileSync(path.join(dir, 'eslint.json'), formatBaseline({ tool: 'eslint', mode: 'enforce', note: null, reportOnly: {}, rules: { complexity: 5 } }));
  const before = fs.readFileSync(path.join(dir, 'eslint.json'), 'utf8');
  const fetched = [];
  assert.throws(() => lowerBaselines({ commit: SHA, baselineDir: [dir], copy: false, findRunImpl: () => RUN, fetchRunImpl: noStatic(fetched) }), /ENOENT: no such file or directory, lstat 'reports\/.*\/static'/);
  assert.deepEqual(fetched, [RUN]);
  assert.equal(fs.readFileSync(path.join(dir, 'eslint.json'), 'utf8'), before);
});
