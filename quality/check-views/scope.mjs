// Health figures count full runs only (a run with no scope ran in full); process figures count every paid run.
// The affected runs are worse than any full run in every health figure, so a health view that counted them shows.
import { fixtureSql } from './unchanged.mjs';
import { SCORECARD_CASE, scorecardDiff, scorecardRow, scorecardSql, scorecardWant } from './scorecard.mjs';

export const SCOPE_VIEWS = Object.freeze({
  full: ['v_tests_trend', 'v_slowest_files', 'test_files_flaky', 'v_flaky_files', 'v_coverage_trend'],
  every: ['test_runs_latest', 'test_files_latest', 'test_runs_cars', 'v_cars', 'v_trains', 'v_car_stages', 'v_compute_costs', 'v_costs', 'v_cost_per_car', 'v_rt_versions'],
  both: ['v_train_scorecard'],
});

/** [its figure over all its rows, how much the affected runs add to it] */
export const SCOPE_COUNTS = Object.freeze({
  test_runs_latest: ['COUNT(*)', 3],
  test_files_latest: ['COUNT(*)', 2],
  test_runs_cars: ['COUNT(*)', 3],
  v_cars: ['SUM(test_runs)', 2],
  v_trains: ['SUM(test_runs)', 2],
  v_car_stages: ["SUM(IF(stage = 'tests', spans, 0))", 2],
  v_compute_costs: ["SUM(IF(grain = 'train', runs, 0))", 3],
  v_costs: ["SUM(IF(source = 'test_runs', cost_usd, 0))", 1],
  v_cost_per_car: ['SUM(test_cost_usd)', 1],
  v_rt_versions: ['SUM(test_runs)', 2],
});

// Yesterday: v_slowest_files reads the last 14 days.
const DAY = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
const T = (/** @type {string} */ hm) => `${DAY}T${hm}:00Z`;
const run = (id, hm, o = {}) => ({ run_id: id, recorded_at: T(hm), started_at: T(hm), source: 'build', from_summary: true, branch: 'feat/9911-car', commit: 'c1', pr: 9901, verdict: 'PASSED', tests_total: 500, tests_failed: 0, vitest_seconds: 150, run_seconds: 200, wall_seconds: 285, lint_errors: 0, lint_warnings: 4, cost_usd: 0.34, ...o });
const nightly = (id, hm, lines, o = {}) => run(id, hm, { pr: null, branch: 'main', label: 'coverage-daily', coverage_build: true, coverage_lines_pct: lines, cost_usd: null, ...o });
const file = (id, hm, path, status, seconds) => ({ run_id: id, path, recorded_at: T(hm), started_at: T(hm), commit: 'c1', status, seconds, tests: 3 });
const dir = (id, hm, lines) => ({ run_id: id, dir: 'src', recorded_at: T(hm), started_at: T(hm), files: 9, lines_pct: lines });
const affected = { scope: 'affected', files_selected: 1, tests_total: 900, vitest_seconds: 999, run_seconds: 999, wall_seconds: 999, lint_warnings: 99, cost_usd: 0.5 };

export const SCOPE_BASE = Object.freeze({
  cars: [{ pr: 9901, recorded_at: T('08:00'), car_issue: 9911, train_issue: 9900, state: 'MERGED', branch: 'feat/9911-car', opened_at: T('08:00'), merged_at: T('13:00'), rt_version: '0.3.0' }],
  car_events: [{ event_id: '9901:opened', recorded_at: T('08:00'), ts: T('08:00'), stage: 'opened', pr: 9901, rt_version: '0.3.0' }],
  test_runs: [run('f0', '09:00'), run('f1', '10:00', { scope: 'full', verdict: 'FAILED', tests_total: 501, tests_failed: 1, vitest_seconds: 160 }), nightly('cf', '01:00', 80)],
  test_files: [file('f0', '09:00', 'a.test.js', 'passed', 3), file('f0', '09:00', 'b.test.js', 'passed', 2), file('f1', '10:00', 'a.test.js', 'failed', 4)],
  coverage_dirs: [dir('cf', '01:00', 80)],
});

export const SCOPE_WITH_AFFECTED = Object.freeze({
  ...SCOPE_BASE,
  test_runs: [...SCOPE_BASE.test_runs, run('a1', '11:00', affected), run('a2', '12:00', { ...affected, verdict: 'FAILED', tests_failed: 9 }), nightly('ac', '02:00', 10, { scope: 'affected' })],
  test_files: [...SCOPE_BASE.test_files, file('a1', '11:00', 'a.test.js', 'passed', 99), file('a2', '12:00', 'b.test.js', 'failed', 99)],
  coverage_dirs: [...SCOPE_BASE.coverage_dirs, dir('ac', '02:00', 10)],
});

export const SCORECARD_SCOPE_CASE = Object.freeze({
  ...SCORECARD_CASE,
  runs: [
    ...SCORECARD_CASE.runs.map((r) => (r.run_id === 'r-9504-queue' ? { ...r, scope: 'affected' } : r)),
    { ...SCORECARD_CASE.runs.find((r) => r.run_id === 'c-9502'), run_id: 'c-9502-affected', started_at: '2026-09-03T18:45:00Z', coverage_lines_pct: 97, coverage_branches_pct: 97, scope: 'affected' },
  ],
});

export function scopeSql(sql, view, rows) {
  const select = view in SCOPE_COUNTS ? `SELECT ${SCOPE_COUNTS[view][0]} AS n FROM fresh` : 'SELECT TO_JSON_STRING(t) AS j FROM fresh AS t ORDER BY j';
  return `${fixtureSql(view, sql, rows)}\n${select}`;
}

/**
 * @param {{ sql: Record<string, string>, run: (q: string) => Promise<Record<string, any>[]>, say: (ok: boolean, line: string) => void }} o
 */
export async function checkTestScope({ sql, run: send, say }) {
  const both = async (/** @type {string} */ view) => Promise.all([SCOPE_BASE, SCOPE_WITH_AFFECTED].map((rows) => send(scopeSql(sql, view, rows))));
  for (const view of SCOPE_VIEWS.full) {
    try {
      const [before, after] = (await both(view)).map((rows) => rows.map((r) => String(r.j)));
      const ok = before.length > 0 && JSON.stringify(before) === JSON.stringify(after);
      say(ok, `${view} on fixtures, affected runs added: ${ok ? `its ${before.length} row(s) as before: the suite's health counts full runs only` : `${JSON.stringify(before)} became ${JSON.stringify(after)}`}`);
    } catch (error) {
      say(false, `${view} on fixtures, affected runs added: ${error.message}`);
    }
  }
  for (const [view, [, want]] of Object.entries(SCOPE_COUNTS)) {
    try {
      const [before, after] = (await both(view)).map(([r]) => Number(r?.n ?? 0));
      const added = Math.round((after - before) * 1e4) / 1e4;
      say(added === want, `${view} on fixtures, affected runs added: ${added === want ? `counts them (${before} + ${want}): the process counts every run` : `${before} became ${after}, want + ${want}`}`);
    } catch (error) {
      say(false, `${view} on fixtures, affected runs added: ${error.message}`);
    }
  }
  try {
    const diff = scorecardDiff((await send(scorecardSql(sql.v_train_scorecard, SCORECARD_SCOPE_CASE))).map(scorecardRow), scorecardWant());
    say(diff.length === 0, `scorecard on fixtures, affected runs added: ${diff.length ? diff.slice(0, 12).join('; ') : "an affected coverage build is never a train's coverage; an affected queue run is still its train's run"}`);
  } catch (error) {
    say(false, `scorecard on fixtures, affected runs added: ${error.message}`);
  }
}
