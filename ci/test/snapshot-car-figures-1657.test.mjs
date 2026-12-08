// Imported first: the made-up names, before the code it tests.
import { REPO } from '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { build, firstUnmet } from '../../train/snapshot.mjs';
import { validateSnapshot } from '../../lib/status-schema.mjs';
import { carTable, devReviewUsd, mergedPrice } from '../../train/ops/core/cars.mjs';
import { indexOf } from '../../train/ops/core/base.mjs';

const fixture = JSON.parse(fs.readFileSync(new URL('fixtures/ops/raw.json', import.meta.url), 'utf8'));

const TICK = '2026-11-26T20:05:00.000Z';
const at = (/** @type {string} */ hm) => `2026-11-26T${hm}:00.000Z`;
const car = (/** @type {number} */ n, /** @type {string} */ state) => ({ train_issue: 30, car_issue: n, pr: n + 100, branch: `feat/${n}-x`, state, opened_at: at('10:00'), merged_at: state === 'MERGED' ? at('12:00') : null });
const run = (/** @type {number} */ pr, /** @type {string} */ hm, /** @type {string} */ verdict, /** @type {(number | null)[]} */ [total, passed] = [null, null]) => ({ run_id: `${pr}-${hm}`, pr, branch: null, commit: 'abc1234', verdict, started_at: at(hm), wall_seconds: 300, run_seconds: 280, tests_total: total, tests_passed: passed });
const cost = (/** @type {number} */ pr, /** @type {Record<string, number | null>} */ o) => ({ pr, api_price_usd: null, review_cost_usd: null, test_cost_usd: null, session_cost_usd: null, human_hours: 1, ...o });

const ROWS = {
  cars: [car(31, 'MERGED'), car(32, 'MERGED'), car(33, 'OPEN')],
  tests: [run(131, '10:30', 'FAILED', [50, 48]), run(131, '11:30', 'PASSED', [50, 50]), run(132, '11:00', 'PASSED'), run(133, '10:30', 'PASSED', [30, 30]), run(133, '11:30', 'FAILED')],
  costs: [cost(131, { api_price_usd: 2.5, review_cost_usd: 0.4, test_cost_usd: 0.9, session_cost_usd: 1.2 }), cost(132, { review_cost_usd: 0.3, test_cost_usd: 0.2 }), cost(133, { api_price_usd: 1, review_cost_usd: 0.25, test_cost_usd: 0.5, session_cost_usd: 0.25 })],
  reviews: [],
  steps: [],
  gates: [],
  handbacks: [],
  inputs: [{ train_issue: 30, input: 'roster', value: '31 32 33', said_at: TICK }],
  trains: [{ train_issue: 30, state: 'running', state_at: TICK, kind: null, short_name: 'T30', version: '0.1.5', arrived_at: null }],
};

/** @param {any} rows @param {any} [previous] */
function snapshotOf(rows, previous = null) {
  const snap = build(rows && { trains: rows.trains }, { by: 'dispatcher', at: TICK, repo: REPO, deployment: null, rowsAt: TICK, journalError: rows ? null : 'not read', dispatcher: null, beats: {}, lanes: {}, versions: null, closeoutReviewers: null, inputs: null, inputsAt: null, status: rows ? { rows, error: null } : { rows: null, error: 'not read' }, inbox: { rows: [], at: TICK, error: null }, productLabel: null, telemetry: null, machine: null, previous });
  assert.deepEqual(validateSnapshot(snap), []);
  return snap;
}

const carsOf = (/** @type {any} */ snap) => new Map(snap.status.trains[0].cars.map((/** @type {any} */ c) => [c.car, c]));
const tableOf = (/** @type {any} */ snap) => carTable({ calls: { status: { ok: true, data: { status: snap.status } } } }, snap.status.trains[0]);

// protects: #1657 the newest eligible run supplies the verdict and its test counts together; a run with a verdict and no counts leaves them unknown, never an older run's, never a count of runs
test('the snapshot carries the newest run of each car with its test counts', () => {
  const cars = carsOf(snapshotOf(ROWS));
  assert.deepEqual(cars.get(31).tests, { verdict: 'PASSED', at: at('11:30'), total: 50, passed: 50, skipped: null });
  assert.deepEqual(cars.get(31).test_runs.map((/** @type {any} */ r) => [r.verdict, r.total, r.passed]), [['PASSED', 50, 50], ['FAILED', 50, 48]]);
  assert.deepEqual(cars.get(32).tests, { verdict: 'PASSED', at: at('11:00'), total: null, passed: null, skipped: null });
  assert.deepEqual(cars.get(33).tests, { verdict: 'FAILED', at: at('11:30'), total: null, passed: null, skipped: null }, 'the older run with counts never stands in');
  const tb = tableOf(snapshotOf(ROWS));
  assert.deepEqual(tb.cars.map((/** @type {any} */ c) => [c.n, c.tests, c.tests_total, c.tests_passed, c.test_runs]), [[31, 'PASSED', 50, 50, null], [32, 'PASSED', null, null, null], [33, 'FAILED', null, null, null]]);
});

