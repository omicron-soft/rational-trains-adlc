import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { manualStepRow } from '../../quality/journal.mjs';
import { mergeTitle } from '../../train/authority.mjs';
import { authorityHold } from '../../train/queue-authority.mjs';
import { stepOf } from '../../train/render.mjs';
import { pathTrips } from '../../train/tripwire.mjs';

const TRAIN = 7;
const PR = 9;
const HEAD = 'b'.repeat(40);
const TARGET = 'a'.repeat(40);
const AT = '2026-12-05T09:00:00.000Z';
const ON = { RT_QUALITY_OFF: '' };
const OFF = { RT_QUALITY_OFF: '1' };
const TICKED = new Map([['go:Authority', 'ticked']]);
const UNTICKED = new Map([['authority_edit', 'none']]);
const fail = (/** @type {string} */ what) => async () => {
  throw new Error(what);
};

/** @param {{ title?: string, status?: string, why?: string | null }} [o] */
const parkedRow = ({ title = mergeTitle(PR, null, TRAIN), status = 'open', why = `candidate ${HEAD} tested on main at ${TARGET}` } = {}) =>
  manualStepRow({ train: TRAIN, step: '7:m1', ordinal: 1, issue: TRAIN, title, status, why, owner: 'owner', kind: 'decision', source: 'authority', ts: AT, recordedAt: AT });

/** @param {Record<string, any>[]} rows @param {Record<string, any>} [more] */
function hold(rows = [], more = {}) {
  const lines = /** @type {string[]} */ ([]);
  const written = /** @type {Record<string, any>[]} */ ([]);
  const authority = authorityHold({
    train: TRAIN, env: ON, owners: ['example-owner'], refresh: () => null, inputs: async () => UNTICKED, now: () => AT,
    steps: async () => rows.map((r) => stepOf(r, new Set([TRAIN]))).filter((s) => s != null),
    write: async (w) => (written.push(...w), { ok: true }), leases: async () => ['lane 1: released'],
    go: async () => {}, onIssue: () => assert.fail('the journal is on'), ...more,
  });
  const log = (/** @type {string} */ l) => lines.push(l);
  /** @param {string} [target] */
  const park = (target = 'main') => authority.park({ pr: PR, target, head: HEAD, testedTarget: TARGET, prHead: { branch: 'fix/9-x', title: 'fix: x (#9)', local: 'car' }, run: /** @type {any} */ ({ pushing: true, candidate: { sha: HEAD, ref: 'car' } }), sh: () => assert.fail('published already'), log });
  return { authority, lines, written, log, park };
}

/** @param {Promise<unknown>} run @param {RegExp} said */
const stopped = (run, said) => assert.rejects(run, (/** @type {any} */ e) => (assert.equal(e.step, 'Authority'), assert.equal(e.merged, false), assert.match(e.message, said), true));

