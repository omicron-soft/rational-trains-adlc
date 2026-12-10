// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { MEMORY_FILE } from '../../train/notify-decisions.mjs';
import { SNAPSHOT_SQL, writeSnapshot } from '../../train/snapshot.mjs';

const made = [];
after(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});
const tmp = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'push-2195-'));
  made.push(dir);
  return dir;
};

const AT = '2026-12-04T11:00:00.000Z';
const TITLE = "Tripwire t1: PR #9 of #9 waits for the owner's decision on CI";
const TRAIN = [{ train_issue: '7', state: 'running', state_at: '1764751200', kind: 'standard', short_name: 'Doors', version: '0.9.98' }];
const TRIP = { step_id: '7:t1', train_issue: '7', status: 'open', title: TITLE, ts: '2026-12-04T09:00:00.000Z', issue: 7, ordinal: 1, kind: 'decision', blocks: null };
const LINE = `#7 manual: step: 7:t1 "${TITLE}"`;
const PUSH = `⏳ DECIDE #7 waits for you (1 new):\n${LINE}`;
const memory = (/** @type {string} */ dir) => JSON.parse(fs.readFileSync(path.join(dir, MEMORY_FILE), 'utf8'));

/**
 * One heartbeat's snapshot write, the journal holding the running train #7 and its `steps`; what the beat said.
 * @param {string} dir @param {Record<string, any>[]} steps @param {(m: string) => boolean | null} send
 */
async function beat(dir, steps, send) {
  /** @type {string[]} */
  const said = [];
  await writeSnapshot({
    dir,
    by: 'heartbeat',
    train: 7,
    env: { RT_INBOX: 'folder:/nowhere/inbox' },
    now: () => new Date(AT),
    warn: () => {},
    beatSay: (line) => said.push(line),
    send,
    tell: false,
    writerImpl: () => ({ version: '0.8.3', sha: null }),
    versionsImpl: () => null,
    closeoutImpl: () => null,
    inboxImpl: async () => [],
    telemetryImpl: () => ({}),
    machineImpl: async () => null,
    freshnessImpl: () => ({ store: 'bigquery', synced_at: AT, stale: false, why: null }),
    queryImpl: async (sql) => (sql === SNAPSHOT_SQL ? TRAIN : String(sql).includes('manual_steps_latest') ? steps : []),
  });
  return said;
}

// protects: [2195-9cf017] a running train's stop never pushed, or pushed again at every tick
test('[2195-9cf017] the tripwire hold of a running train is pushed once and remembered; the next tick sends nothing; done, it is cleared', async () => {
  const dir = tmp();
  /** @type {string[]} */
  const sent = [];
  const send = (/** @type {string} */ m) => (sent.push(m), true);
  assert.deepEqual([await beat(dir, [TRIP], send), await beat(dir, [TRIP], send)], [[], []]);
  assert.deepEqual(sent, [PUSH]);
  assert.deepEqual([Object.values(memory(dir).told).map((w) => w.step_id), memory(dir).pending], [['7:t1'], []]);
  await beat(dir, [{ ...TRIP, status: 'done' }], send);
  assert.deepEqual([sent.length, memory(dir).told], [2, {}]);
});

// protects: [2195-02d9ed] a push that failed or found no channel counted as told and said nowhere
test('[2195-02d9ed] a send that fails is a !! line of each beat, retried, until a send succeeds', async () => {
  const dir = tmp();
  /** @type {boolean[]} */
  const answers = [false, false, true];
  /** @type {string[]} */
  const tries = [];
  const send = (/** @type {string} */ m) => (tries.push(m), answers.length ? answers.shift() : true);
  assert.deepEqual(await beat(dir, [TRIP], send), [`!! push not delivered: ${LINE} (1 tries)`]);
  assert.deepEqual(await beat(dir, [TRIP], send), [`!! push not delivered: ${LINE} (2 tries)`]);
  assert.deepEqual(await beat(dir, [TRIP], send), [], 'delivered');
  assert.deepEqual(await beat(dir, [TRIP], send), [], 'told, never sent again');
  assert.deepEqual(tries, [PUSH, PUSH, PUSH]);
});

// protects: [2195-02d9ed] a new wait sent to no channel counted as told and said nowhere, or retried against #836
test('[2195-02d9ed] a new wait sent to no channel is never retried, and is a !! line of each beat until a later send succeeds', async () => {
  const dir = tmp();
  const RULING = { ...TRIP, step_id: '7:r2', title: 'Ruling r2: the owner rules on the lanes' };
  /** @type {string[]} */
  const tries = [];
  const none = (/** @type {string} */ m) => (tries.push(m), null);
  const said = [`!! push not delivered: ${LINE} (1 tries)`];
  assert.deepEqual([await beat(dir, [TRIP], none), await beat(dir, [TRIP], none)], [said, said]);
  assert.deepEqual(tries, [PUSH], 'never retried (#836)');
  assert.deepEqual(await beat(dir, [TRIP, RULING], () => true), [], 'a send that succeeds');
  const gone = tmp();
  await beat(gone, [TRIP], none);
  assert.deepEqual(await beat(gone, [], none), [], 'the wait cleared');
});
