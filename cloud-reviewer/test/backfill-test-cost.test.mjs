import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { config } from '../../lib/config.mjs';
import { PRICE_CAP, PRICE_LIMIT_MS, priceRuns, pricesCli, repairPrices, repricedCostRow } from '../../quality/backfill-test-runs.mjs';
import { fixtureJournal } from '../../quality/check-views/sqlite.mjs';
import { FIELDS, projectFields } from '../../quality/project-fields.mjs';
import { expandTwin, loadTwins, readTwin } from '../../quality/sqlite-views.mjs';

process.env.RT_GCP_PROJECT = 'none';

const REPO = config().repo;
const DESCRIBE = '2026-10-15T10:00:00.123Z 2026-10-15T10:00:50.623Z 2026-10-15T10:03:20.623Z\tE2_HIGHCPU_8\n';
const PRICE = '0.067';
const describe = (id) => {
  if (id === 'b-gone') throw new Error('NOT_FOUND');
  return DESCRIBE;
};
const TWINS = ['car_identity', 'test_runs_latest', 'test_runs_cars', 'car_costs_latest'];
const twins = () => loadTwins().filter((t) => TWINS.includes(t.name)).map((t) => readTwin(t.name, expandTwin(t.sql), t.file));

const RUN_A = '2026-10-15T10-00-00Z_fix-280-a_aaaaaaaa_000001';
const RUN_B = '2026-10-15T11-00-00Z_fix-280-a_bbbbbbbb_000002';
const RUN_GONE = '2026-09-01T10-00-00Z_fix-317-b_cccccccc_000003';
const RUN_NIGHTLY = '2026-10-16T02-00-00Z_main_dddddddd_000004';
const run = (run_id, o) => ({ run_id, recorded_at: '2026-10-15T12:00:00Z', source: 'build', started_at: `${run_id.slice(0, 10)}T10:00:00Z`, verdict: 'PASSED', from_summary: true, repo: REPO, ...o });
// RUN_A names no PR: it is PR 280's through its branch alone.
const RUNS = [
  run(RUN_A, { build_id: 'b-a', branch: 'fix/280-a', pr: null, wall_seconds: 300 }),
  run(RUN_B, { build_id: 'b-b', branch: 'fix/280-a', pr: 280, cost_usd: '0.100', wall_seconds: 200 }),
  run(RUN_GONE, { build_id: 'b-gone', branch: 'fix/317-b', pr: 317 }),
  run(RUN_NIGHTLY, { build_id: 'b-nightly', branch: 'main', label: 'coverage-daily', coverage_build: true }),
];
const COST = (pr, o) => ({ pr, recorded_at: '2026-10-16T00:00:00Z', source: 'project-fields', car_issue: pr + 1000, review_cost_usd: '1.000', test_cost_usd: null, session_requests: 3, session_cost_usd: '2.000', api_price_usd: null, human_hours: 1.5, repo: REPO, ...o });
const CARS = [
  { pr: 280, branch: 'fix/280-a', opened_at: '2026-10-15T09:00:00Z', car_issue: 1280, train_issue: null, repo: REPO },
  { pr: 317, branch: 'fix/317-b', opened_at: '2026-09-01T09:00:00Z', car_issue: 1317, train_issue: null, repo: REPO },
];
const journal = (extra = []) => fixtureJournal({ rows: { test_runs: [...RUNS, ...extra], car_costs: [COST(280), COST(317)] }, asRows: { cars_latest: CARS }, twins: twins() });

