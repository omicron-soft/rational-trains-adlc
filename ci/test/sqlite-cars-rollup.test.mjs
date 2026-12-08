import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { config } from '../../lib/config.mjs';
import { OLD_PRODUCTION, PRODUCTION_MARK } from '../../lib/product.mjs';
import { AVAILABILITY_COLUMNS, AVAILABILITY_PROBES, AVAILABILITY_WANT, availabilityRow } from '../../quality/check-views/availability.mjs';
import { FIRST_REPO, stamp } from '../../quality/check-views/fixture.mjs';
import { SYSTEM_VERSIONS_CASE, SYSTEM_VERSIONS_COLUMNS, SYSTEM_VERSIONS_WANT, rtVersionsRow } from '../../quality/check-views/rt-versions.mjs';
import { fixtureJournal } from '../../quality/check-views/sqlite.mjs';
import { SCOPE_BASE, SCOPE_COUNTS, SCOPE_WITH_AFFECTED } from '../../quality/check-views/scope.mjs';
import { tableSchema } from '../../quality/sqlite-schema.mjs';

const REPO = config().repo;
const T = (hms) => `2026-11-03T${hms}Z`;
const sourced = (rows) => Object.fromEntries(Object.entries(rows).map(([table, list]) => [table, tableSchema(table).some((f) => f.name === 'source') ? list.map((r) => ({ source: 'fixture', ...r })) : list]));
const journal = (rows) => fixtureJournal({ rows: sourced(rows) });
const minutes = (from, to) => Math.trunc((Date.parse(to) - Date.parse(from)) / 1000) / 60;
const to4 = (v) => (v == null ? null : Math.round(Number(v) * 1e4) / 1e4);

const car = (pr, o = {}) => ({ pr, recorded_at: T('09:00:00'), car_issue: pr - 100, train_issue: 9000, state: 'MERGED', branch: `feat/${pr - 100}-car`, opened_at: T('10:00:00'), ...o });
const live = (pr, hms, detail) => ({ event_id: `${pr}:live:${hms}`, recorded_at: T(hms), ts: T(hms), stage: 'live', pr, detail });
const review = (pr, reviewer, round, o = {}) => ({ pr, head: `h${round}`, reviewer, round, recorded_at: T('10:30:00'), kept: 2, verified_real: 1, verified_false: 1, real_critical: 1, cost_usd: 0.5, ...o });
const run = (id, pr, hms, o = {}) => ({ run_id: id, pr, recorded_at: T(hms), started_at: T(hms), from_summary: true, verdict: 'PASSED', cost_usd: 0.25, report_url: `https://r/${id}`, log_url: `https://l/${id}`, ...o });

// protects: v_cars' test count or v_incidents' outages answering otherwise on SQLite than check-views' BigQuery cases
test("v_cars holds SCOPE_COUNTS on the test-scope case and v_incidents gives AVAILABILITY_WANT on its probe rows", () => {
  const [base, affected] = [SCOPE_BASE, SCOPE_WITH_AFFECTED].map(journal);
  const [before, after] = [base, affected].map((db) => Number(db.query(`SELECT ${SCOPE_COUNTS.v_cars[0]} AS n FROM v_cars`)[0].n));
  assert.equal(after - before, SCOPE_COUNTS.v_cars[1]);

  const probes = journal({ probe_runs: AVAILABILITY_PROBES });
  const columns = AVAILABILITY_COLUMNS.v_incidents[0].split(' ');
  const select = columns.map((c) => (c === 'side' ? `if(repo = '${FIRST_REPO}', 'first', repo) AS side` : /_at$/.test(c) ? stamp(c) : c));
  const got = probes.query(`SELECT ${select.join(', ')} FROM v_incidents ORDER BY side != 'first', ${AVAILABILITY_COLUMNS.v_incidents[1]}`);
  assert.deepEqual(got.map((r) => availabilityRow(r, 'v_incidents')), AVAILABILITY_WANT.v_incidents);
  for (const db of [base, affected, probes]) db.close();
});

// protects: a car's system version, or its mixed flag, drifting from rt-versions.mjs's BigQuery case
test("v_cars' rt_version is the one most of the ride ran on, and a car whose rows carry two versions is rt_version_mixed", () => {
  const { cars, car_events, review_runs, test_runs, car_costs } = SYSTEM_VERSIONS_CASE;
  const db = journal({ cars, car_events, review_runs, test_runs, car_costs });
  const got = db.query(`SELECT ${SYSTEM_VERSIONS_COLUMNS.v_cars.join(', ')} FROM v_cars ORDER BY pr`);
  assert.deepEqual(got.map((r) => rtVersionsRow(r, 'v_cars')), SYSTEM_VERSIONS_WANT.v_cars);
  db.close();
});

