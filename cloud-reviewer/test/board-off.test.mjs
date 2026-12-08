// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { BoardOff, boardFields, boardOn, itemState } from '../../quality/board.mjs';
import { querySync } from '../../quality/journal-sync.mjs';
import { journalStatuses, moveStatus, primeStatuses, readStatus, statusesSql } from '../../quality/statuses.mjs';
import { lintMakeUp } from '../../train/plan-lint.mjs';
import { planOf } from '../../train/dispatch.mjs';

// No board for every case here; an unset number falls back to the checkout's own file, so `none` says it outright.
process.env.RT_BOARD_NUMBER = 'none';

const here = path.dirname(fileURLToPath(import.meta.url));
const ev = (issue, stage, ts) => ({ detail: `#${issue}`, stage, ts });

/** @param {Record<string, any>[]} rows */
function journal(rows) {
  const reads = [];
  return { reads, read: (/** @type {string} */ sql) => (reads.push(sql), rows.filter((r) => sql.includes(`'${r.detail}'`))) };
}

function noGh() {
  const calls = [];
  return { calls, gh: (/** @type {string[]} */ args) => (calls.push(args), assert.fail(`gh called: ${args.join(' ')}`)) };
}

const recorder = (answer = { ok: true }) => {
  const rows = [];
  return { rows, recordImpl: async (/** @type {any} */ t) => (rows.push(...t.car_events), answer) };
};

// protects: #209: unset or none is no board, never the first deployment's; a number is a board
test('#209: boardOn is false for an unset or none RT_BOARD_NUMBER, true for a number', () => {
  const settings = (/** @type {string | null} */ v) => ({ get: (/** @type {string} */ key) => (assert.equal(key, 'boardNumber'), v) });
  assert.equal(boardOn({ settings: /** @type {any} */ (settings(null)) }), false);
  assert.equal(boardOn({ settings: /** @type {any} */ (settings('none')) }), false);
  assert.equal(boardOn({ settings: /** @type {any} */ (settings('7')) }), true);
  assert.equal(boardOn(), false, 'RT_BOARD_NUMBER=none in the environment');
});

// protects: #209: with no board nothing can write to one: BoardOff before the first gh call
test('#209: boardFields and itemState throw BoardOff with no gh call', () => {
  const { gh, calls } = noGh();
  assert.throws(() => boardFields({ gh }), (/** @type {any} */ e) => e instanceof BoardOff && /no board: RT_BOARD_NUMBER is none or unset/.test(e.message));
  assert.throws(() => itemState(209, { gh }), BoardOff);
  assert.deepEqual(calls, []);
});

