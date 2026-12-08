import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { REPO } from '../../lib/test-names.mjs';
import { fixtureJournal } from '../../quality/check-views/sqlite.mjs';
import { CHECKPOINT, checkFreshness, freshnessVerdicts, staleDays, STALE_DAYS } from '../../quality/check-views/freshness.mjs';

const NOW = Date.parse('2026-11-13T06:00:00Z');
const DAY = 86_400_000;
const at = (daysAgo) => new Date(NOW - daysAgo * DAY).toISOString();
const SHA = 'a'.repeat(40);
const OTHER = 'other-owner/other-repo';

const commit = (sha, committedDaysAgo, repo = REPO) => ({ sha, path: null, committed_at: at(committedDaysAgo), recorded_at: at(committedDaysAgo), source: 'backfill', repo });
const mark = (head, daysAgo, repo = REPO) => ({ key: CHECKPOINT, value: head, recorded_at: at(daysAgo), repo });
const coverage = (daysAgo, repo = REPO) => ({ run_id: `r-${daysAgo}-${repo}`, recorded_at: at(daysAgo), started_at: at(daysAgo), source: 'cloud', verdict: 'PASSED', from_summary: true, branch: 'main', coverage_lines_pct: 80, repo });

/** checkFreshness over a SQLite journal of `rows`: each line it says, with its verdict. */
const check = async (rows, o = {}) => {
  const db = fixtureJournal({ rows });
  const said = [];
  try {
    await checkFreshness({ run: async (sql, params = null) => db.query(sql, params), say: (ok, line) => said.push([ok, line]), now: NOW, tests: true, ...o });
  } finally {
    db.close();
  }
  return said;
};
const verdicts = (said) => said.map(([ok]) => ok);

// protects: a quiet main read as a stale journal, its commits' old dates taken for a collection that stopped (#1071)
test('#1071 an unchanged main past the limit is fresh while its collection runs', async () => {
  const said = await check({ main_commits: [commit(SHA, 30)], journal_identity: [mark(SHA, 0.5)], test_runs: [coverage(1)] });
  assert.deepEqual(verdicts(said), [true, true], JSON.stringify(said));
  assert.match(said[0][1], /^freshness of main_commits: collected on 2026-11-12 at aaaaaaaa, within 4 days$/);
});

// protects: a collection that stopped, never ran, or stopped short of its head reading as live figures (#1071)
test('#1071 a failed, a missing and a short collection each fail, naming the table and its date', async () => {
  const failed = await check({ main_commits: [commit(SHA, 6)], journal_identity: [mark(SHA, 6), mark(SHA, 9)], test_runs: [coverage(1)] });
  assert.deepEqual(verdicts(failed), [false, true]);
  assert.match(failed[0][1], /main_commits: its last completed collection was on 2026-11-07 \(main at aaaaaaaa\), 6 days ago, past the 4-day limit/);

  const missing = await check({ main_commits: [commit(SHA, 1)], test_runs: [coverage(1)] });
  assert.deepEqual(verdicts(missing), [false, true]);
  assert.match(missing[0][1], new RegExp(`main_commits: no completed collection is recorded for this repository \\(journal_identity ${CHECKPOINT}\\): the nightly journal step has never finished here`));

  const short = await check({ main_commits: [commit(SHA, 1)], journal_identity: [mark('b'.repeat(40), 0)], test_runs: [coverage(1)] });
  assert.deepEqual(verdicts(short), [false, true]);
  assert.match(short[0][1], /recorded main at bbbbbbbb, which is not among its loaded commits/);
});

// protects: the site's coverage figure served from an old build with no check failing (#1071)
test('#1071 a stale or missing coverage build fails; a product with no tests has none to be fresh', async () => {
  const fresh = { main_commits: [commit(SHA, 1)], journal_identity: [mark(SHA, 0)] };
  const stale = await check({ ...fresh, test_runs: [coverage(10)] });
  assert.deepEqual(verdicts(stale), [true, false]);
  assert.match(stale[1][1], /test_runs: its newest coverage build on main is from 2026-11-03, 10 days ago, past the 4-day limit/);
  assert.deepEqual(verdicts(await check({ ...fresh, test_runs: [coverage(10)] }, { days: '12' })), [true, true], 'the limit is --stale-days');
  assert.deepEqual(verdicts(await check({ ...fresh, test_runs: [{ ...coverage(0), branch: 'train/0.7.27' }] })), [true, false], "a train branch's build is not main's");
  assert.deepEqual(verdicts(await check(fresh, { tests: false })), [true, null]);
});

// protects: a nightly that runs but records no coverage figure (system lanes only, no Vitest summary) failing freshness on every run (#1081)
test('#1081 a main coverage build with no coverage figure is fresh by its date, and stale only when old', async () => {
  const fresh = { main_commits: [commit(SHA, 1)], journal_identity: [mark(SHA, 0)] };
  const figureless = (daysAgo) => ({ ...coverage(daysAgo), coverage_lines_pct: null, coverage_build: true, label: 'coverage-daily' });
  const recent = await check({ ...fresh, test_runs: [figureless(1)] });
  assert.deepEqual(verdicts(recent), [true, true], JSON.stringify(recent));
  assert.match(recent[1][1], /test_runs: its newest coverage build on main is from 2026-11-12, within 4 days/);
  const old = await check({ ...fresh, test_runs: [figureless(10)] });
  assert.deepEqual(verdicts(old), [true, false]);
  assert.match(old[1][1], /from 2026-11-03, 10 days ago, past the 4-day limit/);
  const notCoverage = await check({ ...fresh, test_runs: [{ ...figureless(0), coverage_build: false }] });
  assert.deepEqual(verdicts(notCoverage), [true, false], 'a figureless run that is no coverage build is not one');
});

// protects: one repository's fresh rows of a shared SHA passing another repository's stale collection (#1071)
test("#1071 two repositories sharing a SHA: each is held to its own checkpoint and coverage, and a NULL repo is the first deployment's", async () => {
  const theirs = { main_commits: [commit(SHA, 1, OTHER)], journal_identity: [mark(SHA, 0, OTHER)], test_runs: [coverage(0, OTHER)] };
  assert.deepEqual(verdicts(await check(theirs)), [false, false], "the other's fresh rows are not this repository's");
  const ours = await check({ main_commits: [commit(SHA, 1), commit(SHA, 1, OTHER)], journal_identity: [mark(SHA, 0), mark(SHA, 9, OTHER)], test_runs: [coverage(0), coverage(9, OTHER)] });
  assert.deepEqual(verdicts(ours), [true, true], "the other's stale rows do not fail this one");
  assert.deepEqual(verdicts(await check({ main_commits: [commit(SHA, 1, null)], journal_identity: [mark(SHA, 0, null)], test_runs: [coverage(0, null)] })), [true, true]);
});

test('#1071 a young installation is no history, never a failure; the limit must be a number of days', () => {
  const none = { checkpoint: null, loaded: false, coverageAt: null };
  assert.deepEqual(freshnessVerdicts(none, { now: NOW, days: 4, collected: '2026-11-11', tests: true }).map(([ok]) => ok), [null, null]);
  assert.deepEqual(freshnessVerdicts(none, { now: NOW, days: 4, collected: '2026-11-01', tests: true }).map(([ok]) => ok), [false, false]);
  assert.equal(staleDays(undefined), STALE_DAYS);
  assert.equal(staleDays('7'), 7);
  for (const bad of ['0', '-1', 'soon']) assert.throws(() => staleDays(bad), /--stale-days is a number of days above 0/);
});
