// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FIXTURE_TYPES, TRAINS_CASE, TRAIN_COLUMNS, trainsSql, trainsWant, trainRow } from '../../quality/check-views.mjs';
import { HISTORY_MARK, renderHistory, trainColumns } from '../../quality/summary.mjs';
import { readHistory, readReviewers, readTrains, refreshTwins, updateHistory } from '../../quality/history.mjs';
import { systemPrefix } from '../../lib/system-root.mjs';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../../quality');
const view = fs.readFileSync(path.join(root, 'views', 'v_trains.sql'), 'utf8');
const NOW = '2026-10-09T19:30:00.000Z';

test("the trains fixture runs v_trains's own SQL on fixture rows only", () => {
  const sql = trainsSql(view);
  assert.ok(!sql.includes('{{project}}.{{dataset}}'), 'a production view is still read');
  assert.ok(!/CREATE OR REPLACE VIEW/.test(sql));
  assert.match(sql, /APPROX_QUANTILES\(t\.release_time_min, 2\)/);
  assert.equal((sql.match(/STRUCT\(/g) ?? []).length - (view.match(/STRUCT\(/g) ?? []).length, TRAINS_CASE.cars.length + TRAINS_CASE.events.length);
  // Every field a fixture row sets has a type, so none is dropped from its STRUCT.
  for (const row of TRAINS_CASE.cars) for (const k of Object.keys(row)) assert.ok(k in FIXTURE_TYPES.cars, `car field ${k} has no type`);
  for (const row of TRAINS_CASE.events) for (const k of Object.keys(row)) assert.ok(k in FIXTURE_TYPES.events, `event field ${k} has no type`);
  assert.match(sql, new RegExp(`^SELECT ${TRAIN_COLUMNS.join(', ')} FROM \\(`, 'm'));
});

test("the fixture's answer: each kind of train, as the board's timings() works out its cars", () => {
  const want = trainsWant();
  assert.deepEqual(want.map((t) => t.train_issue), [9001, 9002, 9003]);
  const [once, perCar, running] = want;
  assert.deepEqual(
    { ...once },
    {
      train_issue: 9001,
      cars: 8,
      merged: 7,
      released_once: true,
      release_pr: 9300,
      release_version: '0.5.9.0',
      first_version: '0.5.8.1',
      last_version: '0.5.8.1',
      // 41 + 87 + 110 + 20 + 45 + 30 + 20: 9101's Dev Time ends at the Ready seen at 10:40:30 (40.5 min).
      dev_time_min: 353,
      dev_time_cars: 7,
      // 8, 10, 10, 12, 15, 15, 20: 9106's second release from its own merge, 9107's Done only seen.
      median_release_time_min: 12,
      release_time_cars: 7,
      lead_time_hours: 6.95,
      median_pr_to_live_min: 22,
    },
  );
  assert.equal(perCar.released_once, false);
  assert.deepEqual([perCar.release_version, perCar.first_version, perCar.last_version, perCar.lead_time_hours, perCar.median_pr_to_live_min], [null, '0.1.301', '0.1.303', 2.2167, 22]);
  // protects: a merge to 'acme-app' live is Release Time in any deployment, as v_trains reads it (#443)
  assert.deepEqual([perCar.median_release_time_min, perCar.release_time_cars], [3, 3]);
  assert.deepEqual([running.released_once, running.release_pr, running.release_version, running.dev_time_min, running.median_release_time_min], [true, null, null, 20, 13]);
  // BigQuery's REST rows are strings; trainRow reads them as trainsWant states them.
  assert.deepEqual(trainRow({ train_issue: '9003', cars: '1', merged: '1', released_once: 'true', release_pr: null, release_version: null, first_version: null, last_version: null, dev_time_min: '20', dev_time_cars: '1', median_release_time_min: '13', release_time_cars: '1', lead_time_hours: null, median_pr_to_live_min: null }), running);
});

const TRAINS = [
  { train_issue: '616', started_at: '2026-10-08T18:25:59.000Z', cars: '11', merged: '11', first_version: '0.1.239', last_version: '0.5.0.0', lead_time_hours: '7.2', median_pr_to_live_min: '24', released_once: 'false', dev_time_min: '472', dev_time_cars: '11', median_release_time_min: '6', rounds: '29', test_runs: '44', pass_rate: '0.95' },
  { train_issue: '504', started_at: '2026-10-09T03:17:50.000Z', cars: '14', merged: '14', first_version: null, last_version: null, lead_time_hours: '9.7', median_pr_to_live_min: '448', released_once: 'true', release_pr: '703', release_version: '0.5.1.0', dev_time_min: '759', dev_time_cars: '14', median_release_time_min: '11', rounds: '21', test_runs: '46', pass_rate: '0.93' },
  { train_issue: '707', started_at: '2026-10-09T14:43:45.000Z', cars: '8', merged: '7', first_version: '0.5.1.1', last_version: '0.5.1.1', lead_time_hours: null, median_pr_to_live_min: null, released_once: 'true', release_pr: null, release_version: null, dev_time_min: '286', dev_time_cars: '7', median_release_time_min: '12', rounds: '11', test_runs: '18', pass_rate: '1' },
];

test('the history: versions, Σ dev time and release time for a train released once; per-car trains unchanged', () => {
  const body = renderHistory({ trains: TRAINS, titles: { 504: 'Watchlist' }, updated: NOW });
  const header = body.split('\n').find((l) => l.startsWith('| train | cars |'));
  assert.match(header, /\| versions \| lead time \/ Σ dev time \| median PR → live \/ release time \|/);
  assert.match(body, /A train released once \(0\.5\.1 on\)[^\n]*Dev Time summed[^\n]*more than the wall clock[^\n]*Release Time \(Ready for Deployment → Done/);
  const rows = Object.fromEntries(body.split('\n').filter((l) => l.startsWith('| [#')).map((l) => [l.match(/^\| \[#(\d+)\]/)[1], l]));
  // Bars over what each row shows: 12.7 h is the longest, 24 min the longest median.
  assert.match(rows[504], /^\| \[#504\]\([^)]+\) Watchlist \| 14\/14 \| v0\.5\.1\.0 \| ██████████ 12\.7 h \| █████ 11 min \| 21 \|/);
  assert.match(rows[616], /\| 11\/11 \| v0\.1\.239–v0\.5\.0\.0 \| ██████ 7\.2 h \| ██████████ 24 min \| 29 \|/);
  assert.match(rows[707], /\| 7\/8 \| hotfix v0\.5\.1\.1 \| ████ 4\.8 h, 7 of 8 cars \| █████ 12 min \|/);
  assert.ok(!/448/.test(rows[504]) && !/9\.7 h/.test(rows[504]));
  assert.deepEqual(body.split('\n').filter((l) => l.startsWith('| [#')).map((l) => l.match(/^\| \[#(\d+)\]/)[1]), ['707', '504', '616']);
});

test("a train's columns: hotfixes, nothing timed yet, and the kind read from either form", () => {
  assert.deepEqual(trainColumns({ released_once: true, release_version: '0.5.2.0', first_version: '0.5.1.1', last_version: '0.5.1.2', cars: '3', dev_time_min: '90', dev_time_cars: '3', median_release_time_min: '10' }), { once: true, versions: 'v0.5.2.0, hotfixes v0.5.1.1–v0.5.1.2', leadHours: 1.5, leadNote: '', medianMin: 10 });
  assert.deepEqual(trainColumns({ released_once: 'true', cars: '2', dev_time_min: null, dev_time_cars: '0', median_release_time_min: null }), { once: true, versions: '–', leadHours: null, leadNote: '', medianMin: null });
  assert.deepEqual(trainColumns({ released_once: 'false', first_version: null, lead_time_hours: '3', median_pr_to_live_min: '5' }), { once: false, versions: '–', leadHours: 3, leadNote: '', medianMin: 5 });
  assert.equal(trainColumns({ first_version: '0.1.1', last_version: '0.1.2' }).versions, 'v0.1.1–v0.1.2');
});

const BUDGET = 'over its 512 MB budget, stopped';
const overLine = () => `not read: over its 512 MB budget on this SQLite journal; node ${systemPrefix()}quality/bench/heavy-views.mjs measures each view`;
const PARTS = { scorecard: 'The scorecard was', railgun: 'The speed figures were', trains: 'The trains were', reviewers: 'The reviewers were' };
const parts = { readScorecard: [], readRailgun: { cars: [], trains: [{ train_issue: '9050', cars: '1', cars_with_go: '0' }] }, readTrains: [{ train_issue: '9050', cars: '1', merged: '1', started_at: NOW }], readReviewers: [] };
const historyAsked = (asked) => (args) => (asked.push(args.slice(0, 2).join(' ')), args[0] === 'issue' && args[1] === 'list' ? JSON.stringify([{ number: 7, body: `${HISTORY_MARK}\n` }]) : '');

/** A stood-in bounded read: the light part from readHistory's own code, each heavy part its fixture, `fail` its error. */
function partsRead({ fail = {}, light } = {}) {
  const calls = [];
  const readImpl = async (r) => {
    calls.push(r.name);
    if (fail[r.name]) throw new Error(fail[r.name]);
    if (r.name === 'refreshTwins') return [];
    if (r.name === 'recordNotRead') return (calls.push(r), { ok: true });
    if (r.name === 'readHistory') return JSON.parse(JSON.stringify(light));
    return JSON.parse(JSON.stringify(parts[r.name]));
  };
  return { calls, readImpl };
}

const quietly = async (fn) => {
  const errs = [];
  const write = process.stderr.write;
  process.stderr.write = (s) => (errs.push(String(s)), true);
  try {
    return [await fn(), errs.join('')];
  } finally {
    process.stderr.write = write;
  }
};

// protects: one heavy part over its budget losing the whole Quality history on a SQLite journal (#2112)
test('[2111-7f001c] on SQLite each heavy part over its budget is one line in its section, and the rest of the history posts', async () => {
  const light = await readHistory({ token: 't', queryImpl: async () => [], store: 'sqlite', heavy: false });
  assert.deepEqual([light.scorecard, light.railgun, light.trains, light.reviewers], [null, null, null, null]);
  for (const [name, key] of [['readScorecard', 'scorecard'], ['readRailgun', 'railgun'], ['readTrains', 'trains'], ['readReviewers', 'reviewers']]) {
    const { calls, readImpl } = partsRead({ fail: { [name]: BUDGET }, light });
    const asked = [];
    const noted = [];
    const [r] = await quietly(() => updateHistory({ post: true, token: 't', now: NOW, syncImpl: async () => ({ ok: true }), ghImpl: historyAsked(asked), on: () => true, readImpl, writes: () => 'sqlite', noteImpl: async (o) => void noted.push([o.source, o.part]) }));
    assert.equal(r.ok, true, `${name}: ${r.error}`);
    assert.ok(asked.includes('issue edit'), `${name}: the history posted`);
    assert.deepEqual(calls, ['refreshTwins', 'readHistory', 'readScorecard', 'readRailgun', 'readTrains', 'readReviewers']);
    assert.ok(r.body.includes(`_${PARTS[key]} ${overLine()}._`), `${name}:\n${r.body}`);
    for (const other of Object.keys(PARTS).filter((k) => k !== key)) assert.ok(!r.body.includes(`${PARTS[other]} not read`), `${name} left ${other} out`);
    for (const head of ['## Trains', '## Reviewers, by train', '## Tests in the cloud, by day']) assert.ok(r.body.includes(head), `${name}: ${head}`);
    if (key !== 'railgun') assert.ok(r.body.includes('## Speed, quality and cost, by train'), name);
    if (key !== 'trains') assert.ok(r.body.includes('| train | cars | versions'), name);
    assert.deepEqual(noted, [['history.mjs', key === 'railgun' ? 'the speed figures' : `the ${key}`]]);
  }
});

// protects: the record of a part over budget written in the poster, whose write rebuilds every stale twin unbounded (#2112, R1C1)
test('[2111-b2dd2b] a part over budget is recorded in a bounded child, its error as text, and a failed record leaves the history posting', async () => {
  const light = await readHistory({ token: 't', queryImpl: async () => [], store: 'sqlite', heavy: false });
  const { calls, readImpl } = partsRead({ fail: { readTrains: BUDGET }, light });
  const [r] = await quietly(() => updateHistory({ post: true, token: 't', now: NOW, syncImpl: async () => ({ ok: true }), ghImpl: historyAsked([]), on: () => true, readImpl, writes: () => 'sqlite' }));
  assert.equal(r.ok, true, r.error);
  const note = calls.find((c) => typeof c === 'object');
  assert.deepEqual([path.basename(new URL(note.module).pathname), note.name, note.args, note.budget.rssMb], ['read-refusals.mjs', 'recordNotRead', { source: 'history.mjs', part: 'the trains', error: BUDGET, token: 't' }, 512]);
  const failing = partsRead({ fail: { readTrains: BUDGET, recordNotRead: 'over its 512 MB budget, stopped' }, light });
  const [still, said] = await quietly(() => updateHistory({ post: true, token: 't', now: NOW, syncImpl: async () => ({ ok: true }), ghImpl: historyAsked([]), on: () => true, readImpl: failing.readImpl, writes: () => 'sqlite' }));
  assert.equal(still.ok, true, still.error);
  assert.match(said, /== quality history: the trains not recorded \(over its 512 MB budget, stopped\); nothing else is affected/);
});

// protects: the history reading the twins a write left stale live, past its budget, or a failed rebuild stopping it (#2112)
test('[2111-41c018] posting on SQLite rebuilds the twins first in a bounded child; a failed rebuild is one line and the history still posts; a preview neither rebuilds nor records', async () => {
  const light = await readHistory({ token: 't', queryImpl: async () => [], store: 'sqlite', heavy: false });
  for (const why of ['over its 120 s budget, stopped', BUDGET]) {
    const { calls, readImpl } = partsRead({ fail: { refreshTwins: why }, light });
    const asked = [];
    const [r, said] = await quietly(() => updateHistory({ post: true, token: 't', now: NOW, syncImpl: async () => ({ ok: true }), ghImpl: historyAsked(asked), on: () => true, readImpl, writes: () => 'sqlite', noteImpl: async () => assert.fail('nothing to record') }));
    assert.equal(r.ok, true, r.error);
    assert.equal(calls[0], 'refreshTwins');
    assert.ok(asked.includes('issue edit'));
    assert.ok(said.includes(`== quality history: the materialised twins were not rebuilt (${why}): the heavy parts are read live`), said);
  }
  const { calls, readImpl } = partsRead({ fail: { readScorecard: BUDGET }, light });
  const noted = [];
  const [preview] = await quietly(() => updateHistory({ token: 't', now: NOW, on: () => true, readImpl, writes: () => 'sqlite', noteImpl: async (o) => void noted.push(o) }));
  assert.equal(preview.ok, true);
  assert.ok(!calls.includes('refreshTwins'), 'a preview rebuilds nothing');
  assert.deepEqual(noted, [], 'a preview records nothing');
  assert.ok(preview.body.includes(`_The scorecard was ${overLine()}._`));
});

// protects: the BigQuery history read changed by the SQLite parts: still one read, and #1599's read from BigQuery past the copy's budget
test('[2111-5e50d2] on BigQuery the history is one bounded read, no rebuild and no part read apart', async () => {
  const light = await readHistory({ token: 't', queryImpl: async () => [], store: 'bigquery' });
  const { calls, readImpl } = partsRead({ light });
  const [r] = await quietly(() => updateHistory({ post: true, token: 't', now: NOW, syncImpl: async () => ({ ok: true }), ghImpl: historyAsked([]), on: () => true, readImpl, writes: () => 'bigquery' }));
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(calls, ['readHistory']);
});

// protects: a heavy part's own read, which the bounded child calls by name, reading another view or rebuilding the installation's journal
test('the parts a child reads by name: the trains from v_trains, the reviewers from v_reviewer_stats, the twins rebuilt on the journal named', async () => {
  const asked = [];
  const queryImpl = async (sql) => (asked.push(sql), [{ train_issue: '9050', started_at: '1760000000' }]);
  assert.deepEqual(await readTrains({ token: 't', queryImpl }), [{ train_issue: '9050', started_at: new Date(1760000000 * 1000).toISOString() }]);
  await readReviewers({ token: 't', queryImpl });
  assert.match(asked[0], /\.v_trains` WHERE /);
  assert.match(asked[1], /\.v_reviewer_stats` WHERE /);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-2112-'));
  try {
    assert.ok(Array.isArray(await refreshTwins({ file: path.join(dir, 'journal.db') })));
    assert.deepEqual(fs.readdirSync(dir).filter((f) => f.startsWith('journal.db')).length > 0, true, 'the journal named, never the installation\'s');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
