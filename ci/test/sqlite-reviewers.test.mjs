import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { GEMINI_RATES } from '../../cloud-reviewer/lib/gemini-rates.mjs';
import { BILLING_COLUMNS, BILLING_WANT, PLANNING_SOURCES, REVIEWERS_CASE, REVIEWER_COLUMNS, WHOLE_TRAIN_WANT, billingRow, reviewerRow, reviewerSorted, reviewersWant } from '../../quality/check-views.mjs';
import { fixtureJournal } from '../../quality/check-views/sqlite.mjs';
import { FILLS, expandTwin, loadTwins, readTwin } from '../../quality/sqlite-views.mjs';

process.env.RT_GCP_PROJECT = 'none';
process.env.RT_TIME_ZONE ??= 'Europe/Berlin';

const W = '2026-10-24T12:00:00Z';
const c = REVIEWERS_CASE;
const fixture = (o) => ({ source: 'fixture', ...o });
const caseJournal = (runs = c.runs) =>
  fixtureJournal({
    rows: {
      review_runs: runs,
      findings: c.findings.map(fixture),
      car_events: c.events.map((e, i) => fixture({ event_id: `e${i}`, recorded_at: W, ...e })),
      cars: c.cars.map((car) => fixture({ recorded_at: W, ...car })),
    },
    asRows: { reviewer_discounts: c.discounts.map((d) => ({ ...d, factor: Number(d.factor) })) },
  });

// protects: the reviewers' figures, their unique findings and their prices answering otherwise on SQLite than on BigQuery
test("REVIEWERS_CASE gives v_reviewer_stats' want on SQLite, and review_runs_facts dates each review on v_reviewer_daily's days", () => {
  const db = caseJournal();
  const stats = db.query(`SELECT train_issue, ${REVIEWER_COLUMNS.join(', ')} FROM v_reviewer_stats`);
  assert.deepEqual(reviewerSorted(stats.map((r) => reviewerRow(r, 'v_reviewer_stats'))), reviewerSorted(reviewersWant('v_reviewer_stats')));

  const days = db.query("SELECT day, reviewer || ' · ' || IFNULL(model, 'model not recorded') AS series, SUM(failed IS NULL) AS reviews, SUM(cost_effective_usd) AS effective FROM review_runs_facts GROUP BY day, reviewer, model ORDER BY day, series");
  const round = (v) => (v == null ? null : Math.round(Number(v) * 1e4) / 1e4);
  assert.deepEqual(
    days.map((r) => [r.day, r.series, Number(r.reviews), round(r.effective)]),
    reviewerSorted(reviewersWant('v_reviewer_daily')).map((r) => [r.day, r.series, r.reviews, r.cost_effective_usd]),
  );

  const whole = db.query('SELECT series, reviews, cars FROM v_reviewer_stats WHERE train_issue = 9007 ORDER BY series');
  assert.deepEqual(whole.map((r) => [r.series, Number(r.reviews), Number(r.cars)]), WHOLE_TRAIN_WANT);
  db.close();
});

// protects: a plan's runs and a key's summed into one figure, or one billing picked for a series that ran on two
test("v_reviewer_stats splits each series' cost by billing and counts its fallbacks, as BILLING_WANT says", () => {
  const db = caseJournal();
  const got = db.query(`SELECT train_issue, ${BILLING_COLUMNS.join(', ')} FROM v_reviewer_stats WHERE train_issue IS NULL OR train_issue = 9010 ORDER BY train_issue IS NULL, train_issue, series`);
  assert.deepEqual(got.map(billingRow), BILLING_WANT);
  db.close();
});

// protects: a grill or an ad-hoc review counted as a close-out or a car's review, in a reviewer's figures, the scorecard or a train's cost
test('planning rows leave every per-car and close-out figure, every scorecard input and every train as they were', () => {
  const planning = (r) => PLANNING_SOURCES.includes(r.source);
  const read = (runs) => {
    const db = caseJournal(runs);
    const all = (sql) => JSON.stringify(db.query(sql));
    const got = {
      stats: all("SELECT * FROM v_reviewer_stats WHERE reviewer NOT LIKE '% grill' AND reviewer NOT LIKE '% ad-hoc' ORDER BY train_issue, reviewer, model"),
      facts: all("SELECT * FROM review_runs_facts WHERE scope != 'planning' ORDER BY pr, head, reviewer, train_run_at"),
      scorecard: [all('SELECT * FROM _scorecard_reviewers ORDER BY train_issue'), all('SELECT * FROM _scorecard_briefs ORDER BY train_issue, reviewer')],
      trains: all('SELECT * FROM v_trains ORDER BY train_issue'),
    };
    const planned = db.query("SELECT reviewer, COUNT(*) AS n FROM review_runs_facts WHERE scope = 'planning' GROUP BY reviewer ORDER BY reviewer").map((r) => [r.reviewer, Number(r.n)]);
    db.close();
    return { got, planned };
  };
  const [without, all] = [read(c.runs.filter((r) => !planning(r))), read(c.runs)];
  assert.deepEqual(all.planned, [['codex ad-hoc', 1], ['codex grill', 2]]);
  assert.deepEqual(without.planned, []);
  assert.deepEqual(all.got, without.got);
});

