import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { BASELINE_DIRS, ROOT } from '../../ci/static/ratchet.mjs';
import { systemPrefix } from '../../lib/system-root.mjs';
import { coverageCache, crapGate, crapHeld, crapRefusal } from '../../train/queue-crap.mjs';
import { cloudRunCache } from '../../train/queue-skip.mjs';

const HEAD = 'abcdef1234567890abcdef1234567890abcdef12';
const tool = (o) => ({ tool: 'crapper', mode: 'enforce', state: 'ok', reason: null, failed: false, increases: [], ...o });
const record = (o = {}, crapper = tool()) => ({ run: 'run-2', commit: 'abcdef1', coverageBuild: true, exit: 0, staticAnalysis: { tools: [{ tool: 'eslint', state: 'ok', failed: false }, ...(crapper ? [crapper] : [])] }, ...o });

// protects: #883, a car let through on a coverage build of another tree, or on crapper not applicable, missing or above its baseline
test('only a clean coverage build of the head, crapper measured and within its baseline, holds the car', () => {
  assert.equal(crapRefusal(record(), HEAD), null);
  assert.match(crapRefusal(null, HEAD), /no coverage build of the tree being merged/);
  assert.match(crapRefusal(record({ coverageBuild: false }), HEAD), /not a clean coverage build of abcdef12/);
  assert.match(crapRefusal(record({ commit: 'abcdef1-dirty' }), HEAD), /not a clean coverage build/);
  assert.match(crapRefusal(record({ commit: '1234567' }), HEAD), /not a clean coverage build/);
  assert.equal(crapRefusal(record({}, tool({ state: 'not applicable', reason: 'no coverage on this run' })), HEAD), 'crapper not applicable in run run-2 (no coverage on this run)');
  assert.equal(crapRefusal(record({}, tool({ state: 'did not run', reason: 'crapper exited 2' })), HEAD), 'crapper did not run in run run-2 (crapper exited 2)');
  assert.equal(crapRefusal(record({}, null), HEAD), 'crapper has no result in run run-2');
  assert.equal(crapRefusal(record({}, tool({ failed: true, increases: [{ rule: 'crap-over-30', count: 241, baseline: 240 }] })), HEAD), 'crapper is above its baseline in run run-2: crap-over-30 241 > 240');
  assert.equal(crapRefusal(record({ exit: 1, verdict: 'FAILED' }), HEAD), null);
});

const tree = (mode) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'crap-held-'));
  if (mode) {
    const dir = path.join(root, path.relative(ROOT, BASELINE_DIRS.at(-1)));
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'crapper.json'), JSON.stringify({ tool: 'crapper', mode, rules: { 'crap-over-30': 240 } }));
  }
  return root;
};

// protects: #883, the gate read from the queue's own checkout instead of the merged tree, or holding where RT_GATES leaves crapper out
test("the tree being merged holds crapper only when its baseline enforces it and RT_GATES names it", () => {
  const roots = { enforce: tree('enforce'), report: tree('report'), none: tree(null) };
  try {
    assert.equal(crapHeld({ root: roots.enforce, gates: 'tests crapper eslint' }), true);
    assert.equal(crapHeld({ root: roots.enforce, gates: null }), true, 'no RT_GATES: every tool');
    assert.equal(crapHeld({ root: roots.enforce, gates: 'tests eslint' }), false);
    assert.equal(crapHeld({ root: roots.report, gates: 'crapper' }), false);
    assert.equal(crapHeld({ root: roots.none, gates: 'crapper' }), false);
  } finally {
    for (const root of Object.values(roots)) fs.rmSync(root, { recursive: true, force: true });
  }
});

const gate = ({ before = null, after = before, fails = false } = {}) => {
  const calls = [];
  const lines = [];
  let ran = false;
  const sh = (cmd, args) => {
    calls.push([cmd, ...args].join(' '));
    if (cmd === 'git') return 'feat/883-x\n';
    ran = true;
    if (fails) throw new Error('ci/cloud-test.sh exited 1');
    return '';
  };
  const readCache = (file) => {
    assert.equal(file, coverageCache('feat/883-x'));
    return ran ? after : before;
  };
  return { calls, lines, run: () => crapGate({ sh, head: HEAD, log: (l) => lines.push(l), readCache }) };
};

// protects: #883, a merge on a stale coverage record, a second build where the head's own already holds, or a failed build read as none
test('the gate reuses the head\'s own coverage build, else takes one and reads crapper\'s result', () => {
  assert.equal(coverageCache('feat/883-x'), cloudRunCache('feat/883-x').replace(/\.json$/, '.coverage.json'));
  const reused = gate({ before: record() });
  assert.equal(reused.run(), 'run-2');
  assert.deepEqual(reused.calls, ['git branch --show-current']);
  const taken = gate({ before: record({ run: 'run-1', commit: '1234567' }), after: record() });
  assert.equal(taken.run(), 'run-2');
  assert.deepEqual(taken.calls, ['git branch --show-current', `${systemPrefix()}ci/cloud-test.sh --coverage release-queue`]);
  const failedTests = gate({ after: record({ exit: 1 }), fails: true });
  assert.equal(failedTests.run(), 'run-2');
  assert.match(failedTests.lines[0], /ended with an error \(ci\/cloud-test\.sh exited 1\): crapper's own result decides/);
  assert.throws(() => gate({ after: record({}, tool({ failed: true, increases: [{ rule: 'crap-over-30', count: 241, baseline: 240 }] })), fails: true }).run(), /above its baseline in run run-2: crap-over-30 241 > 240: an enforced crapper holds/);
  assert.throws(() => gate({ before: record({ run: 'run-1', commit: '1234567' }), fails: true }).run(), /the coverage build left no record of its own/);
  assert.throws(() => gate({ after: record({}, tool({ state: 'not applicable', reason: 'no coverage on this run' })) }).run(), /crapper not applicable/);
});
