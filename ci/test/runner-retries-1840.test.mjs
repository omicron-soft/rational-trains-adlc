import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { profileOf, readJunit } from '../junit.mjs';
import { summarise, summaryLines } from '../report.mjs';
import { runRow, wrapperRow, RETRIED_COLUMNS } from '../../quality/testRuns.mjs';
import { LATE_GROUPS } from '../../quality/write-test-run.mjs';
import { PENDING_COLUMNS } from '../../quality/check-views/unchanged.mjs';
import { fixtureJournal } from '../../quality/check-views/sqlite.mjs';
import { testsLine } from '../../cloud-reviewer/lib/report-tests.mjs';
import { systemRoot } from '../../lib/system-root.mjs';

const made = [];
after(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});
const tmp = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-1840-'));
  made.push(dir);
  return dir;
};
const kept = (reports, dir = tmp()) => {
  fs.mkdirSync(dir, { recursive: true });
  reports.forEach((xml, i) => fs.writeFileSync(path.join(dir, `000${i + 1}-r${i}.xml`), xml));
  return dir;
};

const GRADLE = `<testsuite name="com.acme.CalcTest" file="src/CalcTest.java">
  <testcase name="flaky()" classname="com.acme.CalcTest"><flakyFailure message="boom"/></testcase>
  <testcase name="rerun()" classname="com.acme.CalcTest"><rerunFailure message="boom"/></testcase>
  <testcase name="steady()" classname="com.acme.CalcTest"/>
  <testcase name="broken()" classname="com.acme.CalcTest"><rerunFailure/><failure message="still"/></testcase>
</testsuite>`;
const PYTEST_REPEAT = `<testsuite name="pytest">
  <testcase classname="t.a" name="test_x" file="t/a.py"><failure/></testcase>
  <testcase classname="t.a" name="test_x" file="t/a.py"/>
  <testcase classname="t.a" name="test_y" file="t/a.py"/>
</testsuite>`;
const CLEAN = '<testsuite name="pytest"><testcase classname="t.a" name="test_y" file="t/a.py"/></testsuite>';
const gradle = profileOf('junit-xml:gradle:build/*.xml');
const pytest = profileOf('junit-xml:pytest:reports/*.xml');

const GREEN = { LINT_STATUS: '0', FORMAT_STATUS: '0', TYPECHECK_STATUS: '0', REVIEWER_STATUS: '0', CI_STATUS: '0', SERVICES_STATUS: '0', RUN_SECONDS: '10', RUN_DIR: 'run-1840', RUN_COMMIT: 'abc' };
const OPTIONS = { changed: null, release: false, typingContext: null };

/** A run's folder: the suite's reports (null for none), each JUnit lane's, summarised as report.mjs does. */
function run({ suite = null, lanes = {}, suiteCommand = 'cmd:pytest --junitxml=reports/r.xml', suiteReport = 'junit-xml:pytest:reports/*.xml' } = {}) {
  const dir = tmp();
  for (const l of ['lint', 'reviewer', 'ci', 'services']) fs.writeFileSync(path.join(dir, `${l}.txt`), '');
  if (suite) kept(suite, path.join(dir, 'junit/suite'));
  const declared = Object.entries(lanes).map(([name, { dialect, reports }]) => {
    kept(reports, path.join(dir, `junit/lane-${name}`));
    fs.writeFileSync(path.join(dir, `lane-${name}.status`), '0\n');
    return { name, command: `${dialect} test`, report: { format: 'junit-xml', dialect, path: 'build/*.xml' } };
  });
  const env = { ...GREEN, SUITE_COMMAND: suiteCommand, SUITE_REPORT: suiteReport, VITEST_STATUS: '0' };
  if (declared.length) {
    fs.writeFileSync(path.join(dir, 'lanes.json'), JSON.stringify(declared));
    env.PRODUCT_LANES = path.join(dir, 'lanes.json');
  }
  return summarise(dir, env, { ...OPTIONS, baselineDir: tmp() });
}
const retriedLines = (s) => summaryLines(s).filter((l) => l.includes('RETRIED'));

// protects: [1840-193be2] a flake the product's runner retried passes without a trace in the run's lines
test('[1840-193be2] a flakyFailure, a rerunFailure or a repeated pytest case is a RETRIED line naming file and test; none without reruns', () => {
  const g = readJunit(kept([GRADLE]), gradle);
  assert.deepEqual([g.retried, g.retriedCases], [2, [{ file: 'src/CalcTest.java', name: 'flaky()' }, { file: 'src/CalcTest.java', name: 'rerun()' }]], 'a case that failed its last attempt is a failure, not a retried pass');
  const p = readJunit(kept([PYTEST_REPEAT]), pytest);
  assert.deepEqual([p.retried, p.retriedCases], [1, [{ file: 't/a.py', name: 'test_x' }]]);

  const suite = run({ suite: [PYTEST_REPEAT] });
  assert.deepEqual(retriedLines(suite), ['   RETRIED 1 test passed only on a rerun: t/a.py > test_x']);
  assert.equal(suite.verdict, 'PASSED');
  const clean = run({ suite: [CLEAN] });
  assert.deepEqual(retriedLines(clean), []);
  assert.equal(clean.retried, 0, 'a measured run with no reruns is 0');

  const many = `<testsuite name="pytest">${Array.from({ length: 12 }, (_, i) => `<testcase classname="t.b" name="t${i}" file="t/b.py"><failure/></testcase><testcase classname="t.b" name="t${i}" file="t/b.py"/>`).join('')}</testsuite>`;
  const [line] = retriedLines(run({ suite: [many] }));
  assert.match(line, /^ {3}RETRIED 12 tests passed only on a rerun: t\/b\.py > t0, .*t\/b\.py > t9, … and 2 more$/);
  assert.equal(line.split(' > ').length - 1, 10, 'ten named at most');
});

