// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { pushStep } from '../../train/gate-row.mjs';
import { clearsItself, decide, MEMORY_FILE, QUIET_LIMIT_MS, sendPush } from '../../train/notify-decisions.mjs';
import { gateWaitsOf, SNAPSHOT_SQL, writeSnapshot } from '../../train/snapshot.mjs';
import { writeUi } from '../../train/watch/ui-settings.mjs';

const made = [];
after(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});
const tmp = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'quiet-1459-'));
  made.push(dir);
  return dir;
};

const T0 = Date.parse('2026-12-08T10:00:00.000Z');
const iso = (/** @type {number} */ min) => new Date(T0 + min * 60_000).toISOString();
const TOUCHES = 'touches: car #11 overlaps a car in progress; start another, or run the gate again once it is Done';
const QUIET = {
  load: 'load 7.5 7.5 above 6, three quarters of 8 cores',
  touches: TOUCHES,
  window: '<15% of the 5-hour window left, with 1 lane(s) running',
  weekly: '<10% of the weekly window left, resets 2026-12-10T07:00:00+00:00',
  lane: 'lane 2 is held by car #12 of train #7; run the gate again once it is free, or start the car in another lane with --lane <k>',
  cap: "lanes: train #7's cap of 2 lanes is full (lane 1: car #12, lane 2: car #13); run the gate again once one is free",
  alone: 'runs alone: car #11 waits for the lanes named above; run the gate again once they are Ready',
};
const gate = (what, since = iso(0), car = 11) => ({ kind: 'gate', train: 7, car, what, since });
const LIVE = new Set([11, 12]);
const snap = (waiting, min) => ({ status: { sources: { journal: { ok: true, stale: false, read_at: iso(min) }, inbox: { ok: true } }, waiting } });

/** One snapshot writer's decision at `min` minutes, what it sent and as which kind. */
function at(dir, waiting, min, send = () => true) {
  /** @type {[string, string | undefined][]} */
  const sent = [];
  const r = decide(snap(waiting, min), { dir, now: () => new Date(T0 + min * 60_000), send: (m, o) => (sent.push([m, o?.kind]), send(m, o)) });
  return { r, sent };
}

// protects: [1459-dbca88] a gate wait the train clears by itself pushed as "waits for you", or never told when it lasts
test('[1459-dbca88] a self-clearing gate wait pushes nothing within its limit and once past it, its retries and a writer restart keeping its age', () => {
  for (const [name, what] of Object.entries(QUIET)) {
    assert.ok(clearsItself(gate(what)), name);
    const dir = tmp();
    for (const min of [0, 10, 60, 119]) assert.deepEqual(at(dir, [gate(what)], min).sent, [], `${name} at ${min} min: a retry keeps the episode's start`);
    const late = at(dir, [gate(what)], 120).sent;
    assert.equal(late.length, 1, name);
    assert.equal(late[0][1], 'waits');
    assert.match(late[0][0], /^⏳ #7 car #11 has waited 2 h on /);
    assert.deepEqual(at(dir, [gate(what)], 180).sent, [], `${name}: exactly one late push`);
  }
  const fresh = tmp();
  assert.match(at(fresh, [gate(TOUCHES, iso(-125))], 0).sent[0][0], /has waited 2 h on touches/, 'a writer with no memory reads the start from waited_s');
});

test('[1459-dbca88] the late push comes once per episode, a clearance starts a new clock, and a failed send is tried again', () => {
  const dir = tmp();
  assert.deepEqual(at(dir, [gate(TOUCHES)], 0).sent, []);
  assert.equal(at(dir, [gate(TOUCHES)], 125, () => false).sent.length, 1, 'past the limit, the channel fails');
  assert.equal(at(dir, [gate(TOUCHES)], 130).sent.length, 1, 'tried again at the next write');
  const cleared = at(dir, [], 140).sent;
  assert.deepEqual(cleared.map(([, kind]) => kind), ['cleared'], 'what was pushed is cleared');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, MEMORY_FILE), 'utf8')).quiet, {}, 'the clearance ends the episode');
  assert.deepEqual(at(dir, [gate(TOUCHES, iso(150))], 150).sent, [], 'a new episode starts its own clock');
  assert.deepEqual(at(dir, [gate(TOUCHES, iso(150))], 150 + QUIET_LIMIT_MS / 60_000 - 1).sent, []);
  assert.equal(at(dir, [gate(TOUCHES, iso(150))], 150 + QUIET_LIMIT_MS / 60_000).sent.length, 1);
});