// protects: the live arm shared with lib/product.mjs, the round-only findings or the last run read otherwise on SQLite
test("v_cars: the first deployment's project and a (production) mark are live, a preview is not; a train-level review counts in the money only", () => {
  const db = journal({
    cars: [car(9801, { merged_at: T('10:20:00') }), car(9802, { merged_at: T('10:20:00') }), car(9803, { car_issue: null, state: 'OPEN' })],
    car_events: [
      live(9801, '10:21:00', 'app-preview'),
      live(9801, '10:25:00', OLD_PRODUCTION.project),
      live(9802, '10:22:00', 'other-preview'),
      live(9802, '10:30:00', `other-app${PRODUCTION_MARK}`),
      live(9803, '10:40:00', 'other-preview'),
    ],
    review_runs: [review(9801, 'sonnet', 1), review(9801, 'gemini', 1, { cost_usd: null, billing: 'platform key' }), review(9801, 'sonnet', null, { head: 'close-out', kept: 5, cost_usd: 1, billing: 'platform key' })],
    test_runs: [run('a', 9801, '10:05:00'), run('b', 9801, '10:10:00', { verdict: 'FAILED' }), run('c', 9801, '10:15:00', { coverage_build: true }), run('d', 9801, '10:16:00', { dirty: true })],
  });
  const got = db.query(`SELECT pr, ${stamp('live_at')}, pr_to_live_min, issue_url, merge_url, sonnet_kept, gemini_kept, real_critical, review_cost_usd, review_cost_unknown, to_pay_usd, to_pay_unknown, test_runs, test_runs_passed, last_tests, last_report_url FROM v_cars ORDER BY pr`);
  assert.deepEqual(
    got.map((r) => [r.pr, r.live_at, to4(r.pr_to_live_min)]),
    [['9801', T('10:25:00'), 25], ['9802', T('10:30:00'), 30], ['9803', T('10:40:00'), 40]],
  );
  assert.deepEqual(got.map((r) => r.issue_url), [`https://github.com/${REPO}/issues/9701`, `https://github.com/${REPO}/issues/9702`, null]);
  assert.equal(got[0].merge_url, null);
  const { pr, live_at, pr_to_live_min, issue_url, merge_url, ...money } = got[0];
  assert.deepEqual(Object.fromEntries(Object.entries(money).map(([k, v]) => [k, /^last_/.test(k) ? v : Number(v)])), { sonnet_kept: 2, gemini_kept: 2, real_critical: 2, review_cost_usd: 1.5, review_cost_unknown: 1, to_pay_usd: 1, to_pay_unknown: 1, test_runs: 2, test_runs_passed: 1, last_tests: 'FAILED', last_report_url: 'https://r/b' });
  db.close();
});

// protects: SQLite's integer division or a fraction of a second moving a lead time or an outage's length off BigQuery's
test("v_cars' pr_to_merge_min and v_incidents' duration_min are TIMESTAMP_DIFF's whole seconds over 60, never an integer division", () => {
  const merged = T('10:01:31.900');
  const db = journal({
    cars: [car(9811, { merged_at: merged })],
    probe_runs: [
      { recorded_at: T('11:00:00'), target: 'app', ok: true, status: 200, latency_ms: 100 },
      { recorded_at: T('11:00:00.400'), target: 'app', ok: false, status: 503, latency_ms: 100, reason: '503 (expected 200)' },
      { recorded_at: T('11:00:30'), target: 'app', ok: false, status: 503, latency_ms: 100, reason: '503 (expected 200)' },
      { recorded_at: T('11:01:29.900'), target: 'app', ok: true, status: 200, latency_ms: 100 },
    ],
  });
  const [cars] = db.query('SELECT pr_to_merge_min FROM v_cars');
  const [outage] = db.query('SELECT duration_min, failed_runs FROM v_incidents');
  assert.deepEqual([to4(cars.pr_to_merge_min), to4(outage.duration_min), outage.failed_runs], [1.5167, 1.4833, '2']);
  assert.deepEqual([to4(cars.pr_to_merge_min), to4(outage.duration_min)], [to4(minutes(T('10:00:00'), merged)), to4(minutes(T('11:00:00.400'), T('11:01:29.900')))]);
  db.close();
});
