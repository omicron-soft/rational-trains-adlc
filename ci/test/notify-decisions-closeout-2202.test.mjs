// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { decide, MEMORY_FILE, trainOfEntry, undeliveredOf } from '../../train/notify-decisions.mjs';
import { SNAPSHOT_SQL, writeSnapshot } from '../../train/snapshot.mjs';

const made = [];
after(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});
const tmp = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'closeout-2202-'));
  made.push(dir);
  return dir;
};
const memory = (/** @type {string} */ dir) => JSON.parse(fs.readFileSync(path.join(dir, MEMORY_FILE), 'utf8'));

const T0 = Date.parse('2026-12-08T10:00:00.000Z');
const iso = (/** @type {number} */ min) => new Date(T0 + min * 60_000).toISOString();
const WINDOW = '<15% of the 5-hour window left, with 1 lane(s) running';
const TOUCHES = 'touches: car #11 overlaps a car in progress; start another, or run the gate again once it is Done';
const DISK = 'disk: 4 GB free under the floor of 10 GB; free space, then run the gate again';
const gate = (/** @type {string} */ what) => ({ kind: 'gate', train: 7, car: 11, what, since: iso(0) });
const snap = (/** @type {any[]} */ waiting, /** @type {number} */ min) => ({ status: { sources: { journal: { ok: true, stale: false, read_at: iso(min) }, inbox: { ok: true } }, waiting } });

/** @param {string} dir @param {any[]} waiting @param {number} min @param {(m: string) => boolean | null} [send] */
function at(dir, waiting, min, send = () => true) {
  /** @type {string[]} */
  const sent = [];
  decide(snap(waiting, min), { dir, now: () => new Date(T0 + min * 60_000), send: (m) => (sent.push(m), send(m)) });
  return sent;
}

// protects: [2265-4b6edc] an undelivered push that names no train, so no beat can tell whose it is
test('[2265-4b6edc] pending and unsent entries carry the wait\'s train; an entry written before reads it from its id', () => {
  const none = tmp();
  at(none, [{ kind: 'manual', train: 7, car: null, what: 'step: 7:t1', since: iso(0) }], 0, () => null);
  assert.deepEqual(memory(none).unsent.map((u) => u.train), [7]);
  const failed = tmp();
  at(failed, [{ kind: 'blocked', train: 6, car: 12, what: 'a block', since: iso(0) }], 0, () => false);
  assert.deepEqual(memory(failed).pending.map((p) => p.train), [6]);
  assert.deepEqual([trainOfEntry({ id: 'manual:8:12:step', what: 'x', first_at: iso(0), tries: 1 }), trainOfEntry({ id: 'go:9', change: 'new', first_at: iso(0), tries: 1 })], [8, 9]);
});

const TRAINS = ['6', '7'].map((t) => ({ train_issue: t, state: 'running', state_at: '1764751200', kind: 'standard', short_name: `T${t}`, version: `0.9.9${t}` }));
const stepOf = (/** @type {string} */ t) => ({ step_id: `${t}:t1`, train_issue: t, status: 'open', title: `Ruling of #${t}`, ts: '2026-12-04T09:00:00.000Z', issue: Number(t), ordinal: 1, kind: 'decision', blocks: null });

/** @param {string} dir @param {number} train */
async function beat(dir, train) {
  /** @type {string[]} */
  const said = [];
  await writeSnapshot({
    dir,
    by: 'heartbeat',
    train,
    env: { RT_INBOX: 'folder:/nowhere/inbox' },
    now: () => new Date('2026-12-04T11:00:00.000Z'),
    warn: () => {},
    beatSay: (line) => said.push(line),
    send: () => null,
    tell: false,
    writerImpl: () => ({ version: '0.8.3', sha: null }),
    versionsImpl: () => null,
    closeoutImpl: () => null,
    inboxImpl: async () => [],
    telemetryImpl: () => ({}),
    machineImpl: async () => null,
    freshnessImpl: () => ({ store: 'bigquery', synced_at: '2026-12-04T11:00:00.000Z', stale: false, why: null }),
    queryImpl: async (sql) => (sql === SNAPSHOT_SQL ? TRAINS : String(sql).includes('manual_steps_latest') ? ['6', '7'].map(stepOf) : []),
  });
  return said;
}

// protects: [2265-910bfa] one train's conductor posting every other train's undelivered pushes on its own issue
test('[2265-910bfa] with unsent waits of #6 and #7 in memory, #7\'s beat says only #7\'s line', async () => {
  const dir = tmp();
  await beat(dir, 7);
  assert.deepEqual(memory(dir).unsent.map((u) => u.train).sort(), [6, 7], 'both trains\' waits are unsent');
  const said = await beat(dir, 7);
  assert.equal(said.length, 1);
  assert.match(said[0], /^!! push not delivered: #7 manual: /);
  assert.deepEqual(undeliveredOf(dir, 6).length, 1);
  assert.deepEqual(undeliveredOf(dir).length, 2, 'no train named: every line');
});

// protects: [2265-8784f5] a train stalled silently on a disk floor after its window wait was told late
test('[2265-8784f5] a late push on a window wait, then a disk-floor WAIT with no GO between, gives one "waits for you" push', () => {
  const dir = tmp();
  assert.deepEqual(at(dir, [gate(WINDOW)], 0), []);
  assert.match(at(dir, [gate(WINDOW)], 120)[0], /^⏳ #7 car #11 has waited 2 h on /);
  assert.ok(memory(dir).told['gate:7:11'].late_ms != null);
  assert.deepEqual(at(dir, [gate(DISK)], 130), [`⏳ DECIDE #7 waits for you (1 new):\n#7 car #11 gate: ${DISK}`]);
  assert.deepEqual(at(dir, [gate(DISK)], 140), [], 'told once');
});

// protects: [2265-8784f5] a failed owner push that forgot the late-told wait, so no retry and no clearance (review C1)
test('[2265-8784f5] a failed "waits for you" push keeps the late-told wait: retried while it waits, its clearance said once it is gone', () => {
  const dir = tmp();
  at(dir, [gate(WINDOW)], 0);
  at(dir, [gate(WINDOW)], 120);
  assert.equal(at(dir, [gate(DISK)], 130, () => false).length, 1);
  assert.ok(memory(dir).told['gate:7:11'].late_ms != null, 'the told wait stays');
  assert.match(at(dir, [gate(DISK)], 135)[0], /^⏳ DECIDE #7 waits for you/, 'retried');
  const gone = tmp();
  at(gone, [gate(WINDOW)], 0);
  at(gone, [gate(WINDOW)], 120);
  at(gone, [gate(DISK)], 130, () => false);
  assert.deepEqual(at(gone, [], 140), ['✅ #7: 1 no longer waits for you; nothing waits for you now.']);
});

// protects: [2265-5ca35a] a late-told wait pushed again at every write while it still clears by itself
test('[2265-5ca35a] a late-told wait whose reason still clears by itself is not pushed again', () => {
  const dir = tmp();
  at(dir, [gate(WINDOW)], 0);
  assert.equal(at(dir, [gate(WINDOW)], 120).length, 1);
  assert.deepEqual([at(dir, [gate(TOUCHES)], 130), at(dir, [gate(WINDOW)], 140)], [[], []]);
});
