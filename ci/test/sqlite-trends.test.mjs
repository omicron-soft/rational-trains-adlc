import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.RT_GCP_PROJECT = 'none';
process.env.RT_TIME_ZONE = 'Europe/Berlin';
// After the zone, never before it: check-views.mjs reads the configuration as it loads.
const { config } = await import('../../lib/config.mjs');
const { CAR_KEYS } = await import('../../lib/reviewers.mjs');
const { FLAKY_CASE } = await import('../../quality/check-views.mjs');
const { fixtureJournal } = await import('../../quality/check-views/sqlite.mjs');
const { SCOPE_BASE, SCOPE_VIEWS, SCOPE_WITH_AFFECTED } = await import('../../quality/check-views/scope.mjs');
const { nightlySql, readHistory, updateHistory } = await import('../../quality/history.mjs');
const { PR_SIZE_CASE, PR_SIZE_COLUMNS, PR_SIZE_WANT, prSizeRow, SIZE_PATH_CASES } = await import('../../quality/pr-size-check.mjs');
const { FORMAT_CASE, RAILGUN_CASE, RAILGUN_TRAIN_COLUMNS, RAILGUN_TRAIN_WANT, railgunRow } = await import('../../quality/railgun-check.mjs');
const { expandTwin, loadTwins, readTwin, releaseNames } = await import('../../quality/sqlite-views.mjs');
const { NO_BILL } = await import('../../quality/summary.mjs');
const { unsetRelease } = await import('../../cloud-reviewer/test/release-facts.mjs');

const REPO = config().repo;
const T = (hm) => `2026-10-20T${hm}:00Z`;
const sourced = (rows) => Object.fromEntries(Object.entries(rows).map(([table, list]) => [table, list.map((r) => ({ recorded_at: T('08:00'), source: 'fixture', ...r }))]));
const reader = (db) => async (sql) => db.query(sql);

const twinsWith = ({ zone = 'Europe/Berlin' } = {}) =>
  loadTwins().map((t) => readTwin(t.name, expandTwin(t.sql, { release_files: () => releaseNames(unsetRelease()), time_zone: () => zone }).replace(/sha IN \([^)]*\)/, `sha IN (${FORMAT_CASE.map((s) => `'${s}'`).join(', ')})`), t.file));

const sizeJournal = (cars, diffs, commits) =>
  fixtureJournal({ rows: sourced({ car_diffs: diffs.map((d) => ({ head: 'h', ...d })), car_commits: commits.map((c) => ({ head: 'h', ...c })) }), asRows: { cars_latest: cars.map((c) => ({ ...c, repo: REPO })) }, twins: twinsWith() });

// protects: the size line reading other classes or figures from v_pr_size's twin than from its BigQuery file
test("v_pr_size on SQLite classes SIZE_PATH_CASES as the BigQuery file does and gives PR_SIZE_WANT for PR_SIZE_CASE", () => {
  const prs = SIZE_PATH_CASES.map((_, i) => i + 1);
  const paths = sizeJournal(prs.map((pr) => ({ pr, merged_at: T('10:00') })), SIZE_PATH_CASES.map(([path], i) => ({ pr: i + 1, path, status: 'modified', additions: 1, deletions: 0 })), prs.map((pr) => ({ pr, sha: `c${pr}`, path: null })));
  const classes = paths.query("SELECT pr, CASE WHEN code_lines > 0 THEN 'code' WHEN tests_lines > 0 THEN 'tests' WHEN docs_lines > 0 THEN 'docs' WHEN release_lines > 0 THEN 'release' WHEN generated_lines > 0 THEN 'generated' WHEN copy_lines > 0 THEN 'copy' END AS class FROM v_pr_size ORDER BY pr");
  assert.deepEqual(classes.map((r) => r.class), SIZE_PATH_CASES.map(([, c]) => c));

  const sizes = sizeJournal(PR_SIZE_CASE.cars, PR_SIZE_CASE.diffs, PR_SIZE_CASE.commits);
  assert.deepEqual(sizes.query(`SELECT ${PR_SIZE_COLUMNS.join(', ')} FROM v_pr_size ORDER BY pr`).map(prSizeRow), PR_SIZE_WANT);
  paths.close();
  sizes.close();
});

// protects: a train's Railgun figure, its clock or its peak of cars answering otherwise on SQLite
test('v_railgun_trains on SQLite gives RAILGUN_TRAIN_WANT for RAILGUN_CASE through the v_railgun twin', () => {
  const c = RAILGUN_CASE;
  const db = fixtureJournal({ rows: sourced({ car_events: c.events, car_diffs: c.diffs, car_commits: c.commits }), asRows: { cars_latest: c.cars.map((r) => ({ ...r, repo: REPO })) }, twins: twinsWith() });
  const got = db.query(`SELECT ${RAILGUN_TRAIN_COLUMNS.join(', ')} FROM v_railgun_trains ORDER BY train_issue`);
  assert.deepEqual(got.map((r) => railgunRow(r, RAILGUN_TRAIN_COLUMNS)), RAILGUN_TRAIN_WANT);
  db.close();
});