// protects: [1459-dbca88] another car's GO clearing a car's persistent gate wait (the grill's G3)
test('[1459-dbca88] each car keeps its own gate episode: interleaved WAIT and GO of two cars across the limit, then a restart', () => {
  const row = (car, verdict, min, waited) => ({ train_issue: 7, car_issue: car, verdict, reason: verdict === 'WAIT' ? TOUCHES : null, recorded_at: iso(min), waited_s: waited });
  const rows = [];
  const dir = tmp();
  const told = [];
  for (let min = 0; min <= 130; min += 10) {
    rows.push(row(11, 'WAIT', min, min * 60), row(12, min % 20 ? 'GO' : 'WAIT', min + 1, 0));
    if (min === 70) fs.rmSync(path.join(dir, MEMORY_FILE));
    told.push(...at(dir, gateWaitsOf(rows, 7, LIVE), min + 1).sent);
  }
  assert.deepEqual(gateWaitsOf(rows, 7, LIVE).map((w) => [w.car, w.since]), [[11, iso(0)]], "car #12's GO ends its own wait, never #11's");
  assert.deepEqual(told.map(([m]) => m.split(' on ')[0]), ['⏳ #7 car #11 has waited 2 h'], 'one late push, across a writer that lost its memory');
  assert.deepEqual(gateWaitsOf([...rows, { train_issue: 7, car_issue: null, verdict: 'WAIT', reason: 'x', recorded_at: iso(140), waited_s: null }], 7, LIVE).map((w) => [w.car, w.since]), [[11, iso(0)], [null, iso(140)]], 'the train-wide check apart');
  assert.deepEqual(gateWaitsOf(rows, 7, new Set([12])), [], 'a car merged, closed or off the train waits no more');
  const unkept = [row(11, 'WAIT', 0, null), row(11, 'GO', 5, null), row(11, 'WAIT', 10, null), row(11, 'WAIT', 20, null)];
  assert.deepEqual(gateWaitsOf(unkept, 7, LIVE).map((w) => w.since), [iso(10)], 'no waited_s: the first WAIT after its last GO');
});

// protects: [1459-dbca88] a GO between two writes leaving the next episode the old one's age, or its push swallowed
test('[1459-dbca88] a GO between two writes starts a new episode: no early late push, and the new one told in its turn', () => {
  const dir = tmp();
  for (const min of [0, 60, 110]) at(dir, [gate(TOUCHES, iso(0))], min);
  assert.equal(at(dir, [gate(TOUCHES, iso(0))], 125).sent.length, 1, 'the first episode, past its limit');
  assert.deepEqual(at(dir, [gate(TOUCHES, iso(129))], 130).sent, [], 'GO at 128, WAIT at 129: a new clock, nothing pushed');
  assert.deepEqual(at(dir, [gate(TOUCHES, iso(129))], 200).sent, []);
  assert.equal(at(dir, [gate(TOUCHES, iso(129))], 250).sent.length, 1, 'the new episode is told in its turn');
});

test('[1459-dbca88] the snapshot reads waited_s and makes the gate wait from it', async () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'train-inputs.json'), JSON.stringify({ '7|roster': '11' }));
  const sent = [];
  const train = [{ train_issue: '7', state: 'running', state_at: '1764751200', kind: 'standard', short_name: 'Doors', version: '0.9.98' }];
  const gates = [{ train_issue: 7, car_issue: 11, verdict: 'WAIT', reason: TOUCHES, recorded_at: iso(130), waited_s: 7800 }];
  await writeSnapshot({
    dir,
    by: 'heartbeat',
    train: 7,
    env: { RT_INBOX: 'folder:/nowhere/inbox' },
    now: () => new Date(iso(130)),
    warn: () => {},
    beatSay: () => {},
    send: (m) => (sent.push(m), true),
    tell: false,
    writerImpl: () => ({ version: '0.8.3', sha: null }),
    versionsImpl: () => null,
    closeoutImpl: () => null,
    inboxImpl: async () => [],
    telemetryImpl: () => ({}),
    machineImpl: async () => null,
    freshnessImpl: () => ({ store: 'bigquery', synced_at: iso(130), stale: false, why: null }),
    queryImpl: async (sql) => (sql === SNAPSHOT_SQL ? train : String(sql).includes('waited_s') && String(sql).includes('gate_runs_latest') ? gates : []),
  });
  assert.deepEqual(sent, [`⏳ #7 car #11 has waited 2 h on ${TOUCHES.slice(0, 79)}…`]);
});

