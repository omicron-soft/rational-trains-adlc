import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { config } from '../../lib/config.mjs';
import { SCORECARD_CASE, SCORECARD_RELEASED_CASE, SCORECARD_STATES_CASE, SCORECARD_STATES_WANT, SCORECARD_TYPES, scorecardReleasedWant, scorecardRow, scorecardWant } from '../../quality/check-views/scorecard.mjs';
import { fixtureJournal } from '../../quality/check-views/sqlite.mjs';

const REPO = config().repo;
const RECORDED = '2026-11-01T00:00:00Z';
const epoch = (iso) => (iso == null ? null : Date.parse(iso) / 1000);
const typed = (rows, types) => (rows ?? []).map((r) => ({ repo: REPO, ...Object.fromEntries(Object.entries(r).map(([k, v]) => [k, types[k] === 'TIMESTAMP' ? epoch(v) : v])) }));
const FIVE_MINUTES = 5 * 60 * 1000;
const spanOf = ({ from, to }) => Array.from({ length: (Date.parse(to) - Date.parse(from)) / FIVE_MINUTES + 1 }, (_, i) => ({ recorded_at: new Date(Date.parse(from) + i * FIVE_MINUTES).toISOString(), target: 'app' }));

function runsJournal(c) {
  const t = SCORECARD_TYPES;
  const probes = [...(c.probes ?? []), ...(c.probeSpans ?? []).flatMap(spanOf)];
  return fixtureJournal({
    rows: {
      test_runs: c.runs.map(({ car_pr, ...r }) => ({ ...r, pr: car_pr, recorded_at: r.started_at, source: 'fixture', from_summary: true })),
      static_findings: (c.static ?? []).map((s) => ({ ...s, recorded_at: RECORDED, source: 'fixture' })),
      probe_runs: probes.map((p) => ({ ...p, ok: true, latency_ms: 100 })),
    },
    asRows: {
      v_trains: typed(c.trains, t.trains),
      v_cars: typed(c.cars, t.cars),
      ...(c.sizes ? { v_pr_size: typed(c.sizes, t.sizes) } : {}),
      ...(c.incidents ? { v_incidents: typed(c.incidents, t.incidents) } : {}),
    },
  });
}

// Each figure's tool, and 0 where the figure reads a missing count as none found.
const BY_TOOL = {
  eslint: { eslint_findings: 0, eslint_reported: 0, eslint_rules_held: null, sonarjs_findings: 0, complexity_max: null, cognitive_max: null, cognitive_p90: null },
  max_lines: { files_over_800_lines: 0 },
  jscpd: { duplicated_lines: 0, duplication_pct: null },
  knip: { unused_exports: 0 },
  depcruise: { cycle_imports: 0 },
  osv: { osv_critical: 0, osv_high: 0 },
  semgrep: { semgrep_findings: null, semgrep_error: 0, semgrep_warning: 0, semgrep_info: 0 },
  deps: { dependabot_open: null, outdated_major: null },
};
const gateOf = (tool) => (tool === 'max_lines' ? 'if(s.rt_max_lines_applies, s.rt_max_lines_ok, s.eslint_ok)' : `s.${tool}_ok`);
const STATIC_FIGURES = Object.entries(BY_TOOL).flatMap(([tool, figures]) =>
  Object.entries(figures).map(([name, none]) => `if(${gateOf(tool)}, ${none == null ? `s.${name}` : `IFNULL(s.${name}, ${none})`}, NULL) AS ${name}`),
);
const RUN_COLUMNS = ['static_tools', 'static_tools_not_run', 'static_tools_not_run_names', 'static_run_id', 'static_run_of', 'type_checked_pct', 'coverage_run_id', 'coverage_lines_pct', 'coverage_branches_pct', 'coverage_changed_lines_pct', 'coverage_changed_branches_pct', ...Object.values(BY_TOOL).flatMap(Object.keys)];
const RUNS_SQL = `
SELECT
  t.train_issue,
  tr.run_id AS train_run_id,
  tr.run_of AS train_run_of,
  tr.type_checked_pct,
  ${STATIC_FIGURES.join(',\n  ')},
  if(s.tools > 0, s.tools, NULL) AS static_tools,
  if(s.tools > 0, s.tools_not_run, NULL) AS static_tools_not_run,
  s.tools_not_run_names AS static_tools_not_run_names,
  if(s.tools > 0, tr.run_id, NULL) AS static_run_id,
  if(s.tools > 0, tr.run_of, NULL) AS static_run_of,
  COALESCE(c.run_id, n.run_id) AS coverage_run_id,
  CASE WHEN c.run_id IS NOT NULL THEN 'own build' WHEN n.run_id IS NOT NULL THEN 'nightly on main' END AS coverage_source,
  COALESCE(c.lines_pct, n.lines_pct) AS coverage_lines_pct,
  COALESCE(c.branches_pct, n.branches_pct) AS coverage_branches_pct,
  if(t.released_once, c.changed_lines_pct, NULL) AS coverage_changed_lines_pct,
  if(t.released_once, c.changed_branches_pct, NULL) AS coverage_changed_branches_pct,
  n.started_at - t.released_at AS nightly_after_s
FROM _scorecard_trains AS t
LEFT JOIN _scorecard_train_run AS tr USING (repo, train_issue)
LEFT JOIN _scorecard_static AS s USING (repo, train_issue)
LEFT JOIN _scorecard_coverage AS c USING (repo, train_issue)
LEFT JOIN _scorecard_nightly AS n USING (repo, train_issue)
ORDER BY t.train_issue`;

