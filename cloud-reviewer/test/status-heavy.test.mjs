// The status MCP's heavy views (#1599): read on the local copy in a bounded child, answered from BigQuery past its budget.
// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { HEAVY_BUDGET, HEAVY_DEADLINE_MS, HEAVY_HOLD_MS, heavyViewsOf } from '../../quality/bounded-read.mjs';
import { statusTools } from '../../train/status/mcp-server.mjs';

const AT = '2026-11-01T10:00:00.000Z';

/** @typedef {Record<string, any>} Answer */
/**
 * The local copy read, BigQuery written; every read logged, the heavy views' in a stand-in child. `over` names the views
 * past their budget there; `wait` delays a view's local read (ms), `cloud` every BigQuery read.
 * @param {{ write?: 'bigquery' | 'sqlite', over?: string[], wait?: Record<string, number>, cloud?: number, at?: { ms: number }, deadlineMs?: number }} [o]
 */
async function heavyTools({ write = 'bigquery', over = [], wait = {}, cloud = 0, at = { ms: Date.parse(AT) }, deadlineMs = undefined } = {}) {
  /** @type {{ in: string, view: string, token: string, from?: string, budget?: any }[]} */
  const log = [];
  const viewIn = (/** @type {any} */ sql) => heavyViewsOf(sql)[0] ?? /`\{\{project\}\}\.\{\{dataset\}\}\.(\w+)`/.exec(String(sql))?.[1] ?? '?';
  const slow = (/** @type {number} */ ms) => new Promise((r) => setTimeout(r, ms));
  const rowsOf = (/** @type {string} */ view, /** @type {string} */ src) => (heavyViewsOf(view).length ? [{ train_issue: '9', view, src }] : []);
  const journal = {
    readStore: () => /** @type {const} */ ('sqlite'),
    writeStore: () => write,
    readToken: (/** @type {any} */ o) => (o?.from === 'write' && write === 'bigquery' ? 'gcloud-token' : 'sqlite'),
    freshness: (/** @type {any} */ { store }) => ({ store, synced_at: write === 'bigquery' ? AT : null, stale: false, why: null }),
    journalName: (/** @type {string} */ table, /** @type {any} */ o) => (o?.from === 'write' ? `\`example_dataset.${table}\`` : `\`${table}\` in the SQLite journal`),
    readOnlyQuery: async (/** @type {any} */ sql, /** @type {any} */ o) => {
      const view = viewIn(sql);
      log.push({ in: o.from === 'write' ? 'bigquery' : 'process', view, token: o.token, from: o.from });
      await slow(o.from === 'write' ? cloud : (wait[view] ?? 0));
      return rowsOf(view, o.from === 'write' ? 'bigquery' : 'sqlite');
    },
  };
  const read = /** @type {any} */ (async (/** @type {any} */ { name, args, budget }) => {
    const view = viewIn(args.sql);
    log.push({ in: `child:${name}`, view, token: args.token, budget });
    await slow(wait[view] ?? 0);
    if (over.includes(view)) throw new Error('over its 512 MB budget, stopped');
    return rowsOf(view, 'sqlite');
  });
  const tools = await statusTools({ now: () => new Date(at.ms), journal: /** @type {any} */ (journal), read, deadlineMs });
  return { log, call: async (/** @type {string} */ name, /** @type {Answer} */ args = {}) => /** @type {Answer} */ (await tools.call(name, args)) };
}

// protects: a heavy view read in the status MCP's own process on the local copy, the 5.4 GB of 2026-11-23
test('#1599 scorecard on the local copy goes through the bounded read, never in-process; a non-heavy read stays in-process', async () => {
  const { log, call } = await heavyTools();
  const got = await call('scorecard');
  assert.deepEqual(log.filter((l) => l.view === 'v_train_scorecard').map((l) => [l.in, l.token, l.budget]), [['child:readOnlyRows', 'sqlite', HEAVY_BUDGET]]);
  assert.deepEqual([got.journal.store, got.journal.why, got.trains.map((/** @type {Answer} */ r) => r.src)], ['sqlite', null, ['sqlite']]);
  log.length = 0;
  await call('cost_per_car', { train: 900 });
  assert.deepEqual(log.map((l) => `${l.in} ${l.view}`), ['process cars_latest']);
  log.length = 0;
  await call('board', { train: 900 });
  const where = Object.fromEntries(log.map((l) => [l.view, l.in]));
  assert.deepEqual([where.v_trains, where.trains_latest], ['child:readOnlyRows', 'process'], "v_trains by its measure on the owner's journal, 619 MB");
});

// protects: a view over its budget shown as empty, or read from BigQuery with the local copy's token
test('#1599 a fuse error is answered from BigQuery with its why; within the hold BigQuery is read directly, after it the copy again', async () => {
  const at = { ms: Date.parse(AT) };
  const { log, call } = await heavyTools({ over: ['v_train_scorecard'], at });
  const first = await call('scorecard', { train: 9 });
  assert.deepEqual([first.journal.store, first.journal.read, first.trains.map((/** @type {Answer} */ r) => r.src)], ['bigquery', '`example_dataset.v_train_scorecard`', ['bigquery']]);
  assert.equal(first.journal.why, "the local copy's v_train_scorecard is over its budget (over its 512 MB budget, stopped): read from BigQuery");
  at.ms += HEAVY_HOLD_MS - 1;
  const held = await call('scorecard');
  assert.equal(held.journal.store, 'bigquery');
  assert.deepEqual(log.map((l) => l.in), ['child:readOnlyRows', 'bigquery', 'bigquery'], 'the second call never tried the copy');
  at.ms += 2;
  await call('scorecard');
  assert.equal(log.at(-2)?.in, 'child:readOnlyRows', 'the hold ended');
  assert.ok(log.filter((l) => l.in === 'bigquery').every((l) => l.token === 'gcloud-token' && l.from === 'write'), "every BigQuery read the write store's token, never 'sqlite'");
});

