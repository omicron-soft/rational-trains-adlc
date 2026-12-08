import { FAKE } from '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { admissionName, admit, gcsStore, leases, localStore, main as leaseMain, objectName, renew, syncLeases, take } from '../../train/lease.mjs';
import { startFakeGcs } from '../../cloud-reviewer/test/fake-gcs.mjs';

const BUCKET = `${FAKE.project}-train-locks`;
const MIN = 60_000;
const T0 = Date.parse('2026-11-26T12:00:00Z');
const TRAIN = 1595;
const made = [];
after(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});

/** Each test runs on both lease stores, as the gate meets them. */
const BACKENDS = [
  ['Cloud Storage', async () => {
    const fake = await startFakeGcs({ bucket: BUCKET });
    return { store: gcsStore({ bucket: BUCKET, base: fake.url }), done: () => fake.close() };
  }],
  ['leases.db', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-1581-cap-'));
    made.push(dir);
    return { store: localStore({ file: path.join(dir, 'leases.db') }), done: () => {} };
  }],
];

const at = (ms) => () => ms;
const one = { ttlMs: 60 * MIN, holder: 'test', deployment: null };
const ask = (store, [lane, car, nowMs, cap]) => admit({ store, lane, train: TRAIN, car, cap, now: at(nowMs), ...one });
const liveCars = async (store, nowMs) => (await leases({ store })).filter((l) => l.lease && Date.parse(l.lease.expires_at) > nowMs).map((l) => l.lease.car).sort();