// protects: #1328 a late price writing a 0, a wall time, or a row under another run_id; a build Cloud Build lost read as free
test('#1328 a run with a build and no price is priced under its own run_id, wall time left out; a lost build stays unknown with its reason', async () => {
  const written = [];
  const r = await priceRuns([{ run_id: RUN_A, build_id: 'b-a', verdict: 'PASSED', cost_usd: null }, { run_id: RUN_B, build_id: 'b-b', cost_usd: '0.100' }, { run_id: RUN_GONE, build_id: 'b-gone', verdict: 'PASSED' }], { describe, write: async (row) => written.push(row), recordedAt: '2026-11-19T00:00:00Z' });
  assert.deepEqual([...r.priced], [[RUN_A, PRICE]]);
  assert.deepEqual(r.unknown, [{ run_id: RUN_GONE, why: 'build b-gone: Cloud Build no longer holds it' }]);
  assert.equal(written.length, 1);
  assert.deepEqual(written[0], { run_id: RUN_A, recorded_at: '2026-11-19T00:00:00Z', source: 'backfill', started_at: '2026-10-15T10:00:00Z', build_id: 'b-a', verdict: 'PASSED', from_summary: false, build_seconds: 150, provision_seconds: 51, cost_usd: PRICE });
});

// protects: #1328 test_runs_latest letting the late row blank the wrapper's wall time, or the early null win over the late price
test('#1328 test_runs_latest reads the late price over the early null and keeps the wall time', async () => {
  const late = [];
  await priceRuns([{ run_id: RUN_A, build_id: 'b-a', verdict: 'PASSED' }], { describe, write: async (row) => late.push(row), recordedAt: '2026-11-19T00:00:00Z' });
  const db = journal(late);
  try {
    const [a] = db.query(`SELECT run_id, cost_usd, wall_seconds, verdict, from_summary FROM \`{{project}}.{{dataset}}.test_runs_latest\` WHERE run_id = '${RUN_A}'`);
    assert.deepEqual([Number(a.cost_usd), Number(a.wall_seconds), a.verdict, Boolean(a.from_summary)], [Number(PRICE), 300, 'PASSED', true]);
  } finally {
    db.close();
  }
});

// protects: #1328 a car's cost row left unknown because its price is not served yet, a failed car-cost write never repaired, a coverage build priced
test("#1328 the backfill prices, then rewrites the car's cost row from the runs with the price laid over them; a failed car write is repaired by the next run", async () => {
  const before = journal();
  const prices = [];
  const write = async (row) => prices.push(row);
  const fail = async () => ({ ok: false, error: 'stand-in outage' });
  try {
    await assert.rejects(repairPrices({ queryImpl: async (sql) => before.query(sql), describe, write, recordImpl: fail, recordedAt: '2026-11-19T00:00:00Z' }), /car_costs not written \(stand-in outage\)/);
  } finally {
    before.close();
  }
  assert.deepEqual(prices.map((p) => p.run_id), [RUN_A], 'the price was written before the car write failed; the coverage build stays unpriced');

  const after = journal(prices);
  const cars = [];
  try {
    const r = await repairPrices({ queryImpl: async (sql) => after.query(sql), describe, write, recordImpl: async (t) => (cars.push(...t.car_costs), { ok: true }), recordedAt: '2026-11-20T00:00:00Z' });
    assert.deepEqual([r.priced.size, r.cars, r.unknown.map((u) => u.run_id)], [0, [280], [RUN_GONE]], 'nothing left to price but the lost build; the car repaired');
  } finally {
    after.close();
  }
  assert.equal(cars.length, 1);
  assert.deepEqual([Number(cars[0].pr), cars[0].test_cost_usd, cars[0].api_price_usd, Number(cars[0].session_cost_usd), Number(cars[0].human_hours)], [280, '0.167', '3.167', 2, 1.5]);

  const unseen = journal();
  const overlaid = [];
  try {
    await repairPrices({ queryImpl: async (sql) => unseen.query(sql), describe, write: async () => {}, recordImpl: async (t) => (overlaid.push(...t.car_costs), { ok: true }) });
  } finally {
    unseen.close();
  }
  assert.deepEqual(overlaid.map((c) => [Number(c.pr), c.test_cost_usd]), [[280, '0.167']], 'a price not yet served is laid over the read');
});