// protects: [2060-3f6d06] the Authority hold's every branch, the journal off and on, its failed reads and writes each holding the merge
test('[2060-3f6d06] with the journal off the box alone decides, and an unread box merges nothing', async () => {
  const ticked = hold([], { env: OFF, onIssue: () => true, steps: fail('never read') });
  assert.equal(await ticked.park(), null);
  assert.ok(ticked.lines.includes('== Authority: its box is ticked (the journal is off here, RT_QUALITY_OFF=1: the box alone decides)'), ticked.lines.join('\n'));

  const unticked = hold([], { env: OFF, onIssue: () => false, steps: fail('never read'), write: fail('never written') });
  const held = await unticked.park('train/0.8.0');
  assert.deepEqual(held, { step: null, candidate: HEAD, target: 'train/0.8.0', tested: TARGET, ref: 'car', why: 'Authority is unticked (the journal is off here, RT_QUALITY_OFF=1: no step records the wait, and the owner merges it by hand)' });
  assert.ok(unticked.lines.some((l) => l.endsWith('; the owner merges it by hand. Nothing was merged')), unticked.lines.join('\n'));
  assert.ok(unticked.lines.includes('== lease: lane 1: released'));

  await stopped(hold([], { env: OFF, onIssue: () => assert.fail('gh is down') }).park(), /^Authority: train #7's issue could not be read \(gh is down\)/);
});

test('[2060-3f6d06] a failed refresh is said and the rows decide; unread inputs, steps or a failed write merge nothing', async () => {
  const unread = hold([], { refresh: () => 'the tick lock is held', inputs: fail('no journal') });
  await stopped(unread.park(), /inputs could not be read from the journal \(no journal\)/);
  assert.ok(unread.lines.includes("== Authority: train #7 was not read from GitHub again (the tick lock is held): the journal's rows decide"));
  await stopped(hold([], { steps: fail('steps down') }).park(), /train #7's steps could not be read \(steps down\): nothing was merged/);
  await stopped(hold([], { write: async () => ({ ok: false, error: 'quota' }) }).park(), /its step 7:m1 could not be written \(quota\)/);
});

test('[2060-3f6d06] a parked candidate unchanged skips its tests, stays open without a second row, and goes on once Authority is ticked', async () => {
  const open = parkedRow();
  const again = hold([open]);
  assert.deepEqual(await again.authority.tested({ pr: PR, target: 'main', head: HEAD, testedTarget: TARGET, log: again.log }), { run: 'parked 7:m1', sha: HEAD, line: `tests: skipped, the parked candidate ${HEAD.slice(0, 8)} passed them on main at ${TARGET.slice(0, 8)} (#1981)` });
  assert.equal(await again.authority.tested({ pr: PR, target: 'main', head: 'c'.repeat(40), testedTarget: TARGET, log: again.log }), null, 'a moved head runs its tests');
  assert.equal((await again.park())?.step, '7:m1');
  assert.deepEqual(again.written, [], 'the same candidate writes nothing');
  assert.ok(again.lines.includes('== Authority: its step 7:m1 is open already, for this candidate'));

  const given = hold([open], { inputs: async () => TICKED });
  assert.equal(await given.park(), null);
  await given.authority.merged({ pr: PR, log: given.log });
  assert.deepEqual(given.written.map((r) => [r.step_id, r.status, r.why]), [['7:m1', 'done', 'Authority its box is ticked (a station before #1981 records no grant of its own): the queue merged it']]);
  await given.authority.merged({ pr: PR, log: given.log });
  assert.equal(given.written.length, 1, 'merged marks the resumed step once');

  const unwritten = hold([open], { inputs: async () => TICKED, write: fail('quota') });
  await unwritten.park();
  await unwritten.authority.merged({ pr: PR, log: unwritten.log });
  assert.ok(unwritten.lines.includes('!! Authority: its step 7:m1 was not marked done (quota): PR #9 is merged, and the owner marks it done'));
});

test("[2060-3f6d06] a parked car's go is read again before it goes on, and unread steps leave its step open for the owner", async () => {
  const car = parkedRow({ title: mergeTitle(PR, 2060, TRAIN), why: `candidate ${HEAD} tested on train/0.8.0 at ${TARGET}` });
  await stopped(hold([car], { inputs: async () => TICKED, go: fail('the plan moved') }).park('train/0.8.0'), /^Authority: its step 7:m1 waits on the go: the plan moved; nothing was merged$/);
  const unread = hold([], { inputs: async () => TICKED, steps: fail('steps down') });
  assert.equal(await unread.park('train/0.8.0'), null);
  assert.ok(unread.lines.includes("!! Authority: train #7's steps could not be read (steps down): a parked step of PR #9 stays open until the owner marks it done"));
});

// protects: a dot path outside the extra globs held, or a dotted extra glob that matches its undotted twin
test('[2060-b4c0e4] dot names match only where the glob reaches them', () => {
  const trips = pathTrips({ prefix: '', migrations: null, extra: ['infra/**', '*.tf'] });
  assert.deepEqual(['infra/.env', 'infra/.a/.b', '.main.tf', 'infra', 'src/.env', 'a/b.tf', 'infra.tf'].map(trips), ['product', 'product', 'product', 'product', null, null, 'product']);
});