for (const [name, open] of BACKENDS) {
  // protects: two gates at one moment both counting one free slot and both taking a lane past the train's cap
  test(`${name}: simultaneous requests for the final slot: one lane taken, the other refused as full, and the lock gone`, async () => {
    const { store, done } = await open();
    try {
      assert.equal((await ask(store, ['1', 1581, T0, 2])).outcome, 'taken');
      const both = await Promise.all([ask(store, ['2', 1593, T0, 2]), ask(store, ['3', 1596, T0, 2])]);
      assert.deepEqual(both.map((r) => r.outcome).sort(), ['full', 'taken'], JSON.stringify(both.map((r) => r.outcome)));
      const full = /** @type {any} */ (both.find((r) => r.outcome === 'full'));
      assert.deepEqual([full.cap, full.held.map((h) => h.lease.car).sort()], [2, [1581, both.find((r) => r.outcome === 'taken').lease.car].sort()]);
      assert.equal((await liveCars(store, T0)).length, 2);
      assert.equal(await store.read(admissionName(TRAIN)), null, 'every admission gives its lock back');
      assert.equal((await ask(store, ['4', 1597, T0, null])).outcome, 'taken', 'no cap recorded counts nothing');
      assert.equal((await ask(store, ['5', 9001, T0, 1])).outcome, 'full', "the cap is the train's: its other cars count");
    } finally {
      done();
    }
  });

  // protects: a car re-run at the gate refused by its own lane, or its expired lease brought back without a slot
  test(`${name}: a car's own live lease is reused uncounted; its expired one counts like a new car`, async () => {
    const { store, done } = await open();
    try {
      await ask(store, ['1', 1581, T0, 1]);
      const again = await ask(store, ['1', 1581, T0 + 10 * MIN, 1]);
      assert.equal(again.outcome, 'renewed', 'the cap of 1 is its own lane');
      await ask(store, ['2', 1593, T0 + 80 * MIN, 1]);
      assert.equal((await ask(store, ['1', 1581, T0 + 80 * MIN, 1])).outcome, 'full', 'expired, it waits for the slot #1593 took');
    } finally {
      done();
    }
  });

  // protects: an expired lease left in the count, or a heartbeat reviving it past the cap after a replacement took its slot
  test(`${name}: expiry, a replacement admitted on another lane, then the expired lease's renewal fails`, async () => {
    const { store, done } = await open();
    try {
      await ask(store, ['1', 1581, T0, 2]);
      await ask(store, ['2', 1593, T0 + 30 * MIN, 2]);
      assert.equal((await ask(store, ['3', 1596, T0 + 59 * MIN, 2])).outcome, 'full', 'still live at +59');
      const raced = await store.read(objectName('1'));
      const replaced = await ask(store, ['3', 1596, T0 + 61 * MIN, 2]);
      assert.deepEqual([replaced.outcome, replaced.gone?.map((l) => l.car)], ['taken', [1581]]);
      assert.deepEqual(await store.replace(objectName('1'), raced?.body ?? '', String(raced?.generation)), { ok: false, status: 412 }, 'a renewal that read it before loses its write');
      const late = await renew({ store, lane: '1', train: TRAIN, car: 1581, now: at(T0 + 62 * MIN), cap: async () => 2, ...one });
      assert.equal(late.outcome, 'gone');
      assert.deepEqual(await liveCars(store, T0 + 62 * MIN), [1593, 1596]);
    } finally {
      done();
    }
  });

  // protects: the heartbeat renewing an expired lease while the train already holds its cap
  test(`${name}: renewal at capacity: the heartbeat brings an expired lease back only through admission`, async () => {
    const { store, done } = await open();
    try {
      await ask(store, ['1', 1581, T0, 2]);
      await ask(store, ['2', 1593, T0 + 30 * MIN, 2]);
      const capped = await syncLeases({ store, train: TRAIN, statuses: {}, now: at(T0 + 61 * MIN), cap: async () => 1, ...one });
      assert.deepEqual(capped.lines, [`lane 1: car #1581's lease expired, and train #${TRAIN}'s cap of 1 is full: not taken again`, 'lane 2: renewed for car #1593 until 2026-11-26 14:01 UTC']);
      assert.deepEqual(await liveCars(store, T0 + 61 * MIN), [1593]);
      const blind = await renew({ store, lane: '1', train: TRAIN, car: 1581, now: at(T0 + 62 * MIN), ...one });
      assert.equal(blind.outcome, 'expired', 'with no cap to check, never renewed');
      const room = await syncLeases({ store, train: TRAIN, statuses: {}, now: at(T0 + 63 * MIN), cap: async () => 2, ...one });
      assert.equal(room.lines[0], 'lane 1: renewed for car #1581 until 2026-11-26 14:03 UTC');
    } finally {
      done();
    }
  });

  // protects: a killed gate's lock holding every admission of its train for ever, or one still held being walked past
  test(`${name}: a live lock makes the next admission busy; a lock past its 2 minutes is taken over`, async () => {
    const { store, done } = await open();
    try {
      await store.create(admissionName(TRAIN), JSON.stringify({ lease_id: 'x', lane: '9', train: TRAIN, car: 1, holder: 'killed', expires_at: new Date(T0 + 2 * MIN).toISOString() }));
      const busy = await admit({ store, lane: '1', train: TRAIN, car: 1581, cap: 2, now: at(T0), pause: async () => {}, ...one });
      assert.equal(busy.outcome, 'busy');
      assert.equal((await ask(store, ['1', 1581, T0 + 3 * MIN, 2])).outcome, 'taken');
      assert.equal(await store.read(admissionName(TRAIN)), null);
    } finally {
      done();
    }
  });

  // protects (PR #1706, S1): one heartbeat admission deleting the train's other expired leases before their own turn
  test(`${name}: after a sleep, the heartbeat brings back every running car's expired lease the cap has room for`, async () => {
    const { store, done } = await open();
    try {
      await ask(store, ['1', 1581, T0, 2]);
      await ask(store, ['2', 1593, T0, 2]);
      const woke = await syncLeases({ store, train: TRAIN, statuses: {}, now: at(T0 + 90 * MIN), cap: async () => 2, ...one });
      assert.deepEqual(woke.lines, ['lane 1: renewed for car #1581 until 2026-11-26 14:30 UTC', 'lane 2: renewed for car #1593 until 2026-11-26 14:30 UTC']);
      assert.deepEqual(await liveCars(store, T0 + 90 * MIN), [1581, 1593]);
      const next = await ask(store, ['3', 1596, T0 + 90 * MIN, 2]);
      assert.equal(next.outcome, 'full', 'the next gate counts both running cars');
    } finally {
      done();
    }
  });

  // protects (PR #1706, C1): a lane taken, then the lock unreadable: the WAIT leaves the lane leased to a car that never starts
  test(`${name}: a lock that cannot be read after the take gives the lane back and fails the admission`, async () => {
    const { store, done } = await open();
    try {
      let lockReads = 0;
      const flaky = { ...store, read: async (/** @type {string} */ n) => {
        if (n === admissionName(TRAIN) && ++lockReads === 2) throw new Error('HTTP 503');
        return store.read(n);
      } };
      await assert.rejects(() => ask(flaky, ['1', 1581, T0, 2]), /HTTP 503/);
      assert.equal(await store.read(objectName('1')), null, 'the lane it took is given back');
    } finally {
      done();
    }
  });

  // protects (PR #1706, C2): a stale admission renewing, then deleting, the lease a successor admitted for the same car
  test(`${name}: an admission whose lock was lost meanwhile never writes over nor deletes its successor's lease`, async () => {
    const { store, done } = await open();
    try {
      await ask(store, ['1', 1581, T0, 2]);
      let paused = false;
      const slow = { ...store, read: async (/** @type {string} */ n) => {
        const r = await store.read(n);
        if (n === objectName('1') && !paused) {
          paused = true;
          await store.remove(admissionName(TRAIN), String((await store.read(admissionName(TRAIN)))?.generation));
          assert.equal((await ask(store, ['1', 1581, T0 + 63 * MIN, 2])).outcome, 'renewed', 'the successor admits the car');
        }
        return r;
      } };
      const stale = await admit({ store: slow, lane: '1', train: TRAIN, car: 1581, cap: 2, now: at(T0 + 61 * MIN), ...one });
      assert.equal(stale.outcome, 'busy');
      const lane = parseJson((await store.read(objectName('1')))?.body);
      assert.equal(lane.renewed_at, new Date(T0 + 63 * MIN).toISOString(), "the successor's lease stands as it wrote it");
    } finally {
      done();
    }
  });

  // protects (PR #1706, C3): a renewal judged live at one moment and written from a later one, past its expiry
  test(`${name}: a renewal is judged and written from one reading of the clock`, async () => {
    const { store, done } = await open();
    try {
      await ask(store, ['1', 1581, T0, null]);
      const ticks = [T0 + 60 * MIN - 10, T0 + 60 * MIN + 10];
      const clock = () => ticks.shift() ?? T0 + 60 * MIN + 10;
      const r = await renew({ store, lane: '1', train: TRAIN, car: 1581, now: clock, cap: async () => 1, ...one });
      assert.equal(r.outcome, 'renewed');
      assert.equal(r.lease?.renewed_at, new Date(T0 + 60 * MIN - 10).toISOString(), 'written from the moment it was judged live');
    } finally {
      done();
    }
  });
}