test('#1328 a cost row that reads its runs already is not rewritten; an unknown run keeps the test cost unknown', () => {
  assert.equal(repricedCostRow(COST(1, { test_cost_usd: '0.167' }), [{ cost_usd: '0.067' }, { cost_usd: '0.1' }], { recordedAt: 'x' }), null);
  assert.equal(repricedCostRow(COST(1), [{ cost_usd: '0.067' }, { cost_usd: null }], { recordedAt: 'x' }), null);
  assert.equal(repricedCostRow(COST(1, { session_cost_usd: null }), [{ cost_usd: '0.067' }], { recordedAt: 'x' }).api_price_usd, null);
});

// protects: #1328 a car's end writing an unknown test cost while Cloud Build still holds the build
test("#1328 project-fields prices its own PR's unpriced runs before its cost row", async () => {
  const written = [];
  const prices = [];
  const tests = [
    { run_id: RUN_A, build_id: 'b-a', verdict: 'PASSED', cost_usd: null },
    { run_id: RUN_B, build_id: 'b-b', verdict: 'PASSED', cost_usd: '0.100' },
  ];
  const car = { pr: 280, car_issue: 1280, branch: 'fix/280-a', opened_at: '2026-10-15T09:00:00Z' };
  const view = { files: [], headRefName: 'fix/280-a', mergeCommit: null };
  const gh = (args) => (args[1] === 'view' && args[0] === 'pr' ? JSON.stringify(view) : args[0] === 'project' && args[1] === 'view' ? 'P' : args[0] === 'project' ? JSON.stringify({ fields: Object.keys(FIELDS).map((name, i) => ({ name, id: `F${i}` })) }) : args[0] === 'issue' ? 't' : JSON.stringify({ data: { repository: { issue: { url: 'u', projectItems: { nodes: [{ id: 'I', project: { number: 2 } }] } } } } }));
  const r = await projectFields(280, {
    post: true,
    gh,
    readCarImpl: async () => ({ car, events: [], reviews: [{ round: '1', cost_usd: '1' }], tests: tests.map((t) => ({ ...t })) }),
    queryImpl: async () => [],
    sessionsImpl: async () => new Map([[1280, { requests: 1, costUsd: 2, unpriced: 0 }]]),
    recordImpl: async (t) => (written.push(...(t.car_costs ?? [])), { ok: true }),
    priceImpl: (runs, o) => priceRuns(runs, { ...o, describe, write: async (row) => prices.push(row) }),
    diffImpl: () => null,
    token: 't',
    startImpl: async () => null,
  });
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(prices.map((p) => [p.run_id, p.cost_usd]), [[RUN_A, PRICE]]);
  assert.equal(written[0].test_cost_usd, '0.167');
});

const backlog = (n) => Array.from({ length: n }, (_, i) => ({ run_id: `2026-10-${String(10 + (i % 20)).padStart(2, '0')}T10-00-00Z_r_${String(i).padStart(8, '0')}`, build_id: i % 2 ? 'b-gone' : `b-${i}`, verdict: 'PASSED' }));

// protects: #1413 a backlog of unpriceable builds described without bound inside the machine step's 300 s
test('#1413 a backlog over the cap describes only the cap, prices what it reached and names what it left', async () => {
  const described = [];
  const written = [];
  const r = await priceRuns(backlog(PRICE_CAP + 7), { describe: (id) => (described.push(id), describe(id)), write: async (row) => written.push(row) });
  assert.equal(described.length, PRICE_CAP);
  assert.deepEqual([r.priced.size, r.unknown.length, r.left], [PRICE_CAP / 2, PRICE_CAP / 2, 7]);
  assert.ok(PRICE_LIMIT_MS <= 60_000, 'a pass stays within a fifth of the 300 s budget');
});

