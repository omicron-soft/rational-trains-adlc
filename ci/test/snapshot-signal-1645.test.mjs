// Imported first: the made-up names, before the code it tests.
import { REPO } from '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { build, firstUnmet } from '../../train/snapshot.mjs';
import { EXIT, signal, trainOf } from '../../train/signal.mjs';
import { parseSignal } from '../../train/dispatch.mjs';
import { validateSnapshot } from '../../lib/status-schema.mjs';
import { linesOf, MARK } from '../../train/watch/trains-line.mjs';

const m = (/** @type {string} */ line) => line.replace('⏥', MARK);

process.env.TZ = 'UTC';
const TICK = '2026-11-26T20:05:00.000Z';
const NOW = new Date('2026-11-26T20:06:00Z');
const DAYS_AGO = '2026-11-24T12:00:00.000Z';
const VERSIONS = { rt: '0.7.42', main: { version: '0.1.3.0', sha: '4ad0e555' }, dispatcher: { installed: true, version: '0.1.3.0', behind: 0, minutes: [4, 24, 44] }, train: null };
const WINDOWS = { account: 'main', read_at: TICK, five_hour: { left: 4, resets_at: '2026-11-26T22:10:00.000Z', none: false }, seven_day: { left: 60, resets_at: '2026-11-30T09:00:00.000Z', none: false } };
const DEPENDS = ['| # | Car | Depends on |', '|---|---|---|', '| 1 | #30 | #40 |'].join('\n');

const vehicle = (/** @type {number} */ n, { state = 'ready', version = '0.1.4', ticked = true, extra = '' } = {}) =>
  trainOf({ number: n, title: `Autopilot ${n}`, state: 'OPEN', body: [`**Short name:** T${n}`, `**Version:** ${version}`, `**State:** ${state}`, extra, '', '## Before the start: the go', '', `- [${ticked ? 'x' : ' '}] **Box 1**`].join('\n'), projectItems: { nodes: [] }, subIssues: { nodes: [] } });

/** The signal's own line, through the dispatcher's parse, into the tick the builder takes. @param {Record<string, any>} [over] @param {{ ticked?: boolean, extra?: string }} [next] */
function tickOf(over = {}, next = {}) {
  const r = signal({ trains: [vehicle(16, { state: 'arrived', version: '0.1.3' }), vehicle(22, next)], blockers: [], comments: () => [], tails: () => [], issues: () => ({}), gate: () => ({ go: true, text: 'GO' }), ...over });
  const sig = parseSignal(EXIT[r.outcome], r.line);
  return { at: TICK, train: sig.train, light: sig.light, reason: sig.reason, line: `${TICK} | ${r.line}`, ok: true };
}

const row = (/** @type {number} */ n, /** @type {string} */ state, /** @type {string} */ version, /** @type {string | null} */ arrived = null) => ({ train_issue: n, state, state_at: TICK, kind: null, short_name: `T${n}`, version, arrived_at: arrived });

/** @param {Record<string, any> | null} dispatcher @param {{ go?: string, versions?: any, previous?: any, by?: 'dispatcher' | 'heartbeat' }} [o] */
function snapshotOf(dispatcher, { go = 'x', versions = VERSIONS, previous = null, by = 'dispatcher' } = {}) {
  const trains = [row(16, 'arrived', '0.1.3', DAYS_AGO), row(22, 'ready', '0.1.4')];
  const rows = { cars: [], reviews: [], tests: [], costs: [], steps: [], gates: [], handbacks: [], inputs: [{ train_issue: 22, input: 'go', value: go, said_at: TICK }], trains };
  const snap = build({ trains }, { by, at: TICK, repo: REPO, deployment: null, rowsAt: TICK, journalError: null, dispatcher, beats: {}, lanes: {}, versions, closeoutReviewers: null, inputs: null, inputsAt: null, status: { rows, error: null }, inbox: { rows: [], at: TICK, error: null }, productLabel: null, telemetry: null, machine: { windows: WINDOWS, windows_why: null, reserves: null, reserves_why: null, conductors: [] }, previous });
  assert.deepEqual(validateSnapshot(snap), []);
  return snap;
}

const READS = {
  go: [{}, { ticked: false }],
  green: [{}],
  window: [{ gate: () => ({ go: false, text: 'WAIT (<10% of the 5-hour window left)' }) }],
  tail: [{ tails: (/** @type {number} */ n) => (n === 16 ? [{ number: 17, open: true, body: 'Blocks: next train' }] : []) }],
  blocks: [{ blockers: [{ number: 31 }] }],
  depends: [{ issues: () => ({ 40: { open: true, status: 'In Progress' } }) }, { extra: DEPENDS }],
  unread: [{ ledger: () => { throw new Error('no network'); } }],
  migrations: [{ ledger: () => ({ ok: true, envs: { dev: { missing: [] }, prod: { missing: ['20261126000000_x.sql'] } } }) }],
  elsewhere: [{ account: () => 'work', gate: () => ({ go: false, text: 'WAIT (<10% of the 5-hour window left)' }) }],
  here: [{ account: () => 'main', gate: () => ({ go: false, text: 'WAIT (<10% of the 5-hour window left)' }) }],
};
const built = (/** @type {keyof typeof READS} */ name, o = {}) => snapshotOf(tickOf(.../** @type {[any, any]} */ (READS[name])), o);

