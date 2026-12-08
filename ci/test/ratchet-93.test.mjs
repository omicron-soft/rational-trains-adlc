import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { COPY_FILE } from '../copy-integrity.mjs';
import { formatBaseline, isCopy, lowerBaselines, readBaseline, releaseLines } from '../static/ratchet.mjs';

const SHA = 'abc1234e5f60718293a4b5c6d7e8f90123456789';
const RUN = `2026-11-01T01-00-00Z_train-0.7.5_${SHA.slice(0, 8)}_0a1b2c`;

const made = [];
after(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});

function product({ copy }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'r93-'));
  made.push(root);
  const own = path.join(root, '.rational/baseline');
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
  const release = (opts) => lowerBaselines({ commit: SHA, baselineDir: [own, system], systemBaselineDir: system, findRunImpl: () => RUN, fetchRunImpl, ...opts });
  return { root, release, rules: (dir, tool) => ({ ...readBaseline(dir, tool).rules }), own, system };
}

// protects: a product's release never rewrites a file of its recorded copy of the system, which copy-integrity then fails
test("a product holding the system as a copy lowers its own baselines and leaves system-baseline/ as it is", () => {
  const p = product({ copy: true });
  assert.equal(isCopy({ root: p.root, systemDir: 'rational-trains' }), true);
  const r = p.release({ copy: isCopy({ root: p.root, systemDir: 'rational-trains' }) });
  assert.deepEqual(r.lowered, [{ tool: 'eslint', rule: 'complexity', before: 5, after: 3 }]);
  assert.deepEqual(p.rules(p.own, 'eslint'), { complexity: 3 });
  assert.deepEqual(p.rules(p.system, 'rt-max-lines'), { 'max-lines': 1 });
  assert.ok(releaseLines(r).some((l) => l.includes('system-baseline/ is left as it is: the system here is a recorded copy')));
});

test('the system at the root, or a product without a copy, lowers both folders as before', () => {
  assert.equal(isCopy(), false, 'the system tested here is its own repository, not a copy');
  const rooted = product({ copy: true });
  assert.equal(isCopy({ root: rooted.root, systemDir: '.' }), false);
  const p = product({ copy: false });
  assert.equal(isCopy({ root: p.root, systemDir: 'rational-trains' }), false);
  const r = p.release({ copy: false });
  assert.deepEqual(r.lowered.map((m) => m.tool), ['eslint', 'rt-max-lines']);
  assert.deepEqual(p.rules(p.system, 'rt-max-lines'), {});
  assert.deepEqual(r.kept, []);
  assert.ok(!releaseLines(r).some((l) => l.includes('left as it is: the system here')));
});
