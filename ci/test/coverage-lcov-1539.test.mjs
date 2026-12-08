// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { coverageByDir, coverageTotals, dirOf, readCoverage } from '../coverage.mjs';
import { lcovSummary, mergeLcov } from '../lcov.mjs';
import { renderReport, summarise } from '../report.mjs';
import { coverageRows, runRow } from '../../quality/testRuns.mjs';
import { rowsFor } from '../../quality/write-test-run.mjs';
import { fixtureJournal } from '../../quality/check-views/sqlite.mjs';
import { REPO } from '../../lib/test-names.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const LANES = ['system-ci.lcov', 'system-reviewer.lcov'].map((f) => path.join(here, 'fixtures/coverage-lcov', f));
const TEXTS = LANES.map((f) => fs.readFileSync(f, 'utf8'));
const MEASURED = ['ci/b.mjs', 'lib/a.mjs', 'lib/never.mjs'];
const made = [];
after(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});

/** A report folder as run-tests.sh leaves a coverage build of system lanes: their LCOV in coverage/, no Vitest. */
function reportDir({ lanes = LANES, vitestSummary = null } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cov-1539-'));
  made.push(dir);
  fs.mkdirSync(path.join(dir, 'coverage'));
  for (const f of lanes) fs.copyFileSync(f, path.join(dir, 'coverage', path.basename(f)));
  if (vitestSummary) fs.copyFileSync(vitestSummary, path.join(dir, 'coverage', 'coverage-summary.json'));
  return dir;
}
const ENV = { LINT_STATUS: '0', VITEST_STATUS: '0', REVIEWER_STATUS: '0', CI_STATUS: '0', RUN_DIR: 'run-1539', VITEST_COVERAGE: '1' };

// protects: a line one lane hit and another did not counted twice or uncovered, or the figure moved by the lanes' order (#981)
test('#1539 two lanes of one file merge to one record: a line hit in either is covered once and counted once, in either order', () => {
  const s = lcovSummary(TEXTS, new Set(MEASURED));
  assert.deepEqual(s['lib/a.mjs'].lines, { covered: 3, total: 4 });
  assert.deepEqual(s.total.lines, { covered: 4, total: 6 });
  assert.deepEqual(lcovSummary([...TEXTS].reverse(), new Set(MEASURED)), s);
  assert.equal(s['node_modules/x/index.js'], undefined, 'a file outside the measured scope is in no figure');
});

// protects: an untaken `-` block counted as uncovered, or a block at 0 counted as covered
test('#1539 branches: a `-` count is not counted, one at 0 counts as not covered', () => {
  const s = lcovSummary(TEXTS, new Set(MEASURED));
  assert.deepEqual(s['lib/a.mjs'].branches, { covered: 1, total: 2 });
  assert.deepEqual(lcovSummary(['SF:a.mjs\nBRDA:1,0,0,-\nBRDA:1,0,1,0\nend_of_record\n'], new Set(['a.mjs'])).total.branches, { covered: 0, total: 1 });
});

// protects: [1833-8bb040] a v8 block's `-` read as 0, so a branch nothing measured counts as uncovered
test('#1833 a v8 block branch at `-` stays unknown through the merge, unless another record measures it', () => {
  const v8 = (count) => `SF:a.mjs\nBRDA:1,0:50,0:50,1\nBRDA:2,0:50,10:20,${count}\nend_of_record\n`;
  const alone = lcovSummary([v8('-')], new Set(['a.mjs']));
  assert.deepEqual(alone.total.branches, { covered: 1, total: 1 });
  assert.match(mergeLcov([v8('-')], new Set(['a.mjs'])).text, /^BRDA:2,0:50,10:20,-$/m);
  assert.match(mergeLcov([v8('-'), v8('3')], new Set(['a.mjs'])).text, /^BRDA:2,0:50,10:20,3$/m);
  assert.deepEqual(lcovSummary([v8('-'), v8('0')], new Set(['a.mjs'])).total.branches, { covered: 1, total: 2 });
});

// protects: a measured file no lane loaded counted as covered or as uncovered, so the per cent says nothing of the loaded files
test('#1539 a measured file no LCOV names is not loaded, and in neither the covered nor the total lines', () => {
  const s = lcovSummary(TEXTS, new Set(MEASURED));
  assert.deepEqual([s.lcov, s['lib/never.mjs']], [{ files: 2, not_loaded: ['lib/never.mjs'] }, undefined]);
  const read = readCoverage(reportDir(), { measured: () => MEASURED, appDir: '.' });
  assert.deepEqual(read.lcov, { lanes: ['ci', 'reviewer'], files: 2, not_loaded: ['lib/never.mjs'] });
});

// protects: a Vitest product's recorded figures changed by its LCOV, or by lanes beside it
test("#1539 Vitest's summary is read as it is, LCOV beside it or not", () => {
  const fixture = path.join(here, 'fixtures/coverage-summary-small.json');
  const want = JSON.parse(fs.readFileSync(fixture, 'utf8'));
  assert.deepEqual(readCoverage(reportDir({ lanes: [], vitestSummary: fixture })), want);
  assert.deepEqual(readCoverage(reportDir({ vitestSummary: fixture }), { measured: () => MEASURED, appDir: '.' }), want);
  assert.equal(readCoverage(reportDir(), {}), null, 'no measured files given: no summary from LCOV');
  assert.equal(readCoverage(reportDir({ lanes: [] }), { measured: () => MEASURED, appDir: '.' }), null, 'no LCOV: coverage was not taken');
});

