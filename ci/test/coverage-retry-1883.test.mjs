import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { summarise, summaryLines } from '../report.mjs';
import VitestRetries, { retriedTests, writeRetries } from '../vitest-retries.mjs';
import { runRow } from '../../quality/testRuns.mjs';

const RUN_TESTS = fs.readFileSync(new URL('../run-tests.sh', import.meta.url), 'utf8');
const made = [];
after(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});
const tmp = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-1883-'));
  made.push(dir);
  return dir;
};

/** The runner's lines from the coverage block's opening through vitest_args, which must both be there. */
function argsBlock() {
  const start = RUN_TESTS.indexOf('coverage=()\n');
  const end = RUN_TESTS.indexOf('\n', RUN_TESTS.indexOf('vitest_args=(', start));
  assert.ok(start > 0 && end > start, 'run-tests.sh keeps its coverage block before vitest_args');
  return RUN_TESTS.slice(start, end);
}

function vitestArgs(coverage) {
  const dir = tmp();
  const body = `set -uo pipefail\nsrc=${JSON.stringify(dir)}\nws=/ws\nrt=rational-trains\nworkers=4\n${argsBlock()}\nprintf '%s\\n' "\${vitest_args[@]}"\necho "ENV=$VITEST_RETRIES"\n`;
  const out = spawnSync('bash', ['-c', body], { encoding: 'utf8', env: { PATH: process.env.PATH, VITEST_COVERAGE: coverage } });
  assert.equal(out.status, 0, out.stderr);
  return out.stdout.replaceAll(dir, 'ROOT').trim().split('\n');
}

// protects: [1883-870dcc] a coverage build's own-budget tests timing out with no rerun, or a merge-gating run retrying
test('[1883-870dcc] a coverage build runs vitest with --retry=1 and the retries reporter; a run without coverage retries nothing', () => {
  const covered = vitestArgs('1');
  assert.ok(covered.includes('--retry=1'));
  assert.ok(covered.includes('--testTimeout=15000'));
  const plain = vitestArgs('0');
  assert.ok(!plain.some((a) => a.startsWith('--retry')), plain.join(' '));
  assert.ok(!plain.some((a) => a.startsWith('--coverage')));
  for (const args of [covered, plain]) {
    assert.ok(args.includes('--reporter=/ws/rational-trains/ci/vitest-retries.mjs'));
    assert.ok(args.includes('--outputFile.json=ROOT/report/vitest.json'));
    assert.equal(args.at(-1), 'ENV=ROOT/report/vitest-retries.json');
  }
});

const GREEN = { LINT_STATUS: '0', FORMAT_STATUS: '0', TYPECHECK_STATUS: '0', REVIEWER_STATUS: '0', CI_STATUS: '0', SERVICES_STATUS: '0', RUN_SECONDS: '10', RUN_DIR: 'run-1883', RUN_COMMIT: 'abc', SUITE_COMMAND: 'test', SUITE_REPORT: 'vitest-json' };
const OPTIONS = { changed: null, release: false, typingContext: null };
const test_ = (name, state, retryCount, errors = []) => ({ type: 'test', name, result: { state, retryCount, errors } });
const FILE = (tests) => ({ type: 'suite', filepath: 'src/a.test.jsx', name: 'src/a.test.jsx', tasks: [{ type: 'suite', name: 'Valuables', tasks: tests }] });

/** A Vitest run's folder: vitest.json from the assertions, vitest-retries.json from the reporter over `files`. */
function vitestRun(assertions, files, status = '0') {
  const dir = tmp();
  for (const l of ['lint', 'reviewer', 'ci', 'services']) fs.writeFileSync(path.join(dir, `${l}.txt`), '');
  const failed = assertions.filter((a) => a.status === 'failed').length;
  const report = { numTotalTests: assertions.length, numPassedTests: assertions.length - failed, numFailedTests: failed, startTime: 1, testResults: [{ name: 'src/a.test.jsx', status: failed ? 'failed' : 'passed', startTime: 1, endTime: 2, assertionResults: assertions }] };
  fs.writeFileSync(path.join(dir, 'vitest.json'), JSON.stringify(report));
  if (files) writeRetries(files, path.join(dir, 'vitest-retries.json'));
  return summarise(dir, { ...GREEN, VITEST_STATUS: status }, { ...OPTIONS, baselineDir: tmp() });
}
const retried = (s) => summaryLines(s).filter((l) => l.includes('RETRIED'));

