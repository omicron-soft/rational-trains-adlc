// The Telemetry tab's Trains table and Trends (#1864): what runs first, the newest arrival next, the carts apart.
import { REPO } from '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { fixtureJournal } from '../../quality/check-views/sqlite.mjs';
import { trainStateRow } from '../../quality/journal.mjs';
import { NOT_CLOSED_DAYS, OPEN_FINISHED, qualityTrends, qualityView, TREND_TRAINS, trendTrains } from '../../train/ops/core/quality.mjs';
import { refresh } from '../../train/ops/core/refresh.mjs';
import { readBoard } from '../../train/status/board-view.mjs';

const OPS = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../train/ops');
const NOW = '2026-11-30T12:00:00.000Z';
const day = (/** @type {number} */ d) => `2026-11-${String(d).padStart(2, '0')}T10:00:00.000Z`;
const ok = (/** @type {any} */ data) => ({ ok: true, data, ms: 1 });
const car = (/** @type {number} */ n) => ({ car: n, values: { Status: 'Done', 'Dev Time (min)': 10, Rounds: 1 }, why: {} });

/** @param {{ train: number, state: string, version: string, kind?: string, arrived_at?: string | null }} t */
const boardRow = (t) => ({ train: t.train, state: t.state, version: t.version, short_name: `T${t.train}`, kind: t.kind ?? 'standard', arrived_at: t.arrived_at ?? null, cars: [car(t.train * 10)] });

/** A world whose board holds `trains`; the status the same trains; each tail done but those `tails` names. @param {any[]} trains @param {Record<number, string>} [tails] */
function world(trains, tails = {}) {
  const status = trains.map((t) => ({ ...t, short_name: `T${t.train}`, kind: t.kind ?? 'standard', arrived_at: t.arrived_at ?? null, cars: [] }));
  return {
    fetched_at: NOW,
    calls: {
      status: ok({ status: { trains: status } }),
      board: ok({ trains: trains.map(boardRow) }),
      depot: ok({ trains: trains.filter((t) => tails[t.train] !== 'none').map((t) => ({ train: t.train, depot: tails[t.train] ?? 'done' })) }),
      yield_by_train: {},
    },
  };
}

const mixed = [
  { train: 1, state: 'arrived', version: '0.5.42', arrived_at: day(2) },
  { train: 2, state: 'closed', version: '0.5.42.7', arrived_at: day(1) },
  { train: 3, state: 'arrived', version: '0.5.9', arrived_at: day(20) },
  { train: 4, state: 'running', version: '0.5.10' },
  { train: 5, state: 'ready', version: '0.5.11' },
  { train: 6, state: 'closed', version: '0.5.99', arrived_at: null },
  { train: 7, state: 'arrived', version: '0.5.42.8', kind: 'cart', arrived_at: day(25) },
];

// protects: the table's first finished row is the highest version, not the last to arrive, where versions mix three and four parts
test('[1864-3931a6] the first finished row of the Trains table is the train that arrived last, not the highest version', () => {
  const rows = qualityView(world(mixed)).trains.filter((r) => r.group === 'trains' && ['arrived', 'closed'].includes(r.state));
  assert.deepEqual(rows.map((r) => r.n), [3, 1, 2, 6]);
  assert.equal(rows[0].version, '0.5.9', 'arrived on the 20th, below 0.5.42.7 by version');
});

// protects: a running or waiting train sitting wherever its version puts it among the finished
test('[1864-e40c14] running and waiting trains come before every finished train in the table', () => {
  const rows = qualityView(world(mixed)).trains;
  assert.deepEqual(rows.slice(0, 2).map((r) => [r.n, r.state]), [[4, 'running'], [5, 'ready']]);
});

// protects: carts mixed into the trains' rows, or drawn in the Trends
test('[1864-530d6b] carts are listed in their own block after the trains and are not among the rows of the Trends', () => {
  const w = world(mixed);
  const rows = qualityView(w).trains;
  assert.deepEqual(rows.map((r) => r.group), [...Array(6).fill('trains'), 'carts']);
  assert.equal(rows.at(-1).n, 7);
  assert.ok(qualityTrends(w).every((s) => s.points.every((p) => p.n !== 7)));
});

/** Twelve standard trains, arrivals in the opposite order to their versions, and ten newer carts, one more cart running. */
function cartRun() {
  const trains = Array.from({ length: 12 }, (_, i) => ({ train: 100 + i, state: 'closed', version: `0.6.${i + 1}`, arrived_at: day(12 - i) }));
  const carts = Array.from({ length: 10 }, (_, i) => ({ train: 200 + i, state: 'arrived', version: `0.6.12.${i + 1}`, kind: 'cart', arrived_at: day(20 + i) }));
  return [...trains, ...carts, { train: 300, state: 'running', version: '0.6.13.1', kind: 'cart' }];
}

