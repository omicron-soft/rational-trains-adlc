import assert from 'node:assert/strict';
import test from 'node:test';

import { telemetryView } from '../../train/ops/core/telemetry.mjs';

const view = (trains) => telemetryView({ calls: { scorecard: { ok: true, data: { trains }, ms: 1 } } }).scorecard;
const train = (n, o = {}) => ({ train_issue: n, release_version: `0.7.${n - 9000}`, cars: 3, merged: 3, ...o });
const cell = (sc, n, key) => sc.rows.find((r) => r.n === n).cells[key];

// protects: a figure compared with the train just before when that train did not measure it
test('prev is the newest older train that has the figure, not simply the train before', () => {
  const sc = view([train(9035, { eslint_findings: 10 }), train(9034), train(9033, { eslint_findings: 12 })]);
  assert.deepEqual(cell(sc, 9035, 'eslint_findings'), { v: 10, prev: 12, prev_version: '0.7.33', prev_n: 9033, state: 'better' });
  assert.deepEqual(cell(sc, 9034, 'eslint_findings'), { v: null, prev: 12, prev_version: '0.7.33', prev_n: 9033, state: null });
});

// protects: a colour where the drawn figures read the same, or none where they differ
test('the state compares as shown: 0.23% against 0.24% is better, 0.2% against 0.2% and 78% against 78% the same', () => {
  const sc = view([train(9035, { duplication_pct: 0.23, sonnet_precision: 0.781 }), train(9034, { duplication_pct: 0.24, sonnet_precision: 0.779 }), train(9033, { duplication_pct: 0.2 }), train(9032, { duplication_pct: 0.2 })]);
  assert.equal(cell(sc, 9035, 'duplication_pct').state, 'better');
  assert.equal(cell(sc, 9034, 'duplication_pct').state, 'worse');
  assert.equal(cell(sc, 9033, 'duplication_pct').state, null);
  assert.equal(cell(sc, 9035, 'sonnet_precision').state, null);
  assert.deepEqual(sc.rows[0].better, ['duplicated']);
});

// protects: a tool's new rules read as the code's gain or loss, and counted worse
test('a count of 20 or more that changes 3x or more is a jump, under 20 is not, and a jump is not in the worse list', () => {
  const sc = view([
    train(9036, { eslint_findings: 2600, eslint_findings_worse: false }),
    train(9035, { eslint_findings: 7964, eslint_findings_worse: true, unused_exports: 30, unused_exports_worse: true, rounds_per_car_worse: true }),
    train(9034, { eslint_findings: 2500, unused_exports: 10 }),
  ]);
  assert.equal(cell(sc, 9036, 'eslint_findings').state, 'jump');
  assert.equal(cell(sc, 9035, 'eslint_findings').state, 'jump');
  assert.equal(cell(sc, 9035, 'unused_exports').state, 'worse', '10 is under 20');
  assert.deepEqual(sc.rows[1].worse, ['unused exports', 'review rounds per car']);
  assert.deepEqual(view([train(9035, { eslint_findings: 59 }), train(9034, { eslint_findings: 20 })]).rows[0].cells.eslint_findings.state, 'worse', 'under 3x');
});

// protects: vulnerable deps read from one severity alone, or 0 where neither was measured
test('osv_bad is osv_high plus osv_critical, null when both are', () => {
  const sc = view([train(9036, { osv_high: 2, osv_critical: 1 }), train(9035, { osv_high: null, osv_critical: 4 }), train(9034, { osv_high: null, osv_critical: null })]);
  assert.deepEqual(sc.rows.map((r) => r.cells.osv_bad.v), [3, 4, null]);
});

// protects: an empty column drawn, a coverage figure lost once it arrives, or the line in the wrong order
test('the columns: only those the newest ten have, empty from the three coverage figures, the line oldest to newest', () => {
  const trains = Array.from({ length: 12 }, (_, i) => train(9050 - i, { eslint_findings: 100 - i, semgrep_findings: i >= 10 ? 5 : null, ...(i === 0 ? { coverage_lines_pct: 71.5 } : {}) }));
  const sc = view(trains);
  const keys = sc.figures.map((f) => f.key);
  assert.ok(keys.includes('eslint_findings') && keys.includes('coverage_lines_pct'));
  assert.ok(!keys.includes('semgrep_findings'), 'only the two oldest trains have semgrep');
  assert.deepEqual(sc.empty, ['branches covered', 'type checked']);
  const eslint = sc.figures.find((f) => f.key === 'eslint_findings');
  assert.deepEqual(eslint.spark.map((p) => p.v), [91, 92, 93, 94, 95, 96, 97, 98, 99, 100]);
  assert.equal(eslint.dot, 'worse', 'the newest, 100, against 99');
  assert.equal(sc.figures.find((f) => f.key === 'coverage_lines_pct').dot, null, 'measured coverage after none before: nothing to compare');
  assert.deepEqual([sc.rows.length, sc.shown, sc.trains, sc.v2], [12, 10, 12, true]);
  assert.deepEqual(view(trains.slice(1)).empty, ['lines covered', 'branches covered', 'type checked']);
});

// protects: a severity's worse mark counted under its count's new baseline, or a red count beside a cell drawn the same
test("the worse list leaves out a jump's parts and a figure drawn the same as before", () => {
  const sc = view([
    train(9036, { semgrep_findings: 100, semgrep_findings_worse: true, semgrep_warning_worse: true, duplication_pct: 0.2301, duplication_pct_worse: true, osv_high: 1, osv_high_worse: true }),
    train(9035, { semgrep_findings: 30, duplication_pct: 0.2299, osv_high: 0 }),
  ]);
  assert.deepEqual(sc.rows[0].worse, ['vulnerable deps (high)']);
});

// protects: the running train read as a release, a train released more than once drawn as running, or a read that failed drawn as an empty Scorecard
test('the running train has no release version and is running; an unread tool keeps its error', () => {
  const sc = view([train(9037, { release_version: null, released: false }), train(9036, { release_version: null }), train(9035, { release_version: null, released: true }), train(9034)]);
  assert.deepEqual(sc.rows.map((r) => r.running), [true, true, false, false]);
  const unread = telemetryView({ calls: { scorecard: { ok: false, error: 'v_train_scorecard: not found' } } }).scorecard;
  assert.deepEqual([unread.ok, unread.error, unread.rows, unread.empty], [false, 'v_train_scorecard: not found', [], []]);
});