// protects: #1657 a snapshot written before the counts still validates and carries through a failed journal read, its counts unavailable in the core's projection
test('an old snapshot without counts: valid, carried, the counts unknown', () => {
  const old = structuredClone(snapshotOf(ROWS));
  for (const c of old.status.trains[0].cars) {
    if (c.tests) for (const k of ['total', 'passed']) delete c.tests[k];
    for (const r of c.test_runs) for (const k of ['total', 'passed']) delete r[k];
  }
  assert.deepEqual(validateSnapshot(old), []);
  const carried = snapshotOf(null, old);
  assert.equal(carried.status.trains[0].cars[0].tests.total, undefined);
  assert.ok(tableOf(carried).cars.every((/** @type {any} */ c) => c.tests_total === null && c.tests_passed === null));
});

// protects: #1657 the merged table's price is the development session plus its reviews, test compute left out, an unknown part keeping the car and the summary unknown; the snapshot's api price keeps its meaning
test('the development-plus-review API price, apart from the API price', () => {
  const snap = snapshotOf(ROWS);
  const price = new Map(snap.status.costs.cars.map((/** @type {any} */ c) => [c.car, c]));
  assert.deepEqual([price.get(31).usd, price.get(31).test_usd, devReviewUsd(price.get(31))], [2.5, 0.9, 1.6], 'the test compute is in the API price, not in this one');
  assert.equal(devReviewUsd(price.get(32)), null, 'no session price: unknown, never the reviews alone');
  const tb = tableOf(snap);
  assert.deepEqual(tb.cars.map((/** @type {any} */ c) => [c.n, c.dev_review_usd]), [[31, 1.6], [32, null], [33, 0.5]]);
  assert.deepEqual(tb.merged_price, { cars: 2, usd: null, unpriced: [32] }, 'one merged car unpriced: the summary is unknown');
  assert.deepEqual(mergedPrice([{ n: 31, state: 'merged', dev_review_usd: 1.6 }, { n: 33, state: 'review', dev_review_usd: null }]), { cars: 1, usd: 1.6, unpriced: [] }, 'a car not merged is not in the summary');
  assert.equal(devReviewUsd({ session_usd: 0, review_usd: 0 }), 0, 'a known zero stays zero');
});

// protects: #1657 the held tail is read by plain string tests (semgrep detect-redos), each step of the list and the train it names, a long hostile line in linear time
test("the first unmet condition: a held tail's train without a backtracking pattern", () => {
  const tail = (/** @type {string} */ said) => firstUnmet(`red: 5. ${said}`, null);
  assert.deepEqual([tail('#17, #18, a manual tail of #16, holds the next train').kind, tail('#17, #18, a manual tail of #16, holds the next train').issue], ['tail', 16]);
  assert.deepEqual([tail('#17, a manual tail of #16').issue, tail('no open manual tail of #16').kind, tail('#17, x, a manual tail of #16').kind], [16, 'migrations', 'migrations']);
  const started = Date.now();
  assert.equal(tail(`${'#1, '.repeat(50_000)}#1 a manual tail`).kind, 'migrations');
  assert.ok(Date.now() - started < 1000);
});

// protects: #1657 the core's fixture carries both figures on its car rows, the board's API price beside them unchanged
test("the core's fixture: test counts and the development-plus-review price on the car rows", () => {
  const ix = indexOf(fixture);
  const tb = carTable(fixture, ix.trainOf.get(9102), undefined, ix);
  assert.deepEqual(tb.cars.map((/** @type {any} */ c) => [c.n, c.tests, c.tests_total, c.tests_passed, c.dev_review_usd]), [[9123, 'PASSED', 40, 40, 1.6], [9124, 'PASSED', null, null, null], [9125, 'FAILED', 40, 38, 2.75]]);
  assert.deepEqual(tb.merged_price, { cars: 3, usd: null, unpriced: [9124] });
  assert.deepEqual(carTable(fixture, ix.trainOf.get(9101), undefined, ix).merged_price, { cars: 2, usd: 1.95, unpriced: [] });
  assert.deepEqual([tb.cars.map((/** @type {any} */ c) => c.api), tb.totals.api], [[4, 4, 4], 12], "the board's API price keeps its meaning");
});