// protects: a run of carts filling the ten bars, the newest standard train by version not by arrival, or the refresh reading other trains than the Trends draw (G9)
test('[1864-f53037] the Trends draw the last ten finished standard trains by arrival time, a run of carts displacing none, the refresh reading the same', async () => {
  const w = world(cartRun());
  const drawn = qualityTrends(w)[0].points.map((p) => p.n);
  const want = Array.from({ length: TREND_TRAINS }, (_, i) => 100 + i);
  assert.deepEqual(drawn, [...want].reverse(), 'oldest arrival first; #300, a running cart, is no ghost');
  assert.deepEqual(trendTrains(w.calls.board.data.trains, w.calls.status.data.status.trains), want);
  const asked = [];
  const fake = async (/** @type {string} */ name, /** @type {any} */ args) => {
    if (args?.trains) asked.push(...args.trains);
    if (name === 'board') return w.calls.board;
    if (name === 'status') return w.calls.status;
    if (name === 'railgun') return ok({ trains: [], cars: [] });
    return ok({ cars: [], reviewers: [] });
  };
  await refresh(fake, { ...w, heavy_at: null, calls: { status: w.calls.status, ride_check: {}, costs_by_train: {}, train_quality: {}, rail_by_train: {}, yield_by_train: {} } }, { mode: 'full' });
  assert.deepEqual(asked, want);
});

// protects: a train with no recorded arrival drawn first, or given its closing time as its arrival
test('[1864-36a7b6] a train with no arrival time is ordered after those with one, never first and never invented', () => {
  const rows = qualityView(world(mixed)).trains.filter((r) => r.group === 'trains');
  assert.deepEqual([rows.at(-1).n, rows.at(-1).arrived_at], [6, null]);
  const untimed = world([{ train: 8, state: 'closed', version: '0.9.1', arrived_at: null }, { train: 9, state: 'closed', version: '0.1.1', arrived_at: day(1) }]);
  assert.deepEqual(qualityView(untimed).trains.map((r) => r.n), [9, 8]);
  assert.deepEqual(qualityTrends(untimed)[0].points.map((p) => p.n), [8, 9]);
});

// protects: an old ARRIVED train read as if nothing were owed, or one with an open manual step marked not closed
test('[1864-de0dd6] an old train still ARRIVED long after its arrival reads "arrived, not closed since <date>"', () => {
  const rows = qualityView(world(mixed, { 1: 'open' })).trains;
  const since = (/** @type {number} */ n) => rows.find((r) => r.n === n).not_closed_since;
  assert.deepEqual([since(3), since(1), since(2), since(7)], ['2026-11-20', null, null, null], '#1 owes its tail, #2 closed, #7 arrived five days ago');
  for (const tail of ['unread', 'none']) assert.equal(qualityView(world(mixed, { 3: tail })).trains.find((r) => r.n === 3).not_closed_since, null, `a tail ${tail}: nothing known done`);
  const fresh = qualityView({ ...world(mixed), fetched_at: day(20 + NOT_CLOSED_DAYS - 1) }).trains;
  assert.equal(fresh.find((r) => r.n === 3).not_closed_since, null, 'arrived under a week ago');
  assert.ok(fs.readFileSync(path.join(OPS, 'index.html'), 'utf8').includes('arrived, not closed since ${esc(r.not_closed_since)}'));
});

// protects: every finished train drawn open, so the newest are lost among a hundred rows (the fold itself is checked in a browser)
test('the finished rows past the first five are earlier, in each block', () => {
  const rows = qualityView(world(cartRun())).trains;
  const earlier = (/** @type {string} */ g) => rows.filter((r) => r.group === g && r.earlier).length;
  assert.deepEqual([earlier('trains'), earlier('carts')], [12 - OPEN_FINISHED, 10 - OPEN_FINISHED]);
  assert.ok(rows.filter((r) => r.state === 'running').every((r) => !r.earlier));
});

const at = (/** @type {number} */ d) => `2026-11-${String(d).padStart(2, '0')}T09:00:00.000Z`;
const state = (/** @type {number} */ train, /** @type {string} */ s, /** @type {string} */ when) => ({ ...trainStateRow({ train, state: s, version: `0.4.${train}`, shortName: `T${train}`, source: 'fixture', recordedAt: when }), repo: REPO });

// protects: the board reader dropping the arrival, taking the closing time for it, or a BigQuery seconds value left unparsed
test("the board reader carries each train's first arrival from the journal, null for a train that never recorded one", async () => {
  const fx = fixtureJournal({ rows: { trains: [state(61, 'running', at(1)), state(61, 'arrived', at(3)), state(61, 'arrived', at(4)), state(61, 'closed', at(8)), state(62, 'closed', at(9))] } });
  const askAll = async (/** @type {any[]} */ reads) => ({ journal: { read: reads.map(([v]) => v) }, rows: await Promise.all(reads.map(([, sql]) => fx.query(sql))) });
  const board = await readBoard({ askAll, train: null, status: null, why: null });
  const of = (/** @type {number} */ n) => board.trains.find((t) => t.train === n);
  assert.deepEqual([of(61).arrived_at, of(62).arrived_at], [at(3), null], 'off the road: the first arrived row, never the closing');
  const bq = async (/** @type {any[]} */ reads) => ({ journal: { read: [] }, rows: reads.map(([v]) => (v === 'trains_latest' ? [{ train_issue: 63, state: 'closed' }] : v === 'trains' ? [{ train_issue: '63', arrived_at: '1.7642016E9' }] : [])) });
  assert.equal((await readBoard({ askAll: bq, train: null, status: null, why: null })).trains[0].arrived_at, '2025-11-27T00:00:00.000Z');
});