// protects: #1645 the builder keeps the signal's outcome, its candidate, its first unmet condition with the issue or window it names, the last tick and the schedule's next, never running the signal itself
test('#1645 the snapshot carries the signal the last tick read, its first unmet condition named', () => {
  assert.deepEqual(built('green').status.signal, { at: TICK, outcome: 'green', train: 22, first: null, last_tick: TICK, next_tick: '2026-11-26T20:24:00.000Z', silent_after: '2026-11-26T20:49:00.000Z' });
  const first = (/** @type {keyof typeof READS} */ name) => {
    const f = built(name).status.signal.first;
    return [f.id, f.kind, f.issue, f.until];
  };
  assert.deepEqual(first('go'), ['G', 'go', null, null]);
  assert.deepEqual(first('window'), ['6', 'window', null, WINDOWS.five_hour.resets_at]);
  assert.deepEqual(first('tail'), ['5', 'tail', 16, null], 'the train whose tail holds it, not the tail');
  assert.deepEqual(first('blocks'), ['3', 'blocks_trains', 31, null]);
  assert.deepEqual(first('depends'), ['4', 'depends', 40, null]);
  assert.deepEqual(first('unread'), ['5', 'unread', null, null], 'evidence not read is never a pass');
  assert.deepEqual(first('migrations'), ['5', 'migrations', null, null], "S1/C2: the migrations' \"no open manual tail of #16\" names no tail that holds");
  assert.deepEqual(first('elsewhere'), ['6', 'window', null, null], "C1: a gate asked on another account than the cache's has no reset here");
  assert.deepEqual(first('here'), ['6', 'window', null, WINDOWS.five_hour.resets_at]);
  assert.equal(built('green').status.trains.find((/** @type {any} */ t) => t.train === 16).arrived_at, DAYS_AGO);

  assert.deepEqual(firstUnmet("red: 1. #30 (v0.1.5) is running; 2. the previous train, #30 (v0.1.5), has not arrived: it is running; it starts when #30 arrives", null), { id: '1', kind: 'after', issue: 30, until: null, text: '#30 (v0.1.5) is running' }, 'the first of several, its suffix left out');
  assert.equal(firstUnmet('green: T22 may start', null), null);
  const beat = snapshotOf(null, { previous: built('tail'), by: 'heartbeat' });
  assert.deepEqual([beat.status.signal.at, beat.status.signal.first.kind], [TICK, 'tail'], "a heartbeat's write carries the last tick's reading");
  const paused = snapshotOf({ at: '2026-11-26T20:24:00.000Z', train: null, light: null, reason: null, line: '… | paused: nothing done', ok: true }, { previous: built('tail') });
  assert.deepEqual([paused.status.signal.at, paused.status.signal.last_tick], [TICK, '2026-11-26T20:24:00.000Z'], 'a tick that read no signal: the reading is older than the tick');
  assert.deepEqual([snapshotOf(tickOf(), { versions: null }).status.signal.next_tick, snapshotOf(null).status.signal], [null, null], 'no schedule, no next tick; no tick, no reading');
});

// protects: #1645 each row of the design's table "When no train rides" from a snapshot the builder wrote, a stale or missing reading unread, a silent dispatcher before any train
test('#1645 the line when no train rides, from the built snapshot', () => {
  const line = (/** @type {any} */ snap, now = NOW) => linesOf([snap], now).map((r) => [r.line, r.holds]);
  assert.deepEqual(line(built('go', { go: 'x-' })), [[m('🚅 #22 ⏥▱▱▱▱▱ 👉 your go'), true]]);
  assert.deepEqual(line(built('green')), [['🚅 #22 ▱▱▱▱▱▱ starts ~20:24', false]]);
  assert.deepEqual(line(built('window')), [[m('🚅 #22 ⏥▱▱▱▱▱ ⏳ window 22:10'), false]]);
  assert.deepEqual(line(built('tail')), [[m('🚅 #22 ⏥▱▱▱▱▱ 🔨 #16 blocks'), false]]);
  assert.deepEqual(line(built('blocks')), [[m('🚅 #22 ⏥▱▱▱▱▱ ⛔ #31 blocks'), false]]);
  assert.deepEqual(line(built('depends')), [[m('🚅 #22 ⏥▱▱▱▱▱ ⛔ waits for #40'), false]]);
  assert.deepEqual(line(built('unread')), [[m('🚅 #22 ⏥▱▱▱▱▱ ❔ signal unread'), false]]);
  const late = new Date('2026-11-26T20:50:00Z');
  assert.deepEqual(line(built('green'), late), [['⚠ dispatcher silent 20:05', false]], 'two scheduled ticks missed: before any train, never a hold');
  const stopped = built('green');
  stopped.status.trains = stopped.status.trains.filter((/** @type {any} */ t) => t.train === 16);
  assert.deepEqual(linesOf([stopped], late, 'auto'), [], 'S2: in auto, a silent dispatcher with no work and no recent arrival says nothing');
  assert.deepEqual(linesOf([stopped], late, 'always').map((r) => r.line), ['⚠ dispatcher silent 20:05']);
  assert.deepEqual(line(built('migrations')), [[m('🚅 #22 ⏥▱▱▱▱▱ 🔨 migrations'), false]]);

  const unread = [[m('🚅 #22 ⏥▱▱▱▱▱ ❔ signal unread'), false]];
  const paused = snapshotOf({ at: '2026-11-26T20:24:00.000Z', train: null, light: null, reason: null, line: '… | paused', ok: true }, { previous: built('green') });
  assert.deepEqual(line(paused, new Date('2026-11-26T20:25:00Z')), unread, 'a green the last tick did not read is never green');
  const old = built('green');
  delete old.status.signal;
  assert.deepEqual(line(old), unread, 'a snapshot from before the field');
  const other = built('green');
  other.status.signal.train = 23;
  assert.deepEqual(line(other), unread, 'a reading of another train');
});