// protects: #209: the Status is the newest status_* move, the rank breaking a tie; no move is Todo
test('#209: readStatus gives the newest move and its time, null for no move, one primed read for many', () => {
  const j = journal([
    ev(9001, 'status_in_progress', '1793000000'),
    ev(9001, 'status_ready', '1793003600'),
    ev(9002, 'status_ready', '2026-10-30T10:00:00Z'),
    ev(9002, 'status_done', '2026-10-30T10:00:00Z'),
    ev(9002, 'status_in_progress', '2026-10-30T09:00:00Z'),
  ]);
  primeStatuses([9001, 9002, 9003], { read: j.read });
  assert.equal(j.reads.length, 1);
  assert.deepEqual(readStatus(9001, { read: j.read }), { itemId: null, status: 'Ready for Deployment', updatedAt: new Date(1793003600_000).toISOString() });
  assert.deepEqual(readStatus(9002, { read: j.read }), { itemId: null, status: 'Done', updatedAt: '2026-10-30T10:00:00.000Z' }, 'one moment: the higher rank');
  assert.deepEqual(readStatus(9003, { read: j.read }), { itemId: null, status: null, updatedAt: null });
  assert.equal(j.reads.length, 1, 'every issue it named came from the one read');
  readStatus(9004, { read: j.read });
  assert.equal(j.reads.length, 2, 'a miss reads');
  const sql = statusesSql([9001, 9001, 9002]);
  assert.match(sql, /car_events_latest` WHERE stage IN \('status_in_progress', 'status_ready', 'status_done'\) AND detail IN \('#9001', '#9002'\) AND repo = /);
  assert.doesNotMatch(sql, /QUALIFY|UNNEST|ARRAY_AGG/);
  assert.deepEqual([...journalStatuses([], { read: () => assert.fail('no read for no issue') })], []);
});

// protects: #209: an unreadable journal is never Todo: readStatus throws, moveStatus moves nothing
test('#209: an unreadable journal throws from readStatus and makes moveStatus answer ok: false', async () => {
  const read = () => {
    throw new Error('the journal could not be read: boom');
  };
  assert.throws(() => readStatus(9010, { read }), /the journal could not be read: boom/);
  const r = recorder();
  const moved = await moveStatus(9010, 'In Progress', { read, recordImpl: r.recordImpl, source: 't' });
  assert.equal(moved.ok, false);
  assert.match(moved.error, /could not be read: boom/);
  assert.deepEqual(r.rows, []);
});

// protects: #209: with no board the journal row is the move: forward only, from honoured, seen by the next read, no gh
test('#209: moveStatus writes one status_* row forward, nothing backward, honours from, and the next read sees it', async () => {
  const { gh, calls } = noGh();
  const now = new Date('2026-11-03T12:00:00Z');
  const j = journal([ev(9020, 'status_ready', '2026-11-03T11:00:00Z')]);
  const r = recorder();
  assert.deepEqual(await moveStatus(9021, 'In Progress', { gh, read: j.read, recordImpl: r.recordImpl, now, source: 't' }), { ok: true, moved: true, from: null, to: 'In Progress' });
  assert.deepEqual(r.rows.map((x) => [x.stage, x.detail, x.ts]), [['status_in_progress', '#9021', '2026-11-03T12:00:00.000Z']]);
  assert.deepEqual(readStatus(9021, { read: () => assert.fail('the move is cached') }), { itemId: null, status: 'In Progress', updatedAt: '2026-11-03T12:00:00.000Z' });

  r.rows.length = 0;
  assert.deepEqual(await moveStatus(9020, 'In Progress', { gh, read: j.read, recordImpl: r.recordImpl, now, source: 't' }), { ok: true, moved: false, from: 'Ready for Deployment', to: 'Ready for Deployment' });
  assert.equal((await moveStatus(9021, 'In Progress', { gh, read: j.read, recordImpl: r.recordImpl, now, source: 't', from: ['Todo'] })).moved, false, 'a car already started');
  assert.deepEqual(r.rows, [], 'backward and held: nothing written');
  assert.equal((await moveStatus(9020, 'Done', { gh, read: j.read, recordImpl: r.recordImpl, now, source: 't', key: '0.7.10' })).moved, true);
  assert.equal(r.rows[0].event_id, '#9020:status_done:0.7.10');
  assert.deepEqual(calls, []);
});

// protects: #209: a journal write that did not land is no move: ok false, the old Status kept
test('#209: a refused journal write: moveStatus answers ok: false and the next readStatus reads the old Status', async () => {
  const j = journal([ev(9030, 'status_in_progress', '2026-11-03T10:00:00Z')]);
  const r = recorder({ ok: false, error: 'busy' });
  const moved = await moveStatus(9030, 'Ready for Deployment', { read: j.read, recordImpl: r.recordImpl, source: 't' });
  assert.equal(moved.ok, false);
  assert.match(moved.error, /journal row was not written \(busy\)/);
  assert.equal(r.rows.length, 1, 'the write was tried');
  assert.equal(readStatus(9030, { read: j.read }).status, 'In Progress');
});

// protects: #209: querySync fails closed with the child's reason and reads its one JSON line
test('#209: querySync throws with the first stderr line, and parses the JSON line', () => {
  const spawn = (/** @type {any} */ answer) => /** @type {any} */ (() => answer);
  assert.throws(() => querySync('SELECT 1', { spawn: spawn({ status: 1, stdout: '', stderr: '\nAccess Denied: dataset\nmore\n' }) }), /^Error: the journal could not be read: Access Denied: dataset$/);
  assert.throws(() => querySync('SELECT 1', { spawn: spawn({ status: null, signal: 'SIGTERM', stdout: '', stderr: '' }) }), /could not be read: exit SIGTERM/);
  assert.throws(() => querySync('SELECT 1', { spawn: spawn({ status: 0, stdout: 'not json\n', stderr: '' }) }), /not one JSON line of rows/);
  assert.deepEqual(querySync('SELECT 1', { spawn: spawn({ status: 0, stdout: '[{"detail":"#1","ts":"1793000000"}]\n', stderr: '' }) }), [{ detail: '#1', ts: '1793000000' }]);
  /** @type {any[]} */
  const seen = [];
  querySync('SELECT 2', { spawn: /** @type {any} */ ((...args) => (seen.push(args), { status: 0, stdout: '[]\n' })) });
  assert.deepEqual([seen[0][1].at(-1), seen[0][2].input], ['--query', 'SELECT 2'], 'the SQL goes on stdin');
});

// protects: #209: the read is plain SQL the SQLite store answers, through the real child and journal.mjs
test('#209: on the SQLite journal, a move written with no board is read back by a fresh child', async (t) => {
  const saved = { project: process.env.RT_GCP_PROJECT, off: process.env.RT_QUALITY_OFF };
  t.after(() => {
    process.env.RT_GCP_PROJECT = saved.project;
    process.env.RT_QUALITY_OFF = saved.off;
  });
  process.env.RT_GCP_PROJECT = 'none';
  delete process.env.RT_QUALITY_OFF;
  const moved = await moveStatus(9040, 'In Progress', { now: new Date('2026-11-03T13:00:00Z'), source: 'board-off-test' });
  assert.deepEqual(moved, { ok: true, moved: true, from: null, to: 'In Progress' });
  assert.deepEqual(journalStatuses([9040, 9041]), new Map([[9040, { status: 'In Progress', updatedAt: '2026-11-03T13:00:00.000Z' }], [9041, { status: null, updatedAt: null }]]));
});

// protects: #209: with no board the make-up never asks for a board item or a board Status
test('#209: plan-lint with no board raises neither board problem, and the car reads its Status or Todo', () => {
  const body = fs.readFileSync(path.join(here, 'fixtures/train-1420-before-inspection.md'), 'utf8');
  const plan = planOf(body, 1420);
  const car = (/** @type {number} */ c) => ({ title: `car ${c}`, open: true, effort: 'medium', size: { lines: 90 }, refused: [], labels: ['P2', 'rational-trains'], milestone: 'Phase 5', onBoard: false, status: c === plan.order[0] ? 'In Progress' : null });
  const facts = {
    train: 1420,
    title: 'Autopilot train: Honest Numbers 0.5.27',
    head: { state: 'draft', stateWord: 'draft', kind: 'standard', kindWord: 'standard', version: '0.5.27', kindRefusal: null, shortName: 'Honest Numbers. It is the label', manual: 'none for Owner.' },
    whatsNew: { found: false, text: null },
    lanes: 2,
    milestone: 'Phase 5',
    plan,
    subIssues: plan.order.map((number) => ({ number, open: true })),
    cars: Object.fromEntries(plan.order.map((c) => [c, car(c)])),
    outside: {},
    vehicles: [],
    prs: [],
    check: { head: '50eb554e00000000', stale: [], unplaced: [], version: { main: '0.5.26.0' } },
    files: [],
  };
  const texts = (/** @type {any} */ r) => r.sections.find((/** @type {any} */ s) => s.name === 'The cars').items.map((/** @type {any} */ i) => i.text).join('\n');
  const off = texts(lintMakeUp(facts));
  assert.doesNotMatch(off, /not on the Roadmap board|no board Status/);
  assert.match(off, new RegExp(`#${plan.order[0]} \\(car ${plan.order[0]}\\): .*In Progress`));
  assert.match(off, new RegExp(`#${plan.order[1]} \\(car ${plan.order[1]}\\): .*Todo`));
  assert.match(texts(lintMakeUp(facts, { board: true })), /not on the Roadmap board/, 'with a board the problem stands');
});