test('the reporter reads Vitest 1-3 files (onFinished) and Vitest 3-4 modules (onTestRunEnd) alike, and writes nothing unasked', () => {
  const file = FILE([test_('rerun', 'pass', 1), test_('steady', 'pass', 0), test_('broken', 'fail', 1)]);
  const want = [
    { file: 'src/a.test.jsx', name: 'Valuables rerun', retries: 1, state: 'passed' },
    { file: 'src/a.test.jsx', name: 'Valuables broken', retries: 1, state: 'failed' },
  ];
  assert.deepEqual(retriedTests([file]), want);
  const dir = tmp();
  const target = path.join(dir, 'r.json');
  const before = process.env.VITEST_RETRIES;
  process.env.VITEST_RETRIES = target;
  try {
    new VitestRetries().onFinished([file]);
    assert.deepEqual(JSON.parse(fs.readFileSync(target, 'utf8')).tests, want);
    fs.rmSync(target);
    new VitestRetries().onTestRunEnd([{ task: file }]);
    assert.deepEqual(JSON.parse(fs.readFileSync(target, 'utf8')).tests, want);
  } finally {
    if (before === undefined) delete process.env.VITEST_RETRIES;
    else process.env.VITEST_RETRIES = before;
  }
  writeRetries([file], '');
  assert.deepEqual(fs.readdirSync(dir), ['r.json']);
});

// protects: [1883-156ba6] a coverage build's rerun pass hidden from the run's lines and the journal
test('[1883-156ba6] a Vitest test that passed only on its rerun leaves the run PASSED, named on the RETRIED line and counted once', () => {
  const s = vitestRun(
    [
      { fullName: 'Valuables rerun', title: 'rerun', status: 'passed', failureMessages: [] },
      { fullName: 'Valuables steady', title: 'steady', status: 'passed', failureMessages: [] },
    ],
    [FILE([test_('rerun', 'pass', 1), test_('steady', 'pass', 0)])],
  );
  assert.equal(s.verdict, 'PASSED');
  assert.deepEqual(retried(s), ['   RETRIED 1 test passed only on a rerun: src/a.test.jsx > Valuables rerun']);
  assert.equal(s.retried, 1);
  assert.equal(runRow(s, { runId: 'r' }).tests_retried, 1);

  const clean = vitestRun([{ fullName: 'Valuables steady', title: 'steady', status: 'passed', failureMessages: [] }], [FILE([test_('steady', 'pass', 0)])]);
  assert.deepEqual([retried(clean), clean.retried], [[], 0], 'a measured run with no reruns is 0');
  const unmeasured = vitestRun([{ fullName: 'Valuables steady', title: 'steady', status: 'passed', failureMessages: [] }], null);
  assert.equal(runRow(unmeasured, { runId: 'r' }).tests_retried, null, 'no reporter file measured nothing');

  const each = vitestRun(
    [
      { fullName: 'Valuables rejects', title: 'rejects', status: 'passed', failureMessages: [] },
      { fullName: 'Valuables rejects', title: 'rejects', status: 'failed', failureMessages: ['Error: x'] },
    ],
    [FILE([test_('rejects', 'pass', 1), test_('rejects', 'fail', 1)])],
    '1',
  );
  assert.deepEqual([each.vitest.retries.passed, each.vitest.retries.failed, each.retried], [1, 1, 2], 'two same-named test.each cases are two tests (C1)');
});

// protects: [1883-a020bc] a test failing on both attempts passing the run, or reported once per attempt
test('[1883-a020bc] a Vitest test that failed on both attempts fails the run once; one attempt with two errors is no retry', () => {
  const s = vitestRun(
    [
      { fullName: 'Valuables broken', title: 'broken', status: 'failed', failureMessages: ['Error: Test timed out in 20000ms.', 'Error: Test timed out in 20000ms.'] },
      { fullName: 'Valuables twice', title: 'twice', status: 'failed', failureMessages: ['Error: first', 'Error: second'] },
    ],
    [FILE([test_('broken', 'fail', 1, [{}, {}]), test_('twice', 'fail', 0, [{}, {}])])],
    '1',
  );
  assert.equal(s.verdict, 'FAILED');
  assert.ok(s.failedGates.includes('tests'), s.failedGates.join(', '));
  assert.deepEqual(s.failures.map((f) => f.name), ['Valuables broken', 'Valuables twice']);
  assert.deepEqual(summaryLines(s).filter((l) => l.startsWith('   FAIL ')).length, 2);
  assert.deepEqual(retried(s), ['   RETRIED 1 test failed on every attempt: src/a.test.jsx > Valuables broken']);
  assert.equal(s.retried, 1, 'the retried failure is counted, the single attempt with two errors is not');
  assert.deepEqual([s.vitest.retries.passed, s.vitest.retries.failed], [0, 1]);
});
