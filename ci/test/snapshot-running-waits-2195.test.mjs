// Imported first: the made-up names, before the code it tests.
import { REPO } from '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { validateSnapshot } from '../../lib/status-schema.mjs';
import { build } from '../../train/snapshot.mjs';

const TRAIN = 7;
const AT = '2026-12-04T11:00:00.000Z';
const T1 = '2026-12-04T09:00:00.000Z';
const T2 = '2026-12-04T09:30:00.000Z';
const TRIP = { step_id: '7:t1', train_issue: String(TRAIN), status: 'open', title: "Tripwire t1: PR #9 of #9 waits for the owner's decision on CI", ts: T1, issue: TRAIN, ordinal: 1, kind: 'decision', blocks: null };
const MERGE = { step_id: '7:m1', train_issue: String(TRAIN), status: 'open', title: "Merge PR #9 of #9: waits for the owner's merge", ts: T2, issue: TRAIN, ordinal: 2, kind: 'decision', blocks: null };
const TRIP_WAIT = { kind: 'manual', train: TRAIN, car: null, what: `step: 7:t1 "${TRIP.title}"`, since: T1, step_id: '7:t1', step_kind: 'decision', title: TRIP.title, blocks: null };

/** @param {string} state @param {Record<string, any>[]} steps @param {[string, string][]} [inputs] */
function snapshotOf(state, steps, inputs = []) {
  const trains = [{ train_issue: String(TRAIN), state, state_at: '1764751200', kind: 'standard', short_name: 'Doors', version: '0.9.98' }];
  const rows = inputs.map(([input, value]) => ({ train_issue: String(TRAIN), input, value, said_at: AT }));
  const status = { rows: { cars: [], reviews: [], tests: [], costs: [], steps, gates: [], handbacks: [], roles: [], events: [], inputs: rows, trains }, error: null };
  return build({ trains }, /** @type {any} */ ({ by: 'heartbeat', at: AT, repo: REPO, deployment: null, rowsAt: AT, journalError: null, dispatcher: null, beats: {}, lanes: {}, versions: null, closeoutReviewers: null, systemName: 'Shop', inbox: { rows: [], at: AT, error: null }, inputsAt: AT, inputsReadAt: AT, status, previous: null, question: null }));
}

// protects: [2195-d2dc50] a running train's tripwire hold never reaching the owner's waits, or staying there once done or dropped
test('[2195-d2dc50] a running train: its open tripwire step waits with its step_id, and leaves once done or dropped', () => {
  const open = snapshotOf('running', [TRIP]);
  assert.deepEqual([validateSnapshot(open), open.status.waiting], [[], [TRIP_WAIT]]);
  assert.equal(open.status.trains[0].manual, null, 'a running train still has no manual tail');
  for (const status of ['done', 'dropped']) assert.deepEqual(snapshotOf('running', [{ ...TRIP, status }]).status.waiting, [], status);
});

// protects: the grill's G2, a parked merge waiting twice (as merge and as manual) or again as manual once Authority is given
test('[2195-d2dc50] a parked merge waits once, as merge, and not at all once Authority is given, its step still open', () => {
  const held = snapshotOf('running', [TRIP, MERGE]).status.waiting;
  assert.deepEqual(held.map((w) => [w.kind, w.step_id]), [['manual', '7:t1'], ['merge', '7:m1']]);
  assert.deepEqual(snapshotOf('running', [MERGE], [['go:Authority', 'ticked']]).status.waiting, []);
});

// protects: review S1, the tail groomed before the start pushed as a stop the moment the train runs
test('[2195-d2dc50] a step groomed before the train started running is its tail, never a stop', () => {
  const groomed = { ...TRIP, step_id: '7:g1', title: 'Apply supabase migration 20261204000000_doors', ts: '2025-12-01T08:00:00.000Z', kind: 'migration' };
  assert.deepEqual(snapshotOf('running', [groomed, TRIP]).status.waiting, [TRIP_WAIT]);
});

// protects: [2195-d6a49e] a finished train's tail and its waits changed by the running trains' waits
test("[2195-d6a49e] an arrived train's tail is as before: every open step, a merge's included, waits since the tail's read", () => {
  const arrived = snapshotOf('arrived', [TRIP, MERGE], [['manual', 'open']]);
  assert.deepEqual(arrived.status.waiting.map((w) => [w.kind, w.step_id, w.since]), [['manual', '7:m1', AT], ['manual', '7:t1', AT]]);
  assert.deepEqual(arrived.status.trains[0].manual.open.map((s) => s.step_id), ['7:m1', '7:t1']);
});
