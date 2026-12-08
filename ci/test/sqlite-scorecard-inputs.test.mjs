import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { config } from '../../lib/config.mjs';
import { SCORECARD_SERIES } from '../../lib/reviewers.mjs';
import { COMPUTE_CASE, COMPUTE_COLUMNS, COMPUTE_WANT, computeRow } from '../../quality/check-views/costs.mjs';
import { SCORECARD_CASE, SCORECARD_STATES_CASE, SCORECARD_STATES_WANT, SCORECARD_TYPES, scorecardWant } from '../../quality/check-views/scorecard.mjs';
import { fixtureJournal } from '../../quality/check-views/sqlite.mjs';
import { SCOPE_BASE, SCOPE_COUNTS, SCOPE_WITH_AFFECTED } from '../../quality/check-views/scope.mjs';
import { SEED } from '../../quality/policy-moments.mjs';
import { tableSchema } from '../../quality/sqlite-schema.mjs';

const REPO = config().repo;
const epoch = (iso) => (iso == null ? null : Date.parse(iso) / 1000);
const num = (v) => (v == null ? null : Math.round(Number(v) * 100) / 100);
const sourced = (rows) => Object.fromEntries(Object.entries(rows).map(([table, list]) => [table, tableSchema(table).some((f) => f.name === 'source') ? list.map((r) => ({ source: 'fixture', ...r })) : list]));

const typed = (rows, types) => (rows ?? []).map((r) => ({ repo: REPO, ...Object.fromEntries(Object.entries(r).map(([k, v]) => [k, types[k] === 'TIMESTAMP' ? epoch(v) : types[k] === 'NUMERIC' && v != null ? Number(v) : v])) }));

function scorecardJournal(c) {
  const t = SCORECARD_TYPES;
  return fixtureJournal({
    rows: { car_events: (c.rawEvents ?? c.events ?? []).map((e) => ({ ...e, recorded_at: e.ts, source: 'fixture' })) },
    asRows: {
      v_trains: typed(c.trains, t.trains),
      v_cars: typed(c.cars, t.cars),
      v_reviewer_stats: typed(c.reviewers, t.reviewers),
      review_runs_facts: typed(c.briefs, t.briefs),
      car_events_latest: typed(c.events, t.events),
      v_compute_costs: typed(c.compute, t.compute),
      train_events_latest: typed(c.reliability, t.reliability),
    },
  });
}

// protects: a train's or a car's runs, failures or prices summed otherwise on SQLite than costs.mjs's BigQuery case
test('v_compute_costs gives COMPUTE_WANT on COMPUTE_CASE', () => {
  const db = fixtureJournal({
    asRows: {
      test_runs_cars: COMPUTE_CASE.runs.map(({ started_at, cost_usd, ...r }) => ({ repo: REPO, ...r, started_at: epoch(started_at), cost_usd: cost_usd == null ? null : Number(cost_usd) })),
      v_cars: COMPUTE_CASE.cars.map((r) => ({ repo: REPO, ...r })),
      v_trains: COMPUTE_CASE.trains.map((r) => ({ repo: REPO, ...r })),
    },
  });
  const got = db.query(`SELECT ${COMPUTE_COLUMNS.join(', ')} FROM v_compute_costs ORDER BY grain, car_pr IS NOT NULL, car_pr, branch, train_issue IS NOT NULL, train_issue`);
  assert.deepEqual(got.map(computeRow), COMPUTE_WANT);
  db.close();
});

// protects: an affected run left out of a train's compute on SQLite, where BigQuery counts every paid run
test('v_compute_costs over the twins holds SCOPE_COUNTS.v_compute_costs', () => {
  const [before, after] = [SCOPE_BASE, SCOPE_WITH_AFFECTED].map((rows) => {
    const db = fixtureJournal({ rows: sourced(rows) });
    const n = Number(db.query(`SELECT ${SCOPE_COUNTS.v_compute_costs[0]} AS n FROM v_compute_costs`)[0].n);
    db.close();
    return n;
  });
  assert.equal(after - before, SCOPE_COUNTS.v_compute_costs[1]);
});

const PAIRS = [...SCORECARD_SERIES.map(([series]) => series), 'codex_closeout', 'deepseek_closeout'].flatMap((r) => [`${r}_real`, `${r}_false`]);
const FIGURES = ['manual_releases_after', 'rounds_per_car', 'compute_runs', 'compute_unpriced_runs', 'prod_exception_session_pct', 'prod_new_error_types', ...PAIRS];
const FIGURES_SQL = `
SELECT
  t.train_issue,
  t.released_at IS NOT NULL AS released,
  t.version,
  if(t.version IS NULL OR t.released_at IS NULL, NULL, IFNULL(m.releases, 0)) AS manual_releases_after,
  ROUND(r.rounds_per_car, 2) AS rounds_per_car,
  cm.runs AS compute_runs,
  cm.cost_usd AS compute_cost_usd,
  cm.unpriced_runs AS compute_unpriced_runs,
  rl.exception_session_pct AS prod_exception_session_pct,
  rl.new_error_types AS prod_new_error_types,
  ${PAIRS.map((p) => `v.${p}`).join(', ')}
FROM _scorecard_trains AS t
LEFT JOIN _scorecard_rounds AS r USING (repo, train_issue)
LEFT JOIN _scorecard_reviewers AS v USING (repo, train_issue)
LEFT JOIN _scorecard_compute AS cm USING (repo, train_issue)
LEFT JOIN _scorecard_manual AS m ON m.repo = t.repo AND m.line = regexp_extract(t.version, '^([0-9]+[.][0-9]+[.][0-9]+)[.]0$')
LEFT JOIN _scorecard_reliability AS rl ON rl.repo = t.repo AND rl.train_issue = t.train_issue
ORDER BY t.train_issue`;

