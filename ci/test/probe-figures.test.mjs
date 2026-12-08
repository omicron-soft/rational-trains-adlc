// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { decide, GAP_MS, pushText, STATE_SQL } from '../../quality/probe.mjs';
import { productRoot, systemPrefix } from '../../lib/system-root.mjs';

const root = productRoot();
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const code = (file) => read(file).replace(/^\s*--.*$/gm, '');
const MIN = 60_000;
const fail = { target: 'app', ok: false, status: 503, latency_ms: 1, reason: 'status 503, expected 200' };
const ok = { ...fail, ok: true, status: 200, reason: null };

test('#2095 a failure after an undelivered up is a second outage', () => {
  const down = { fails: 0, since: null, pushed: 'down', downSince: 0 };
  assert.deepEqual(decide(ok, down, 30 * MIN), { push: 'up', since: 0, restoredAt: 30 * MIN }, 'the first up');
  const recovered = { ...down, upAt: 30 * MIN };
  assert.equal(decide(fail, { ...recovered, fails: 0 }, 35 * MIN), null, 'one failure is no outage');
  assert.deepEqual(decide(fail, { ...recovered, fails: 1, since: 35 * MIN }, 40 * MIN), { push: 'down', since: 35 * MIN }, 'the second outage');
  assert.deepEqual(decide(ok, { ...recovered, fails: 1, since: 35 * MIN }, 45 * MIN), { push: 'up', since: 0, restoredAt: 30 * MIN }, 'the owed up, retried');
  assert.equal(pushText('up', ok, 0, 30 * MIN), 'probe: app is up again after 30 min down (since 1970-01-01 00:00 UTC)');
  assert.equal(decide(fail, { ...down, fails: 3, since: 0, upAt: null }, 45 * MIN), null, 'no success since the down: still the same outage');
});

test('#2095 a probe gap starts the streak again', () => {
  const once = { fails: 1, since: 0, pushed: null, downSince: null, lastAt: 0 };
  assert.equal(decide(fail, once, 120 * MIN), null, 'a failure, two hours with no run, a failure: no outage');
  assert.deepEqual(decide(fail, { ...once, lastAt: 115 * MIN }, 120 * MIN), { push: 'down', since: 0 }, 'two in a row');
  const down = { fails: 3, since: 0, pushed: 'down', downSince: 0, lastAt: 10 * MIN };
  assert.equal(decide(fail, down, 120 * MIN), null, 'the first failure after the gap is one');
  assert.deepEqual(decide(fail, { ...down, fails: 1, since: 120 * MIN, gapped: true, lastAt: 120 * MIN }, 125 * MIN), { push: 'down', since: 120 * MIN }, 'the second is a new outage');
  assert.equal(decide(fail, { ...down, lastAt: 115 * MIN }, 120 * MIN), null, 'no gap: still the announced outage');
});

test('#2095 a probe gap ends an outage, and the scorecard measures by the same gap', () => {
  const incidents = code(`${systemPrefix()}quality/views/v_incidents.sql`);
  assert.match(incidents, /LAG\(recorded_at\) OVER \(PARTITION BY repo, target ORDER BY recorded_at\), MILLISECOND\) > 15 \* 60 \* 1000, FALSE\) AS after_gap/);
  assert.match(incidents, /COUNTIF\(ok OR after_gap\) OVER/);
  assert.match(incidents, /WHERE ok AND NOT after_gap\n/);
  const scorecard = code(`${systemPrefix()}quality/views/v_train_scorecard.sql`);
  assert.match(scorecard, /kind = 'probe' AND TIMESTAMP_DIFF\(next_at, ts, MILLISECOND\) > 15 \* 60 \* 1000/);
  assert.match(scorecard, /TIMESTAMP_SUB\(t\.released_at, INTERVAL 15 MINUTE\)/);
});

test('#2095 measured only where the probe covered the window', () => {
  const scorecard = code(`${systemPrefix()}quality/views/v_train_scorecard.sql`);
  assert.ok(scorecard.includes('w.probe_runs > 0 AND w.probe_first_at <= w.train.released_at AND (CURRENT_TIMESTAMP() < TIMESTAMP_ADD(w.train.released_at, INTERVAL 7 DAY) OR w.unwatched_s <= 7 * 86400 / 100) AS counted'));
  assert.ok(scorecard.includes("WHEN NOT t.counted THEN 'partly watched'"));
  assert.ok(scorecard.includes('IF(t.counted, IFNULL(t.outages, 0), NULL) AS prod_outages'));
  assert.doesNotMatch(scorecard, /\bt\.probe_runs\b/, 'one run is not a measured window');
  assert.match(read('docs/designs/quality-metrics.md'), /`partly watched` \(the probe's gaps/);
});

test('#2136 an up behind a probe gap has no length, a retried one keeps its own', () => {
  const down = { fails: 2, since: 5 * MIN, pushed: 'down', downSince: 5 * MIN, upAt: null, gapped: false, lastAt: 10 * MIN };
  assert.deepEqual(decide(ok, down, 120 * MIN), { push: 'up', since: 5 * MIN, restoredAt: null }, 'the stop came before the first success');
  assert.deepEqual(decide(ok, down, 15 * MIN), { push: 'up', since: 5 * MIN, restoredAt: 15 * MIN }, 'no gap: timed');
  const owed = { ...down, fails: 0, upAt: 120 * MIN, gapped: true, lastAt: 120 * MIN };
  assert.deepEqual(decide(ok, owed, 125 * MIN), { push: 'up', since: 5 * MIN, restoredAt: null }, 'retried: still unknown');
  const seen = { ...down, fails: 0, upAt: 15 * MIN, gapped: false, lastAt: 15 * MIN };
  assert.deepEqual(decide(ok, seen, 120 * MIN), { push: 'up', since: 5 * MIN, restoredAt: 15 * MIN }, 'a gap after the success leaves it timed');
  assert.equal(pushText('up', ok, 5 * MIN, null), 'probe: app is up again after an unknown time down (since 1970-01-01 00:05 UTC; the probe had a gap)');
  assert.match(STATE_SQL, /MIN\(IF\(m\.after_gap, m\.recorded_at, NULL\)\) AS gap_at/);
  assert.match(STATE_SQL, /r\.gap_at IS NOT NULL AND \(r\.up_at IS NULL OR r\.gap_at <= r\.up_at\) AS gapped/, 'only a gap up to the first success');
});

test('#2136 the gap is more than 15 minutes to the millisecond, in JavaScript and SQL alike', () => {
  const once = { fails: 1, since: 0, pushed: null, downSince: null, lastAt: 0 };
  assert.deepEqual(decide(fail, once, GAP_MS), { push: 'down', since: 0 }, '900 s: in a row');
  assert.equal(decide(fail, once, GAP_MS + 500), null, '900.5 s: a gap');
  const diffs = [STATE_SQL, code(`${systemPrefix()}quality/views/v_incidents.sql`), code(`${systemPrefix()}quality/views/v_train_scorecard.sql`)]
    .flatMap((sql) => [...sql.matchAll(/TIMESTAMP_DIFF\(([^()]|\([^()]*\))*\) > [^,]+/g)].map((m) => m[0]));
  assert.equal(diffs.length, 3, diffs.join('\n'));
  for (const diff of diffs) {
    const [, unit, bound] = diff.match(/, (\w+)\) > (.+)$/);
    assert.equal(unit, 'MILLISECOND', diff);
    assert.equal(bound.split(' * ').reduce((n, f) => n * Number(f), 1), GAP_MS, diff);
  }
});