const flakyRows = () =>
  sourced({
    test_runs: FLAKY_CASE.runs.map((r) => ({ run_id: r.id, verdict: 'PASSED', from_summary: true, dirty: r.dirty, coverage_build: r.coverage_build })),
    test_files: FLAKY_CASE.files.map(([path, commit, run_id, status]) => ({ path, commit, run_id, status, started_at: T('10:00') })),
  });

// protects: the history's flaky files reading other counts on SQLite than check-views.mjs's BigQuery case
test("v_flaky_files on SQLite gives FLAKY_CASE's want", () => {
  const db = fixtureJournal({ rows: flakyRows() });
  const got = db.query('SELECT path, flaky_commits, failed_runs, passed_runs FROM v_flaky_files ORDER BY path');
  assert.deepEqual(got.map((r) => ({ path: r.path, flaky_commits: Number(r.flaky_commits), failed_runs: Number(r.failed_runs), passed_runs: Number(r.passed_runs) })), FLAKY_CASE.want);
  db.close();
});

// protects: an affected run moving the suite's health figures on a SQLite journal
test("check-views/scope.mjs's full-run rule holds on SQLite: an affected run is left out of every health view", () => {
  const [base, affected] = [SCOPE_BASE, SCOPE_WITH_AFFECTED].map((rows) => fixtureJournal({ rows: sourced(rows) }));
  for (const view of SCOPE_VIEWS.full) {
    const [before, after] = [base, affected].map((db) => db.query(`SELECT * FROM ${view}`).map((r) => JSON.stringify(r)).sort());
    assert.ok(before.length > 0, view);
    assert.deepEqual(after, before, view);
  }
  base.close();
  affected.close();
});

// protects: a day boundary taken in UTC where the deployment's zone is another
test("a run at 23:30 UTC on a summer day is the next day in Europe/Berlin and the same day in UTC, in v_tests_trend and v_coverage_trend", () => {
  const late = '2026-07-15T23:30:00Z';
  const rows = sourced({
    test_runs: [
      { run_id: 'r1', started_at: late, verdict: 'PASSED', from_summary: true },
      { run_id: 'c1', started_at: late, verdict: 'PASSED', from_summary: true, coverage_build: true, label: 'coverage-daily', coverage_lines_pct: 80 },
    ],
    coverage_dirs: [{ run_id: 'c1', dir: 'src', started_at: late, files: 3, lines_pct: 70 }],
  });
  for (const [zone, day] of [['Europe/Berlin', '2026-07-16'], ['UTC', '2026-07-15']]) {
    const db = fixtureJournal({ rows, twins: twinsWith({ zone }) });
    assert.deepEqual(db.query('SELECT day, runs FROM v_tests_trend'), [{ day, runs: '1' }], zone);
    assert.deepEqual(db.query('SELECT DISTINCT day FROM v_coverage_trend'), [{ day }], zone);
    db.close();
  }
  assert.match(nightlySql().sqlite, /date_tz\(started_at, 'Europe\/Berlin'\) AS day/);
});

const DAY = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
const Y = (hm) => `${DAY}T${hm}:00Z`;
const historyRows = () => {
  const c = RAILGUN_CASE;
  return sourced({
    car_events: c.events,
    car_diffs: c.diffs,
    car_commits: c.commits,
    test_runs: [
      { run_id: 'f1', started_at: Y('09:00'), verdict: 'PASSED', from_summary: true, commit: 'c1', vitest_seconds: 150, wall_seconds: 285, lint_warnings: 4, cost_usd: 0.34 },
      { run_id: 'f2', started_at: Y('10:00'), verdict: 'FAILED', from_summary: true, commit: 'c1', vitest_seconds: 160, wall_seconds: 290, lint_warnings: 4 },
      { run_id: 'n1', started_at: Y('01:00'), verdict: 'PASSED', from_summary: true, coverage_build: true, label: 'coverage-daily', coverage_lines_pct: 81.5, coverage_branches_pct: 70.25, coverage_functions_pct: 75 },
    ],
    test_files: [
      { run_id: 'f1', path: 'a.test.js', commit: 'c1', status: 'passed', started_at: Y('09:00'), seconds: 3, tests: 2 },
      { run_id: 'f2', path: 'a.test.js', commit: 'c1', status: 'failed', started_at: Y('10:00'), seconds: 5, tests: 2 },
    ],
  });
};
const historyAsRows = {
  cars_latest: RAILGUN_CASE.cars.map((r) => ({ ...r, repo: REPO })),
  v_cars: [{ repo: REPO, pr: 9601, car_issue: 9501, branch: 'feat/9501-car', rounds: 1, ...Object.fromEntries(CAR_KEYS.flatMap((k) => [[`${k}_real`, 1], [`${k}_false`, 0]])), real_critical: 0, test_runs: 2, test_runs_passed: 2, api_price_usd: 4.5, to_pay_usd: 0, to_pay_unknown: 0 }],
  v_trains: [{ repo: REPO, train_issue: 9050, version: '0.5.99', release_version: null, started_at: T('09:00'), state: 'running', cars: 3, merged: 3, rounds: 2, findings_real: 2, findings_false: 1, real_critical: 1, test_runs: 2, test_runs_passed: 2, pass_rate: 1, api_price_usd: 4.5, api_price_unknown: 0, to_pay_usd: 0, to_pay_unknown: 0 }],
  v_reviewer_stats: [{ repo: REPO, train_issue: 9050, reviewer: 'sonnet', model: 'claude-sonnet-5-5', cars: 3, kept: 3, verified_real: 2, verified_false: 1, precision: 0.6667 }],
};