// protects: a release, a hotfix line, a car's rounds, a reviewer's pair, a train's compute or its reliability reading taken otherwise on SQLite than SCORECARD_CASE's BigQuery wants
test("the train, car, manual, rounds, reviewers, compute and reliability helpers give SCORECARD_CASE's wants", () => {
  const db = scorecardJournal(SCORECARD_CASE);
  const got = db.query(FIGURES_SQL);
  const want = scorecardWant();
  assert.deepEqual(
    got.map((r) => ({ train_issue: Number(r.train_issue), released: r.released === '1', ...Object.fromEntries(FIGURES.map((f) => [f, num(r[f])])) })),
    want.map((w) => ({ train_issue: w.train_issue, released: w.released, ...Object.fromEntries(FIGURES.map((f) => [f, w[f]])) })),
  );
  assert.deepEqual(got.map((r) => r.version), ['0.5.19.0', null, '0.5.20.0', '0.5.21.0', null]);
  const compute = SCORECARD_CASE.compute.filter((c) => c.grain === 'train' && c.train_issue != null);
  assert.deepEqual(got.filter((r) => r.compute_runs != null).map((r) => [Number(r.train_issue), Number(r.compute_cost_usd)]), compute.map((c) => [c.train_issue, Number(c.cost_usd)]));

  const manual = db.query('SELECT line, releases FROM _scorecard_manual ORDER BY line').map((r) => [r.line, Number(r.releases)]);
  assert.deepEqual(manual, [['0.5.19', 1], ['0.5.20', 1], ['0.5.21', 2]]);
  const cars = db.query('SELECT pr FROM _scorecard_cars ORDER BY pr').map((r) => Number(r.pr));
  assert.deepEqual(cars, SCORECARD_CASE.cars.filter((c) => c.train_issue != null && !c.branch.startsWith('train/')).map((c) => c.pr).sort());
  db.close();
});

// protects: a ruling's moment moved on its way to SQLite's epoch seconds, an older write read over a newer one, or another repository's taken
test("_scorecard_policy gives each repository its own moments, each moment's newest write, and no row to a repository with none", () => {
  const row = (repo, moment, at, recorded) => ({ repo, moment, at, recorded_at: recorded, source: 'set' });
  const db = fixtureJournal({
    rows: {
      policy_moments: [
        ...Object.entries(SEED).map(([moment, at]) => row(REPO, moment, at, '2026-12-01T00:00:00Z')),
        row(REPO, 'reliability_from', '2026-11-01T00:00:00Z', '2026-12-02T00:00:00Z'),
        row('fx-owner/second-deployment', 'deepseek_from', '2026-01-01T00:00:00Z', '2026-12-01T00:00:00Z'),
      ],
    },
  });
  const rows = db.query('SELECT * FROM _scorecard_policy ORDER BY repo');
  const epochs = (r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, k === 'repo' || v == null ? v : Number(v)]));
  assert.deepEqual(rows.map(epochs), [
    { repo: 'fx-owner/second-deployment', no_per_car_codex_from: null, deepseek_from: epoch('2026-01-01T00:00:00Z'), deepseek_closeout_from: null, reliability_from: null },
    { repo: REPO, no_per_car_codex_from: epoch(SEED.no_per_car_codex_from), deepseek_from: epoch(SEED.deepseek_from), deepseek_closeout_from: epoch(SEED.deepseek_closeout_from), reliability_from: epoch('2026-11-01T00:00:00Z') },
  ].sort((a, b) => a.repo.localeCompare(b.repo)));
  db.close();
});

// protects: the known issues' cutoff read from the latest view, a re-recorded event counted twice, or a close-out's unread briefs listed otherwise than SCORECARD_STATES_WANT
test("the briefs, known_filed and known_since helpers give SCORECARD_STATES_CASE's known issues and unread briefs", () => {
  const db = scorecardJournal(SCORECARD_STATES_CASE);
  const got = db.query(`
    SELECT
      t.train_issue,
      if(k.train_issue IS NULL AND (ks.first_at IS NULL OR t.started_at < ks.first_at), NULL, IFNULL(k.fixed_in_ride, 0)) AS known_issues_fixed_in_ride,
      if(k.train_issue IS NULL AND (ks.first_at IS NULL OR t.started_at < ks.first_at), NULL, IFNULL(k.left_known, 0)) AS known_issues_left,
      if(bc.unread > 0, printf('%d of %d briefs read; unread: %s', bc.briefs - bc.unread, bc.briefs, IFNULL(bc.unread_prs, 'a review of the whole train')), NULL) AS unread_note
    FROM _scorecard_trains AS t
    LEFT JOIN _scorecard_briefs AS bc ON bc.repo = t.repo AND bc.train_issue = t.train_issue AND bc.reviewer = 'codex close-out'
    LEFT JOIN _scorecard_known_filed AS k ON k.repo = t.repo AND k.train_issue = t.train_issue
    LEFT JOIN _scorecard_known_since AS ks ON ks.repo = t.repo
    ORDER BY t.train_issue`);
  assert.deepEqual(
    got.map((r) => [Number(r.train_issue), num(r.known_issues_fixed_in_ride), num(r.known_issues_left), r.unread_note]),
    SCORECARD_STATES_WANT.map((w) => [w.train_issue, w.known_issues_fixed_in_ride, w.known_issues_left, w.codex_closeout_state === 'incomplete' ? w.codex_closeout_note : null]),
  );
  const [since] = db.query('SELECT first_at FROM _scorecard_known_since');
  assert.equal(Number(since.first_at), epoch('2026-10-13T15:00:00Z'));
  db.close();
});