const pick = (row, columns) => Object.fromEntries(columns.map((name) => [name, row[name]]));
const runsOf = (c) => {
  const db = runsJournal(c);
  const got = db.query(RUNS_SQL);
  db.close();
  return got;
};

// protects: a train's run, its static figures or its coverage build picked otherwise on SQLite than the scorecard's BigQuery cases
test("the train-run, static, coverage and nightly helpers give SCORECARD_CASE's and SCORECARD_RELEASED_CASE's runs and figures", () => {
  for (const [c, want] of [[SCORECARD_CASE, scorecardWant()], [SCORECARD_RELEASED_CASE, scorecardReleasedWant()]]) {
    const got = runsOf(c);
    assert.deepEqual(got.map((r) => pick(scorecardRow(r), RUN_COLUMNS)), want.map((w) => pick(w, RUN_COLUMNS)));
    assert.ok(got.every((r) => r.coverage_run_id == null || r.coverage_source === 'own build'));
  }
});

// protects: the nightly on main nearest after the release, or a coverage source, taken otherwise than SCORECARD_STATES_WANT
test("on SCORECARD_STATES_CASE the coverage helpers give SCORECARD_STATES_WANT's coverage_run_id and coverage_source, and the nightly 5 h after the release", () => {
  const got = runsOf(SCORECARD_STATES_CASE);
  const columns = ['train_issue', 'coverage_run_id', 'coverage_source', 'coverage_changed_lines_pct'];
  assert.deepEqual(
    got.map((r) => pick({ ...r, train_issue: Number(r.train_issue) }, columns)),
    SCORECARD_STATES_WANT.map((w) => pick(w, columns)),
  );
  assert.deepEqual(got.map((r) => (r.nightly_after_s == null ? null : Math.trunc(Number(r.nightly_after_s) / 3600))), [5, null, null, null, null]);
  assert.ok(got.every((r) => r.train_run_id == null && r.static_run_id == null));
});

const D = (dayTime) => `2026-09-${dayTime}:00Z`;
const train = (issue, o) => ({ train_issue: issue, train_url: `https://github.example/o/r/issues/${issue}`, started_at: D('20T08:00'), cars: 1, merged: 1, released_once: true, release_pr: null, release_version: null, first_version: null, last_version: null, release_live_at: null, last_live_at: null, dev_time_min: null, dev_time_cars: 1, median_release_time_min: null, ...o });
const car = (pr, carIssue, trainIssue, o = {}) => ({ pr, car_issue: carIssue, train_issue: trainIssue, version: null, state: 'MERGED', branch: `feat/${carIssue}-car`, rounds: 1, ...o });
const run = (id, carPr, dayTime, o = {}) => ({ run_id: id, car_pr: carPr, label: 'release-queue', started_at: D(dayTime), verdict: 'PASSED', coverage_build: false, dirty: false, branch: 'feat/x', type_checked_pct: 50, ...o });
const tool = (runId, count) => ({ run_id: runId, tool: 'eslint', kind: 'tool', rule: '(tool)', status: 'ok', severity: null, count, held: null, value: null });
// 9900's release is in the store and its run is not (a dirty one only): its car's passed queue run is never its own.
const NO_RELEASE_RUN_CASE = {
  trains: [
    train(9900, { release_pr: 9990, release_version: '0.5.90.0', release_live_at: D('20T20:00') }),
    train(9901, { started_at: D('21T08:00') }),
  ],
  cars: [car(9921, 9911, 9900), car(9990, 9900, null, { version: '0.5.90.0', branch: 'train/0.5.90' }), car(9931, 9912, 9901)],
  runs: [run('r-9900-queue', 9921, '20T12:00'), run('r-9900-release-dirty', 9990, '20T19:00', { branch: 'train/0.5.90', dirty: true }), run('r-9901-queue', 9931, '21T12:00')],
  static: [tool('r-9900-queue', 11), tool('r-9900-release-dirty', 12), tool('r-9901-queue', 13)],
};