// protects: [1459-1161e7] what a person must do held back with the quiet waits
test('[1459-1161e7] a decision, a manual step and a car block still push at once beside a quiet wait', () => {
  const dir = tmp();
  const manual = { kind: 'manual', train: 7, car: null, what: 'step: 7:t1 "a decision"', since: iso(0) };
  const go = { kind: 'go', train: 8, car: null, what: '1 of 3 go boxes unticked', since: iso(0) };
  const blocked = { kind: 'blocked', train: 9, car: 91, what: 'a test that will not pass', since: iso(0) };
  const { sent } = at(dir, [manual, go, blocked, gate(QUIET.load)], 0);
  assert.deepEqual(sent.map(([m]) => m.split('\n')[0]), ['⏳ DECIDE #7 waits for you (1 new):', '⏳ DECIDE #8 waits for you (1 new):', '⛔ BLOCK #9 waits for you (1 new):']);
  assert.doesNotMatch(sent.map(([m]) => m).join('\n'), /load/);
});

// protects: [1459-67a98c] a "no longer waits" for a wait the owner was never told of
test('[1459-67a98c] a quiet wait that clears within its limit says nothing, and a told one left in it is not cleared by the change', () => {
  const dir = tmp();
  assert.deepEqual(at(dir, [gate(QUIET.window)], 0).sent, []);
  assert.deepEqual(at(dir, [gate(QUIET.window)], 50).sent, []);
  assert.deepEqual(at(dir, [], 60).sent, [], 'cleared, never pushed: nothing');
  const was = tmp();
  fs.writeFileSync(path.join(was, MEMORY_FILE), JSON.stringify({ told: { 'gate:7:11': gate(QUIET.load) }, pending: [], unsent: [] }));
  assert.deepEqual(at(was, [gate(QUIET.load)], 0).sent, [], 'told before: still waiting, no clearance');
});

// protects: [1459-da6b16] a gate reason not recognised made silent
test('[1459-da6b16] a WAIT whose reason is not recognised is pushed at once as waiting for the owner', () => {
  for (const what of ['plan unreadable: run the gate again in 5 minutes or more', 'usage unreadable', 'a reason no one wrote yet', 'WAIT']) {
    assert.equal(clearsItself(gate(what)), false, what);
    const { sent } = at(tmp(), [gate(what)], 0);
    assert.equal(sent.length, 1, what);
    assert.match(sent[0][0], /^⏳ DECIDE #7 waits for you \(1 new\):\n#7 car #11 gate: /);
  }
});

// protects: [1459-dbca88] a window wait pushed by the gate and again by the snapshot, or its resume pushed for a wait never told
test('[1459-dbca88] short and long usage-window waits and their clearance, under important and all', async () => {
  const row = (verdict, min) => ({ train_issue: 7, car_issue: 11, verdict, reason: verdict === 'WAIT' ? QUIET.window : null, recorded_at: iso(min), reserve_pct: 15, weekly_reserve_pct: 10, five_hour_left_pct: 9, weekly_left_pct: 50, lanes_running: 1, weekly_ignored: false });
  for (const level of ['important', 'all']) {
    const home = tmp();
    writeUi({ notifications: level }, home);
    /** @type {string[]} */
    const phone = [];
    const spawn = /** @type {any} */ ((_sh, _args, o) => (phone.push(o.input), { status: 0 }));
    const env = { HOME: home, WATCHDOG_NOTIFY_CMD: 'push' };
    const send = (/** @type {string} */ m, /** @type {any} */ o) => sendPush(m, { env, spawn, kind: o?.kind });
    const gateSend = () => assert.fail('the gate never pushes a pause or a resume');
    const kept = [];
    const journal = (rows) => kept.push(...rows);
    const episode = async (dir, until) => {
      assert.equal((await pushStep({ ok: true, row: null }, row('WAIT', 0), { env, send: gateSend, journal, warn: () => {} }))?.kind, 'pause');
      for (let min = 0; min <= until; min += 10) decide(snap([gate(QUIET.window)], min), { dir, now: () => new Date(iso(min)), send });
      assert.equal((await pushStep({ ok: true, row: row('WAIT', until) }, row('GO', until + 1), { env, send: gateSend, journal, warn: () => {} }))?.kind, 'resume');
      decide(snap([], until + 2), { dir, now: () => new Date(iso(until + 2)), send });
    };
    await episode(tmp(), 60);
    assert.deepEqual(phone, [], `${level}: a short window wait reaches the phone not at all`);
    await episode(tmp(), 180);
    assert.equal(phone.length, 1, `${level}: a long one once`);
    assert.match(phone[0], /^⏳ #7 car #11 has waited 2 h on <15% of the 5-hour window left/);
    assert.deepEqual(kept.map((r) => r.kind), ['pause', 'resume', 'pause', 'resume'], `${level}: the gate's notices stay in the journal`);
  }
});
