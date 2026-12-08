import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { COPY_FILE } from '../copy-integrity.mjs';
import { BASELINE_DIRS, formatBaseline, isCopy, keptDirs, lowerBaselines, readBaseline, releaseLines, verdict } from '../static/ratchet.mjs';

const SHA = 'abc1234e5f60718293a4b5c6d7e8f90123456789';
const RUN = `2026-11-02T01-00-00Z_train-0.7.6_${SHA.slice(0, 8)}_0a1b2c`;

const made = [];
after(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});

function product({ copy, ownPlace }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'r98-'));
  made.push(root);
  const own = path.join(root, ownPlace);
  const system = path.join(root, 'rational-trains/ci/static/system-baseline');
  const report = path.join(root, 'report/static');
  for (const dir of [own, system, report]) fs.mkdirSync(dir, { recursive: true });
  const baseline = (dir, tool, rules) => fs.writeFileSync(path.join(dir, `${tool}.json`), formatBaseline({ tool, mode: 'enforce', note: null, rules, reportOnly: {} }));
  baseline(own, 'eslint', { complexity: 5 });
  baseline(system, 'rt-max-lines', { 'max-lines': 1 });
  fs.writeFileSync(path.join(report, 'eslint.json'), JSON.stringify({ status: 'ok', rules: { complexity: { count: 3 } } }));
  fs.writeFileSync(path.join(report, 'rt-max-lines.json'), JSON.stringify({ status: 'ok', rules: { 'max-lines': { count: 0 } } }));
  if (copy) fs.writeFileSync(path.join(root, COPY_FILE), 'source example-owner/example-repo\ncommit abc1234\n');
  const fetchRunImpl = () => {
    const dir = path.join(root, 'fetched');
    fs.cpSync(path.dirname(report), dir, { recursive: true });
    return dir;
  };
  const dirs = [own, system];
  const isCopyHere = isCopy({ root, systemDir: 'rational-trains' });
  const release = () => lowerBaselines({ commit: SHA, baselineDir: dirs, systemBaselineDir: system, copy: isCopyHere, findRunImpl: () => RUN, fetchRunImpl });
  const judge = () => verdict({ reportDir: path.dirname(report), baselineDir: dirs, release: true, kept: keptDirs(dirs, { copy: isCopyHere, systemBaselineDir: system }), noBaselines: false });
  return { release, judge, rules: (dir, tool) => ({ ...readBaseline(dir, tool).rules }), own, system };
}

// protects: with RT_STATIC_BASELINES unset, a copy's release never rewrites the copy's ci/static/baseline/, which copy-integrity then fails
test('a copy with RT_STATIC_BASELINES unset lowers no file inside the copy and says so', () => {
  const p = product({ copy: true, ownPlace: 'rational-trains/ci/static/baseline' });
  const r = p.release();
  assert.deepEqual(r.lowered, []);
  assert.deepEqual(p.rules(p.own, 'eslint'), { complexity: 5 });
  assert.deepEqual(p.rules(p.system, 'rt-max-lines'), { 'max-lines': 1 });
  assert.deepEqual(r.kept, [p.own, p.system]);
  const lines = releaseLines(r);
  for (const dir of ['ci/static/baseline/', 'system-baseline/']) assert.ok(lines.some((l) => l.includes(`${dir} is left as it is: the system here is a recorded copy`)), dir);
  assert.equal(p.judge().verdict, 'PASSED');
});

test("a copy with its own folder, and a product without a copy, lower as before", () => {
  const own = product({ copy: true, ownPlace: '.rational/baseline' });
  const r = own.release();
  assert.deepEqual(r.lowered, [{ tool: 'eslint', rule: 'complexity', before: 5, after: 3 }]);
  assert.deepEqual(r.kept, [own.system]);
  const plain = product({ copy: false, ownPlace: 'rational-trains/ci/static/baseline' });
  assert.deepEqual(plain.release().lowered.map((m) => m.tool), ['eslint', 'rt-max-lines']);
  assert.deepEqual(plain.rules(plain.own, 'eslint'), { complexity: 3 });
  assert.deepEqual(keptDirs(BASELINE_DIRS), [], 'this repository is the system itself, not a copy');
});