// protects: [1840-193be2] a product lane's retries lost because only the main suite's were read (the grill, G6)
test('[1840-193be2] a lane-only product and a main suite beside a retried lane print each lane by name and sum every count', () => {
  const laneOnly = run({ suiteCommand: 'none', suiteReport: '', lanes: { jvm: { dialect: 'gradle', reports: [GRADLE] } } });
  assert.deepEqual(retriedLines(laneOnly), ['   RETRIED 2 tests in lane jvm passed only on a rerun: src/CalcTest.java > flaky(), src/CalcTest.java > rerun()']);
  assert.equal(laneOnly.retried, 2);
  assert.equal(laneOnly.productLanes[0].junit.retried, 2);

  const both = run({ suite: [PYTEST_REPEAT], lanes: { jvm: { dialect: 'gradle', reports: [GRADLE] }, web: { dialect: 'jest-junit', reports: ['<testsuite name="w"><testcase classname="w" name="w" file="w.test.js"/></testsuite>'] } } });
  assert.deepEqual(retriedLines(both).map((l) => l.split(':')[0]), ['   RETRIED 1 test passed only on a rerun', '   RETRIED 2 tests in lane jvm passed only on a rerun']);
  assert.equal(both.retried, 3, 'the suite and every measured lane summed');
  assert.equal(both.productLanes[1].junit.retried, null, 'jest-junit writes no rerun: unknown, never 0');
  assert.equal(runRow(both, { runId: 'run-1840' }).tests_retried, 3);
});

// protects: [1840-3d8f4a] the retried count missing from the journal, or a run that measured nothing written as 0
test('[1840-3d8f4a] test_runs.tests_retried holds the count or null, and test_runs_latest serves it in both views', () => {
  assert.equal(runRow(run({ suite: [PYTEST_REPEAT] }), { runId: 'r' }).tests_retried, 1);
  assert.equal(runRow(run({ suite: [CLEAN] }), { runId: 'r' }).tests_retried, 0);
  const vitest = run({ suiteCommand: 'test', suiteReport: 'vitest-json' });
  assert.equal(vitest.retried, undefined);
  assert.equal(runRow(vitest, { runId: 'r' }).tests_retried, null, 'a Vitest suite measures no reruns');
  assert.equal(runRow(run({ suite: ['<testsuite><testcase name="a"></testsuite>'] }), { runId: 'r' }).tests_retried, null, 'an unreadable report measured nothing');
  assert.equal(wrapperRow({ run: 'r', exit: 0, verdict: 'PASSED', retried: 4 }).tests_retried, 4);

  const schema = JSON.parse(fs.readFileSync(path.join(systemRoot(), 'quality/schema/test_runs.json'), 'utf8')).find((f) => f.name === 'tests_retried');
  assert.deepEqual([schema.type, schema.mode], ['INT64', 'NULLABLE']);
  assert.ok(LATE_GROUPS.includes(RETRIED_COLUMNS));
  assert.ok(PENDING_COLUMNS.some((e) => e.columns === RETRIED_COLUMNS && e.tables.includes('test_runs')));
  const bigQuery = fs.readFileSync(path.join(systemRoot(), 'quality/views/test_runs_latest.sql'), 'utf8');
  assert.match(bigQuery, /ARRAY_AGG\(tests_retried IGNORE NULLS ORDER BY recorded_at DESC LIMIT 1\)\[SAFE_OFFSET\(0\)\] AS tests_retried,/);

  const at = (t) => `2026-11-30T10:0${t}:00Z`;
  const db = fixtureJournal({
    rows: {
      test_runs: [
        { run_id: 'run-a', recorded_at: at(1), source: 'build', verdict: 'PASSED', from_summary: true, tests_retried: 3 },
        { run_id: 'run-a', recorded_at: at(2), source: 'wrapper', verdict: 'PASSED', from_summary: true, tests_retried: null },
        { run_id: 'run-b', recorded_at: at(1), source: 'build', verdict: 'PASSED', from_summary: true },
      ],
    },
  });
  try {
    const rows = db.query('SELECT run_id, tests_retried FROM `{{project}}.{{dataset}}.test_runs_latest` ORDER BY run_id');
    assert.deepEqual(rows.map((r) => [r.run_id, r.tests_retried == null ? null : Number(r.tests_retried)]), [['run-a', 3], ['run-b', null]]);
  } finally {
    db.close();
  }
});

// protects: [1840-0a1b1c] the car report silent about a flake the runner retried
test('[1840-0a1b1c] the car report\'s test line shows the retried count above 0, and nothing at 0 or unknown', () => {
  const tests = { verdict: 'PASSED', tests: { passed: 9, total: 9 }, files: { failed: 0, total: 3 }, seconds: 10, wallSeconds: 20, head: 'a'.repeat(40), report: 'file:///r.html' };
  const line = (t) => testsLine({ tests: t, stale: null, head: 'a'.repeat(40), source: null });
  assert.match(line({ ...tests, retried: 2 }), /· 9\/9 tests, 2 retried · 0 of 3 files failed/);
  for (const retried of [0, null, undefined]) assert.match(line({ ...tests, retried }), /· 9\/9 tests · 0 of 3 files failed/);
});
