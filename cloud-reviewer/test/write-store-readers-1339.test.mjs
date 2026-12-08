import { test } from 'node:test';
import assert from 'node:assert/strict';

import { querySync } from '../../quality/journal-sync.mjs';
import { recordDoneOnce } from '../../quality/prod-verify.mjs';
import { seenHead } from '../../quality/railgun.mjs';
import { readJournal as readReadings } from '../../quality/reliability.mjs';
import { repairPrices } from '../../quality/backfill-test-runs.mjs';
import { moveStatus, readStatus, statusEvent } from '../../quality/statuses.mjs';

const lagging = (/** @type {any[]} */ fresh, /** @type {any[]} */ stale) => async (/** @type {string} */ _sql, /** @type {any} */ o) => (o?.from === 'write' ? fresh : stale);

// protects: a repeated release verification that misses its first Done in the copy and writes a second, later one
test('the Done once: a Done the write store holds is not written again while the copy lags', async () => {
  const row = statusEvent({ issue: 9, status: 'Done', ts: '2026-11-20T10:00:00Z', source: 'prod-verify', key: 'release:0.7.34' });
  const queryImpl = lagging([{ event_id: row.event_id }], []);
  const done = await recordDoneOnce(row, { queryImpl, recordImpl: async () => assert.fail('a second Done'), token: () => 't' });
  assert.deepEqual(done, { written: false, warning: null });
});

// protects: with no board, a Done moved again from a Status a read-store reader cached, its release time rewritten
test('with no board a move decides from the write store, never a Status a lagging read cached', async () => {
  const issue = 9339;
  const copy = (/** @type {string} */ sql) => (sql.includes(`'#${issue}'`) ? [{ detail: `#${issue}`, stage: 'status_ready', ts: '2026-11-20T09:00:00Z' }] : []);
  const store = (/** @type {string} */ sql) => (sql.includes(`'#${issue}'`) ? [{ detail: `#${issue}`, stage: 'status_done', ts: '2026-11-20T10:00:00Z' }] : []);
  assert.equal(readStatus(issue, { on: false, read: copy }).status, 'Ready for Deployment', 'a reader cached the copy');
  const rows = [];
  const moved = await moveStatus(issue, 'Done', { on: false, read: store, recordImpl: async (t) => (rows.push(...t.car_events), { ok: true }), source: 'prod-verify', key: 'release:0.7.34' });
  assert.deepEqual([moved, rows], [{ ok: true, moved: false, from: 'Done', to: 'Done' }, []]);
  const args = [];
  querySync('SELECT 1', { from: 'write', spawn: /** @type {any} */ ((/** @type {string} */ _node, /** @type {string[]} */ a) => (args.push(a.slice(1)), { status: 0, stdout: '[]\n' })) });
  assert.deepEqual(args, [['--query', '--from-write']]);
});

// protects: a collector re-collecting what the write store already holds because the copy has not pulled it yet
test('the collections: a fact already recorded is not collected again from a lagging copy', async () => {
  assert.deepEqual(await seenHead(1339, 'a'.repeat(40), { queryImpl: lagging([{ diffs: '3', commits: '2' }], [{ diffs: '0', commits: '0' }]), tokenImpl: () => 't' }), { diffs: 3, commits: 2 });
  const unpriced = [{ run_id: 'r1', build_id: 'b1', verdict: 'PASSED', cost_usd: null }];
  const described = [];
  const prices = await repairPrices({ token: 't', queryImpl: lagging([], unpriced), describe: (id) => (described.push(id), ''), write: async () => assert.fail('a price written again'), recordImpl: async () => assert.fail('a cost row rewritten') });
  assert.deepEqual([described, prices.priced.size, prices.unknown, prices.cars], [[], 0, [], []], 'a run the write store holds priced is not asked for again');
  const readings = [{ train_issue: '1296', ts: '2026-11-20T00:00:00Z' }];
  assert.deepEqual((await readReadings({ token: 't', queryImpl: lagging(readings, []) })).readings, readings);
});