// protects: a group mixing two stores, or a held view's group read on the copy first (the grill, G2)
test('#1599 railgun and train_figures: one member over its budget sends the whole group to BigQuery, held for the next call', async () => {
  const { log, call } = await heavyTools({ over: ['v_railgun'] });
  const speed = await call('railgun', { train: 9 });
  assert.deepEqual([speed.journal.store, speed.journal.read, [...speed.trains, ...speed.cars].map((/** @type {Answer} */ r) => r.src)], ['bigquery', ['`example_dataset.v_railgun_trains`', '`example_dataset.v_railgun`'], ['bigquery', 'bigquery']]);
  assert.equal(speed.journal.why, "the local copy's v_railgun is over its budget (over its 512 MB budget, stopped): read from BigQuery");
  assert.deepEqual(log.map((l) => `${l.in} ${l.view}`), ['child:readOnlyRows v_railgun_trains', 'child:readOnlyRows v_railgun', 'bigquery v_railgun_trains', 'bigquery v_railgun'], "the local member's rows dropped, the group read again");
  log.length = 0;
  const figures = await call('train_figures', { train: 9 });
  assert.deepEqual([figures.railgun.journal.store, figures.railgun.journal.why, figures.review_yield.journal.store], ['bigquery', speed.journal.why, 'sqlite']);
  assert.deepEqual(log.filter((l) => heavyViewsOf(l.view).length).map((l) => `${l.in} ${l.view}`).sort(), ['bigquery v_railgun', 'bigquery v_railgun_trains', 'child:readOnlyRows v_reviewer_stats', 'child:readOnlyRows v_trains']);
});

// protects: a journal written here shown as 0, or a budget refusal with no reason
test('#1599 with the journal written here, a view over its budget answers no rows, not measured, with its why', async () => {
  const { log, call } = await heavyTools({ write: 'sqlite', over: ['v_reviewer_stats', 'v_railgun'] });
  const yields = await call('review_yield', { train: 9 });
  assert.deepEqual([yields.reviewers, yields.journal.store, yields.journal.measured], [[], 'sqlite', false]);
  assert.equal(yields.journal.why, "the SQLite journal's v_reviewer_stats is over its budget (over its 512 MB budget, stopped), and there is no BigQuery journal to read it from");
  const speed = await call('railgun', { train: 9 });
  assert.deepEqual([speed.trains.map((/** @type {Answer} */ r) => r.src), speed.cars, speed.journal.measured], [['sqlite'], [], false]);
  assert.ok(!log.some((l) => l.in === 'bigquery'));
});

// protects: a board or a review window built from a group a member left unmeasured, shown as whole (S1, S2 of PR #1603)
test('#1599 the board and review_yield say when a member of their group was not measured', async () => {
  const lite = await heavyTools({ write: 'sqlite', over: ['v_trains'] });
  const board = await lite.call('board', {});
  assert.deepEqual([board.journal.measured, board.journal.why], [false, "the SQLite journal's v_trains is over its budget (over its 512 MB budget, stopped), and there is no BigQuery journal to read it from"]);
  const window = (await lite.call('review_yield')).window;
  assert.deepEqual([window.older_trains_left_out, window.why], [null, board.journal.why]);
  const cloud = await heavyTools({ over: ['v_trains'] });
  const moved = await cloud.call('board', {});
  assert.deepEqual([moved.journal.store, moved.journal.measured, moved.journal.why], ['sqlite', undefined, "the local copy's v_trains is over its budget (over its 512 MB budget, stopped): read from BigQuery"]);
});

// protects: a cold grouped read the server gives up on before it can answer (the grill, G3)
test('#1599 cold railgun and train_figures within the deadline: one member just under 45 s, one past it, both again 60 s on BigQuery', async () => {
  assert.ok(HEAVY_DEADLINE_MS > 2 * HEAVY_BUDGET.ms + 2 * 60_000, 'the case below, in real time');
  const scale = 1 / 200;
  const cold = { over: ['v_railgun'], wait: { v_railgun_trains: 44_000 * scale, v_railgun: HEAVY_BUDGET.ms * scale }, cloud: 60_000 * scale };
  const within = await heavyTools({ ...cold, deadlineMs: HEAVY_DEADLINE_MS * scale * 4 });
  assert.equal((await within.call('railgun', { train: 9 })).journal.store, 'bigquery');
  const fresh = await heavyTools({ ...cold, deadlineMs: HEAVY_DEADLINE_MS * scale * 4 });
  assert.equal((await fresh.call('train_figures', { train: 9 })).railgun.journal.store, 'bigquery');
  const short = await heavyTools({ ...cold, deadlineMs: 50 });
  await assert.rejects(short.call('railgun', { train: 9 }), /the journal gave no answer in 0\.05 s/);
  assert.match((await short.call('train_figures', { train: 9 })).railgun.why, /the journal gave no answer in 0\.05 s/);
});
