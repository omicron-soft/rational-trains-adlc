// Imported first: the made-up names, before the code it tests.
import { REPO } from '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { installOf, markRemoved, recordInstall } from '../../lib/files.mjs';
import { checkRows, collectedSince, DATED, expects, HISTORY_FROM, rowsVerdict, trainsLiveVerdict, verdictMark } from '../../quality/check-views/provenance.mjs';
import { BASELINE, BASELINE_FROM, checkBaseline } from '../../quality/railgun-check.mjs';

const ZONE = 'Europe/Berlin';
const VIEWS = [...Object.keys(DATED), 'v_rt_versions', 'v_pr_size'];
const home = () => fs.mkdtempSync(path.join(os.tmpdir(), 'rt-760-'));

/** A journal of the views' live rows: `rows(name)` is its `{ n, since }`, or throws. */
const journal = (rows) => async (sql) => {
  const name = /\.(v_\w+)`/.exec(sql)?.[1];
  return [rows(name)];
};
const lines = () => {
  const said = [];
  return { said, say: (ok, line) => said.push([ok, line]) };
};

// protects: an install's own record is the only thing that makes a journal young; another repository's, a removed one or none keeps the old expectations
test('the collection start is the install record of this repository, never anything else', () => {
  const dir = home();
  recordInstall(dir, 'shop', { repo: REPO.toUpperCase(), id: 'abcd1234', now: new Date('2026-11-08T23:30:00Z') });
  assert.equal(collectedSince(installOf(dir, 'shop'), REPO, ZONE), '2026-11-09', 'the day in the deployment zone');
  assert.equal(collectedSince(installOf(dir, 'shop'), REPO, 'UTC'), '2026-11-08');
  assert.equal(collectedSince(installOf(dir, 'shop'), 'other/repo', ZONE), null, "another repository's record");
  assert.equal(collectedSince(installOf(dir, null), REPO, ZONE), null, 'the first deployment has no record');
  assert.equal(collectedSince(installOf(dir, 'none-here'), REPO, ZONE), null, 'an install from before #674');
  assert.equal(collectedSince({ id: null, repo: REPO, at: 'not a time', removed: null }, REPO, ZONE), null);
  markRemoved(dir, 'shop', new Date('2026-11-09T10:00:00Z'));
  assert.equal(collectedSince(installOf(dir, 'shop'), REPO, ZONE), null, 'a removed install');
  assert.equal(HISTORY_FROM, '2026-10-05');
  assert.equal(BASELINE_FROM, BASELINE.weeks[0].week);
});

// protects: a fresh install's first close-out reads no history, never FAIL, on an empty journal
test('a fresh install with an empty journal: every live-rows check is no history, and the run stays green', async () => {
  const { said, say } = lines();
  await checkRows({ names: VIEWS, query: journal(() => ({ n: 0, since: null })), token: 't', say, collected: '2026-11-08', unmade: () => false });
  assert.equal(said.length, VIEWS.length);
  for (const [ok, line] of said) {
    if (['v_flaky_files', 'v_rt_versions', 'v_incidents', 'v_availability'].some((v) => line.startsWith(`${v}:`))) assert.equal(ok, true, line);
    else assert.equal(ok, null, line);
  }
  assert.ok(said.some(([, l]) => l === 'v_cars: 0 rows: no history, this installation began collecting on 2026-11-08'), said.join('\n'));
  assert.equal(trainsLiveVerdict({ n_rows: 0, differ: 0, bad_state: 0 }, '2026-11-08'), null);
  const base = lines();
  await checkBaseline({ query: async () => assert.fail('the hand baseline is not read'), token: 't', say: base.say, collected: '2026-11-08' });
  assert.deepEqual(base.said.map(([ok]) => ok), [null]);
  assert.equal(verdictMark(null), '➖  ');
});

// protects: a fresh install with its first train's rows reads them, and what it holds wrong still fails
test('a fresh install with rows: history before its start is no history, a broken view still fails', async () => {
  assert.equal(rowsVerdict('v_cars', { n: 3, since: '2026-11-08' }, '2026-11-08'), null, 'rows, but none before its start');
  assert.equal(rowsVerdict('v_car_stages', { n: 3, since: null }, '2026-11-08'), true);
  assert.equal(trainsLiveVerdict({ n_rows: 1, differ: 0, bad_state: 0 }, '2026-11-08'), true);
  assert.equal(trainsLiveVerdict({ n_rows: 1, differ: 1, bad_state: 0 }, '2026-11-08'), false, 'a train that differs is a failure at any age');
  const { said, say } = lines();
  await checkRows({
    names: ['v_cars', 'v_trains', 'v_costs'],
    query: journal((name) => {
      if (name === 'v_costs') throw new Error('Syntax error: Unexpected keyword');
      return { n: 1, since: '2026-11-08' };
    }),
    token: 't',
    say,
    collected: '2026-11-08',
    unmade: () => false,
  });
  assert.deepEqual(said.map(([ok]) => ok), [true, true, false], 'its first train holds it to its start; a query that fails is a failure, whatever the journal');
  assert.match(said[0][1], /^v_cars: 1 rows, from 2026-11-08 \(must reach 2026-11-08\)$/);
});

// protects: #824 L8 a young installation's views reading no history forever, an empty or truncated journal never failing
test('#824 once its first train starts, a young installation is held to its own start', async () => {
  const collected = '2026-11-08';
  assert.equal(rowsVerdict('v_cars', { n: 0, since: null }, collected, '2026-11-10'), false, 'empty after its first train');
  assert.equal(rowsVerdict('v_train_scorecard', { n: 2, since: '2026-11-20' }, collected, '2026-11-10'), false, 'truncated: it starts after its first train');
  assert.equal(rowsVerdict('v_trains', { n: 2, since: '2026-11-10' }, collected, '2026-11-10'), true);
  assert.equal(rowsVerdict('v_costs', { n: 5, since: '2026-11-12' }, collected, '2026-11-10'), true, 'a view not per car or train needs rows only');
  assert.equal(rowsVerdict('v_dora_deploys', { n: 0, since: null }, collected, '2026-11-10'), null, 'nothing released yet is no history');
  assert.equal(rowsVerdict('v_cars', { n: 0, since: null }, collected, null), null, 'no train started yet');
  assert.equal(rowsVerdict('v_flaky_files', { n: 0, since: null }, collected, '2026-11-10'), true, 'empty is still fine');
  const { said, say } = lines();
  await checkRows({ names: ['v_cars', 'v_trains'], query: journal((name) => (name === 'v_trains' ? { n: 1, since: '2026-11-10' } : { n: 0, since: null })), token: 't', say, collected, unmade: () => false });
  assert.deepEqual(said, [[false, 'v_cars: 0 rows, from null (must reach 2026-11-10)'], [true, 'v_trains: 1 rows, from 2026-11-10 (must reach 2026-11-10)']]);
});

// protects: the first deployment's journal, with no install record, is held to its history as before
test('the first deployment, empty or truncated, is held to its history: no record never reads as young', async () => {
  assert.equal(expects(null, '2026-10-05'), true);
  for (const name of ['v_cars', 'v_train_scorecard', 'v_review_latency', 'v_car_stages']) assert.equal(rowsVerdict(name, { n: 0, since: null }, null), false, `${name}, empty`);
  assert.equal(rowsVerdict('v_benchmark', { n: 0, since: null }, null), true, '#866 no benchmark run scored yet');
  for (const name of ['v_cars', 'v_train_scorecard', 'v_review_latency']) assert.equal(rowsVerdict(name, { n: 40, since: '2026-11-01' }, null), false, `${name}, truncated`);
  assert.equal(rowsVerdict('v_cars', { n: 480, since: '2026-10-05' }, null), true, 'as today');
  assert.equal(rowsVerdict('v_coverage_trend', { n: 30, since: '2026-10-08' }, null), false, 'one day short');
  assert.equal(trainsLiveVerdict({ n_rows: 0, differ: 0, bad_state: 0 }, null), false);
  const { said, say } = lines();
  await checkBaseline({ query: async () => [], token: 't', say, collected: null, repo: 'example-owner/example-repo' });
  assert.equal(said.length, 1);
  assert.equal(said[0][0], false, said[0][1]);
  assert.match(said[0][1], /cars 818: no row/);
});

// protects: a record that predates the history the views ask for keeps every assertion, and a WAIT stays a WAIT
test('an install recorded before the history began is held to it; a view not made yet waits', async () => {
  assert.equal(rowsVerdict('v_cars', { n: 0, since: null }, '2026-10-01'), false);
  assert.equal(rowsVerdict('v_coverage_trend', { n: 2, since: '2026-10-09' }, '2026-10-06'), false, 'its start is before the view asks from');
  assert.equal(rowsVerdict('v_coverage_trend', { n: 2, since: '2026-10-09' }, '2026-10-08'), null, 'and after it, no history');
  const { said, say } = lines();
  const logged = [];
  const log = console.log;
  console.log = (line) => logged.push(line);
  try {
    await checkRows({ names: ['v_cars'], query: async () => { throw new Error('Not found'); }, token: 't', say, collected: '2026-10-01', unmade: () => true });
  } finally {
    console.log = log;
  }
  assert.deepEqual(said, []);
  assert.match(logged[0], /^WAIT {2}v_cars: not made yet/);
});