/** @param {() => Promise<unknown>} run */
async function stderrOf(run) {
  const said = [];
  const write = process.stderr.write;
  process.stderr.write = (chunk) => (said.push(String(chunk)), true);
  try {
    return [await run(), said];
  } finally {
    process.stderr.write = write;
  }
}

// protects: [2111-3abc59] the Quality history failing on a SQLite journal, or reading Google Cloud's bill where there is none
test('the Quality history renders its sections on a SQLite journal, the scorecard among them, and the bill as one line', async () => {
  const db = fixtureJournal({ rows: historyRows(), asRows: historyAsRows });
  const [r, said] = await stderrOf(() => updateHistory({ token: 'sqlite', queryImpl: reader(db), now: Y('12:00'), ghImpl: () => '[]' }));
  assert.equal(r.ok, true, r.error);
  const after = (heading) => r.body.slice(r.body.indexOf(heading)).split('\n## ')[0];
  assert.match(after('## Trains'), /\[#9050\]/);
  assert.match(after('## Speed, quality and cost, by train'), /\[#9050\]\([^)]+\) running \| 250 \(500 lines, 2\.0 h, peak 2\)/);
  assert.match(after('## Reviewers, by train'), /\| #9050 \| Sonnet \| claude-sonnet-5-5 \|/);
  assert.match(after('## Tests in the cloud, by day'), new RegExp(`\\| ${DAY} \\| 2 \\| \\S+ 50% \\| 150 s \\| 285 s \\| 4 \\| \\$0\\.34 \\|`));
  assert.match(after('## Coverage of the app'), new RegExp(`\\| ${DAY} \\| \\S+ 81\\.50% \\| 70\\.25% \\| 75\\.00% \\|`));
  assert.match(after('## Flaky test files'), /\| `a\.test\.js` \| 1 \| 1 \/ 1 \|/);
  assert.match(after('## Slowest test files'), /\| `a\.test\.js` \| 2 \| 3\.0 s \| 5\.0 s \| 5\.0 s \|/);
  assert.match(r.body, /Nightly coverage: green/);
  assert.ok(r.body.endsWith(NO_BILL));
  assert.ok(!r.body.includes('## Gemini'));
  assert.match(after('## Scorecard, by train'), /\| \[#9050\]\([^)]+\) running \| not measured \|.* \| 2 \/ 1 \|/);
  assert.deepEqual(said.filter((line) => / not read /.test(line)), []);
  db.close();
});

// protects: a BigQuery read of the history changed by its SQLite side
test("on BigQuery the history's reads are today's texts, the bill's included; on SQLite the bill is never asked for", async () => {
  const sent = { bigquery: [], sqlite: [] };
  for (const store of ['bigquery', 'sqlite']) await readHistory({ token: 't', store, queryImpl: async (q) => (sent[store].push(q.bigquery ?? q), []) });
  const Q = '`{{project}}.{{dataset}}';
  const bill = [
    `SELECT * FROM ${Q}.v_costs\` WHERE source = 'billing_export' AND day >= DATE_SUB(CURRENT_DATE('Europe/Berlin'), INTERVAL 14 DAY)`,
    `SELECT * FROM ${Q}.v_gemini_reconcile\` WHERE day >= DATE_SUB(CURRENT_DATE('Europe/Berlin'), INTERVAL 14 DAY) ORDER BY day DESC`,
  ];
  const nightly = `SELECT DATE(started_at, 'Europe/Berlin') AS day, run_id, verdict FROM ${Q}.test_runs_latest\` WHERE coverage_build AND label = 'coverage-daily' AND repo = '{{repo}}' ORDER BY started_at DESC LIMIT 90`;
  for (const text of [...bill, nightly]) assert.ok(sent.bigquery.includes(text), text);
  assert.equal(nightlySql().bigquery, nightly);
  assert.deepEqual(sent.sqlite, sent.bigquery.filter((text) => !bill.includes(text)));
});