// protects: a nested app's LCOV files all grouped under its first folder, or a cut lane file stopping the report and the journal write
test('#1539 a nested app groups by its own folders, and an LCOV it cannot read is coverage not taken', () => {
  assert.deepEqual(['apps/web/src/lib/math.mjs', 'apps/web/src/pages/orders/view.mjs', '/app/apps/web/src/ui/B.tsx'].map((f) => dirOf(f, 'apps/web')), ['lib', 'pages/orders', 'ui']);
  assert.equal(dirOf('lib/a.mjs', '.'), 'lib');
  const dir = reportDir();
  fs.appendFileSync(path.join(dir, 'coverage', 'system-ci.lcov'), 'SF:lib/a.mjs\nBRDA:12,0,\n');
  assert.equal(readCoverage(dir, { measured: () => MEASURED, appDir: '.' }), null);
  assert.equal(summarise(dir, ENV, { measured: () => MEASURED }).coverage, null);
});

// protects: statements and functions recorded as 0% where the LCOV carries none
test('#1539 statements and functions are null from LCOV, never 0, in the totals and every directory', () => {
  const s = lcovSummary(TEXTS, new Set(MEASURED));
  const totals = coverageTotals(s);
  assert.deepEqual([totals.lines.pct, totals.branches.pct, totals.statements, totals.functions], [66.67, 50, { pct: null, covered: null, total: null }, { pct: null, covered: null, total: null }]);
  assert.deepEqual(coverageByDir(s).map((d) => [d.dir, d.files, d.lines.pct, d.statements.pct, d.statements.total, d.functions.covered]), [['ci', 1, 50, null, null, null], ['lib', 1, 75, null, null, null]]);
});

// protects: an LCOV-only coverage build writing no figure to test_runs, an `(all)` row into coverage_dirs, or the report not saying its source
test('#1539 the journal rows and the report of an LCOV-only coverage build', () => {
  const dir = reportDir();
  const s = summarise(dir, ENV, { measured: () => MEASURED });
  assert.deepEqual([s.coverage.lines.pct, s.coverage.branches.pct, s.coverage.statements.pct, s.coverageSource], [66.67, 50, null, { lanes: ['ci', 'reviewer'], files: 2, not_loaded: 1 }]);
  const html = renderReport(s);
  assert.match(html, /From the system lanes(?:'|&#39;) LCOV \(2 lanes, 2 files, 1 not loaded\): each per cent is of the measured files a lane loaded/);
  assert.match(html, /lib\/never\.mjs/);
  assert.match(html, /statements · not in LCOV/);
  const row = runRow({ ...s, run: 'run-1539' }, { runId: 'run-1539' });
  assert.deepEqual([row.coverage_lines_pct, row.coverage_branches_pct, row.coverage_statements_pct, row.coverage_functions_pct], [66.67, 50, null, null]);

  const { coverageNotLoaded: _names, coverageDirs: _dirs, ...short } = s;
  fs.writeFileSync(path.join(dir, 'summary.json'), JSON.stringify({ ...short, run: '2026-11-25T03-00-00Z_main_abcdef12_cov', commit: 'abcdef12' }));
  const rows = rowsFor({ report: dir, recordedAt: '2026-11-25T03:30:00Z' }, { measured: () => MEASURED });
  assert.deepEqual(rows.coverage.map((r) => [r.dir, r.lines_pct, r.branches_pct, r.statements_pct, r.functions_covered]), [['ci', 50, null, null, null], ['lib', 75, 50, null, null]]);
  assert.deepEqual([rows.runs[0].coverage_lines_pct, rows.runs[0].coverage_branches_pct], [66.67, 50]);
  assert.deepEqual(coverageRows(null, { runId: 'x' }), []);
});

// protects: v_coverage_trend reading a build's whole-repository figure twice, or not at all, once its directories are in coverage_dirs
test('#1539 v_coverage_trend has exactly one `(all)` row per measured full build', () => {
  const dir = reportDir();
  const s = summarise(dir, ENV, { measured: () => MEASURED });
  const runs = ['2026-11-24T03-00-00Z_main_aaaaaaa1_cov', '2026-11-25T03-00-00Z_main_aaaaaaa2_cov'];
  const at = (run) => `${run.slice(0, 10)}T${run.slice(11, 19).replaceAll('-', ':')}Z`;
  const test_runs = runs.map((run) => ({ ...runRow({ ...s, run }, { runId: run, recordedAt: at(run) }), started_at: at(run), recorded_at: at(run), source: 'fixture', from_summary: true }));
  const coverage_dirs = runs.flatMap((run) => coverageRows(readCoverage(dir, { measured: () => MEASURED, appDir: '.' }), { runId: run }, { recordedAt: at(run), source: 'fixture' }).map((r) => ({ ...r, started_at: at(run) })));
  const affected = { ...test_runs[0], run_id: '2026-11-25T04-00-00Z_feat_aaaaaaa3_cov', started_at: '2026-11-25T04:00:00Z', scope: 'affected' };
  const fx = fixtureJournal({ rows: Object.fromEntries(Object.entries({ test_runs: [...test_runs, affected], coverage_dirs }).map(([t, list]) => [t, list.map((r) => ({ ...r, repo: REPO }))])) });
  const all = fx.query("SELECT run_id, lines_pct, branches_pct, statements_pct FROM v_coverage_trend WHERE dir = '(all)' ORDER BY run_id");
  assert.deepEqual(all.map((r) => [r.run_id, Number(r.lines_pct), Number(r.branches_pct), r.statements_pct]), runs.map((run) => [run, 66.67, 50, null]));
  assert.equal(Number(fx.query('SELECT COUNT(*) AS n FROM v_coverage_trend').at(0).n), 6, 'two builds: one (all) row and two directories each');
  assert.ok(coverage_dirs.every((r) => r.dir !== '(all)'), "BigQuery's view takes `(all)` from test_runs alone, as the twin does");
  fx.close();
});