// protects: the product's issue 958, the queue run of a car taken as the train's run when its release is in the store and its run is not
test('a train whose release is in the store but whose release run is not has no run and no static figure', () => {
  const got = runsOf(NO_RELEASE_RUN_CASE);
  assert.deepEqual(
    got.map((r) => [Number(r.train_issue), r.train_run_id, r.train_run_of, r.static_tools, r.eslint_findings]),
    [[9900, null, null, null, null], [9901, 'r-9901-queue', 'queue', '1', '0']],
  );
});

const AVAILABILITY_SQL = `
SELECT
  t.train_issue,
  CASE
    WHEN NOT IFNULL(pw.watched, FALSE) THEN 'not run'
    WHEN pw.open THEN 'window open'
    WHEN NOT pw.counted THEN 'partly watched'
    ELSE 'measured'
  END AS prod_availability_state,
  if(pw.counted, IFNULL(o.outages, 0), NULL) AS prod_outages,
  if(pw.counted, ROUND(o.mttr_min, 1), NULL) AS prod_mttr_min,
  if(sz.sized_prs > 0 AND sz.sized_prs = sz.merged_prs, sz.sized_prs, NULL) AS sized_cars,
  if(sz.sized_prs > 0 AND sz.sized_prs = sz.merged_prs AND sz.partial_prs = 0, ROUND(sz.median_bare, 1), NULL) AS median_bare_code_lines_per_car,
  if(sz.sized_prs > 0 AND sz.sized_prs = sz.merged_prs, ROUND(sz.median_code, 1), NULL) AS median_code_lines_per_car,
  if(sz.sized_prs > 0 AND sz.sized_prs = sz.merged_prs, ROUND(sz.median_total, 1), NULL) AS median_total_lines_per_car,
  if(sz.sized_prs > 0 AND sz.sized_prs = sz.merged_prs AND sz.partial_prs = 0 AND sz.uncapped_prs = 0, ROUND(100.0 * sz.large_prs / sz.sized_prs, 1), NULL) AS large_cars_pct,
  if(sz.sized_prs > 0 AND sz.sized_prs = sz.merged_prs AND sz.partial_prs = 0 AND sz.uncapped_prs = 0, sz.cap_min, NULL) AS large_cap_min,
  if(sz.sized_prs > 0 AND sz.sized_prs = sz.merged_prs AND sz.partial_prs = 0 AND sz.uncapped_prs = 0, sz.cap_max, NULL) AS large_cap_max
FROM _scorecard_trains AS t
LEFT JOIN _scorecard_probe_window AS pw USING (repo, train_issue)
LEFT JOIN _scorecard_outages AS o USING (repo, train_issue)
LEFT JOIN _scorecard_sizes AS sz USING (repo, train_issue)
ORDER BY t.train_issue`;
const AVAILABILITY_COLUMNS = ['prod_availability_state', 'prod_outages', 'prod_mttr_min', 'sized_cars', 'median_bare_code_lines_per_car', 'median_code_lines_per_car', 'median_total_lines_per_car', 'large_cars_pct', 'large_cap_min', 'large_cap_max'];

// protects: the probe's window, a train's outages or its cars' median sizes measured otherwise on SQLite than the scorecard's BigQuery cases
test("the probe-window, outages and sizes helpers give SCORECARD_CASE's and SCORECARD_RELEASED_CASE's availability and size figures", () => {
  for (const [c, want] of [[SCORECARD_CASE, scorecardWant()], [SCORECARD_RELEASED_CASE, scorecardReleasedWant()]]) {
    const db = runsJournal(c);
    const got = db.query(AVAILABILITY_SQL);
    db.close();
    assert.deepEqual(got.map((r) => pick(scorecardRow(r), AVAILABILITY_COLUMNS)), want.map((w) => pick(w, AVAILABILITY_COLUMNS)));
  }
});