// protects: #1413 a slow gcloud running each describe its full 30 s past the pass's time limit
test('#1413 a slow describe stops the pass at its time limit, each describe given only the time left', async () => {
  let clock = 0;
  const timeouts = [];
  const slow = (id, timeoutMs) => {
    timeouts.push(timeoutMs);
    clock += 25_000;
    return describe(id);
  };
  const r = await priceRuns(backlog(10).map((b) => ({ ...b, build_id: 'b-a' })), { describe: slow, write: async () => {}, limitMs: 60_000, now: () => clock });
  assert.deepEqual(timeouts, [30_000, 30_000, 10_000]);
  assert.deepEqual([r.priced.size, r.left], [3, 7]);
});

// protects: #1413 the oldest, lost builds holding the cap so a newer, priceable run is never reached
test('#1413 the repair reads the newest runs first', async () => {
  const db = journal();
  const seen = [];
  try {
    const r = await repairPrices({ queryImpl: async (sql) => db.query(sql), describe: (id) => (seen.push(id), describe(id)), write: async () => {}, recordImpl: async () => ({ ok: true }), cap: 1 });
    assert.deepEqual([seen, [...r.priced.keys()], r.left], [['b-a'], [RUN_A], 1]);
  } finally {
    db.close();
  }
});

const repaired = (o) => async () => ({ priced: new Map(), unknown: [], left: 0, cars: [], ...o });

// protects: #1428 --prices on a journal that is not a cloud one reaching for a token or the repair
test('#1428 --prices off the cloud journal is skipped, ok, and touches nothing', async () => {
  const r = await pricesCli({ cloud: false, repair: () => assert.fail('no repair off the cloud'), tokenOf: () => assert.fail('no token off the cloud') });
  assert.deepEqual(r, { ok: true, did: ["the test costs' repair: skipped, the journal is not a cloud one here"], left: [] });
});

// protects: #1428 the machine step's line hiding the rewritten cars, a lost build, or a price not written
test('#1428 --prices names the cars rewritten, the builds left unknown and the prices not written', async () => {
  const logged = [];
  const unknown = [{ run_id: RUN_GONE, why: 'build b-gone: Cloud Build no longer holds it' }, { run_id: RUN_B, why: 'its price not written (quota)', failed: true }];
  const r = await pricesCli({ cloud: true, repair: repaired({ priced: new Map([[RUN_A, PRICE]]), unknown, left: 4, cars: [280, 317] }), tokenOf: () => 't', log: (line) => logged.push(line) });
  assert.equal(r.ok, true);
  assert.deepEqual(r.did, [`the test costs' repair: 1 run(s) priced, 2 car cost row(s) rewritten (PR #280, #317); 1 left unknown; 4 left for the next pass (at most ${PRICE_CAP} builds or ${PRICE_LIMIT_MS / 1000} s a pass)`]);
  assert.deepEqual(r.left, ["the test costs' repair: 1 price(s) not written; the next machine step tries again"]);
  assert.deepEqual(logged, [`  ${RUN_GONE}: unknown, build b-gone: Cloud Build no longer holds it`, `  ${RUN_B}: unknown, its price not written (quota)`]);
  const quiet = await pricesCli({ cloud: true, repair: repaired({}), tokenOf: () => 't', log: () => {} });
  assert.deepEqual([quiet.did[0].includes('(PR'), quiet.left], [false, []]);
});

// protects: #1428 a failed repair or token read crashing the machine step instead of one line it retries from
test('#1428 --prices that cannot repair is not ok and says the next step tries again', async () => {
  const r = await pricesCli({ cloud: true, repair: async () => { throw new Error('bq down\nstack'); }, tokenOf: () => 't' });
  assert.deepEqual(r, { ok: false, did: [], left: ["the test costs' repair: bq down; the next machine step tries again"] });
  const noToken = await pricesCli({ cloud: true, repair: repaired({}), tokenOf: () => { throw new Error('not signed in'); } });
  assert.deepEqual(noToken.left, ["the test costs' repair: not signed in; the next machine step tries again"]);
});