const zoned = (zone) => loadTwins().map((t) => readTwin(t.name, expandTwin(t.sql, { ...FILLS, time_zone: () => zone }), t.file));
const argon = (pr, at, model = 'gemini-4-argon') => ({ pr, head: 'h', reviewer: 'gemini', recorded_at: at, source: 'fixture', round: 1, model, cost_usd: 2 });

// protects: a discount priced outside its own days in the deployment's zone, or one recorded and not in force applied
test('on the reviewer_discounts twin a discount applies on its days in RT_TIME_ZONE only, and one with no first day never', () => {
  const runs = [argon(1, '2026-10-13T21:59:59Z'), argon(2, '2026-10-13T22:00:00Z'), argon(3, '2026-11-30T22:59:59Z'), argon(4, '2026-11-30T23:00:00Z'), argon(5, '2026-11-01T10:00:00Z', 'gemini-3.1-pro-preview')];
  const priced = (zone) => {
    const db = fixtureJournal({ rows: { review_runs: runs }, twins: zoned(zone) });
    const got = db.query('SELECT pr, day, discount, cost_effective_usd FROM review_runs_facts ORDER BY pr').map((r) => [Number(r.pr), r.day, r.discount, Number(r.cost_effective_usd)]);
    db.close();
    return got;
  };
  const ARGON = 'gemini-4-argon-50-off-launch';
  assert.deepEqual(priced('Europe/Berlin'), [
    [1, '2026-10-13', null, 2],
    [2, '2026-10-14', ARGON, 1],
    [3, '2026-11-30', ARGON, 1],
    [4, '2026-12-01', null, 2],
    [5, '2026-11-01', null, 2],
  ]);
  assert.deepEqual(priced('UTC').map((r) => r[2]), [null, null, ARGON, ARGON, null]);

  const db = fixtureJournal();
  const rows = db.query('SELECT name, reviewer, model, factor, valid_from, valid_until FROM reviewer_discounts ORDER BY name');
  assert.deepEqual(
    rows.map((r) => ({ name: r.name, reviewer: r.reviewer, model: r.model, factor: Number(r.factor), from: r.valid_from, until: r.valid_until })),
    GEMINI_RATES.discounts.map(({ name, reviewer, model, factor, from, until }) => ({ name, reviewer, model, factor, from, until })),
  );
  db.close();
});

const VIEWS = new URL('../../quality/views/', import.meta.url);
const viewText = (name) => fs.readFileSync(new URL(`${name}.sql`, VIEWS), 'utf8');
const ownRun = (head, o) => ({ pr: 9821, head, reviewer: 'sonnet', recorded_at: W, source: 'fixture', round: 1, model: 'claude-sonnet-5-5', kept: 0, verified_real: 0, verified_false: 0, train_issue: 9820, ...o });

// protects: a failed run's 0 of N files pulling a reviewer's read share down, or its spend dropped along with it
test('[1824-e925eb] changed_files_read_share leaves failed runs out of both halves, and their cost stays in cost_usd', () => {
  const runs = [ownRun('a', { gate: 'PASS', changed_read: 3, changed_files: 4, cost_usd: 1 }), ownRun('b', { round: 2, gate: 'FAIL (API 402: credit balance too low)', changed_read: 0, changed_files: 5, cost_usd: 0.5 })];
  const db = fixtureJournal({ rows: { review_runs: runs } });
  const got = db.query('SELECT reviews, failed_runs, changed_files_read_share, cost_usd FROM v_reviewer_stats WHERE train_issue = 9820');
  db.close();
  assert.deepEqual(got.map((r) => [r.reviews, r.failed_runs, r.changed_files_read_share, r.cost_usd].map(Number)), [[1, 1, 0.75, 1.5]], '3 of 4, never 3 of 9; $1.50 with the failed run');
  for (const view of ['v_reviewer_stats', 'v_reviewer_daily']) {
    assert.match(viewText(view), /SAFE_DIVIDE\(SUM\(IF\(failed IS NULL, changed_read, NULL\)\), SUM\(IF\(failed IS NULL, changed_files, NULL\)\)\) AS changed_files_read_share,\n {2}SUM\(seconds\) \/ 60 AS review_minutes,\n {2}SUM\(cost_usd\) AS cost_usd,/, view);
  }
});

// protects: a reviewer whose every run of a train failed scoring 0 real and 0 false there, a measured train that reviewed nothing
test("[1824-79994b] the scorecard's per-reviewer pairs leave failed runs out: every run failed reads NULL, a review that found nothing 0", () => {
  const db = caseJournal();
  const pairs = (train) => db.query(`SELECT sonnet_real, sonnet_false, deepseek_real, deepseek_false, codex_real, codex_false FROM _scorecard_reviewers WHERE train_issue = ${train}`).map((r) => Object.values(r).map((v) => (v == null ? null : Number(v))));
  assert.deepEqual(pairs(9008), [[null, null, null, null, null, null]], 'train 9008: its sonnet, deepseek and codex runs all failed');
  assert.deepEqual(pairs(9002), [[0, 0, null, null, 1, 0]], "train 9002: sonnet's review ran and found nothing");
  db.close();
  assert.match(viewText('v_train_scorecard'), /FROM \(SELECT \* REPLACE \(IF\(reviews = 0, NULL, verified_real\) AS verified_real, IF\(reviews = 0, NULL, verified_false\) AS verified_false\) FROM `\{\{project\}\}\.\{\{dataset\}\}\.v_reviewer_stats`\)\n {2}WHERE train_issue IS NOT NULL AND reviewer IN/);
});