const parseJson = (/** @type {string | undefined} */ s) => JSON.parse(s ?? 'null');

// protects: lease.mjs take --cap printing no WAIT line the gate reads, or taking a lane past the cap
test('lease.mjs take --cap: a full train is exit 2 with its WAIT line; a bad cap is a usage error', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-1581-cli-'));
  made.push(dir);
  const store = localStore({ file: path.join(dir, 'leases.db') });
  await take({ store, lane: '1', train: TRAIN, car: 1581, now: at(Date.now()), ...one });
  const said = [];
  const write = process.stdout.write;
  process.stdout.write = (/** @type {any} */ s) => (said.push(String(s)), true);
  try {
    assert.equal(await leaseMain(['take', '--lane', '2', '--train', String(TRAIN), '--car', '1593', '--cap', '1'], { store }), 2);
  } finally {
    process.stdout.write = write;
  }
  assert.deepEqual(said, [`lease: WAIT: lanes: train #${TRAIN}'s cap of 1 lane is full (lane 1: car #1581); run the gate again once one is free\n`]);
  const err = process.stderr.write;
  process.stderr.write = () => true;
  try {
    assert.equal(await leaseMain(['take', '--lane', '2', '--train', String(TRAIN), '--car', '1593', '--cap', '0'], { store }), 64);
    assert.equal(await leaseMain(['renew', '--lane', '2', '--train', String(TRAIN), '--car', '1593', '--cap', '2'], { store }), 64);
  } finally {
    process.stderr.write = err;
  }
});
