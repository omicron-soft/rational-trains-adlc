// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { productRoot, systemRoot } from '../../lib/system-root.mjs';
import { OLD_MACHINE_NAMES } from '../../lib/settings.mjs';

const root = productRoot();
const WATCH = path.join(systemRoot(), 'train/watch/train-watch');

function snapshotOf(journal, beats, at = new Date().toISOString()) {
  return {
    schema: 1,
    at,
    by: 'dispatcher',
    journal: journal.ok ? { ok: true, read_at: journal.at, error: null } : { ok: false, read_at: null, error: journal.error },
    trains: journal.ok ? journal.trains.map((t) => ({ train: t.train, state: t.state, state_at: t.state === 'arrived' ? t.arrivedAt ?? t.stateAt : t.stateAt, kind: null, short_name: t.shortName, version: t.version })) : [],
    beats: beats.map((b) => ({ train: b.n, at: b.at, line: `beat of ${b.n}`, done: b.done ?? 0, total: b.total ?? 3, account: null })),
  };
}

function machine({ windows = [], lock = null, beats = [], journal = { ok: true, at: new Date().toISOString(), trains: [] }, snapshot = true, extra = {} }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'watch-follow-'));
  const bin = path.join(dir, 'bin');
  const state = path.join(dir, 'gstack');
  fs.mkdirSync(bin);
  fs.mkdirSync(state);
  const list = path.join(dir, 'windows');
  fs.writeFileSync(list, windows.map((w) => `${w.created} train-${w.n}\n`).join(''));
  // ls -F prints what its format asks for ("<created> <name>" or the name alone); has-session answers as tmux does,
  // an exact name for "=name" and a name PREFIX for a bare one; capture-pane names the pane it drew.
  fs.writeFileSync(
    path.join(bin, 'tmux'),
    `#!/bin/sh
shift 2
case "$1" in
  ls) case "$3" in *session_created*) cat ${JSON.stringify(list)} ;; *) cut -d' ' -f2 ${JSON.stringify(list)} ;; esac ;;
  has-session) case "$3" in =*) grep -q " \${3#=}\$" ${JSON.stringify(list)} ;; *) grep -q " $3" ${JSON.stringify(list)} ;; esac ;;
  capture-pane) for a in "$@"; do last=$a; done; last=\${last#=}; echo "pane of \${last%:}" ;;
  *) exit 1 ;;
esac
`,
    { mode: 0o755 },
  );
  if (lock != null) fs.writeFileSync(path.join(state, 'dispatch-lock.json'), JSON.stringify({ train: lock, session: `train-${lock}`, socket: OLD_MACHINE_NAMES.socket }));
  if (snapshot) fs.writeFileSync(path.join(state, 'snapshot.json'), JSON.stringify({ ...snapshotOf(journal, beats), ...extra }));
  // gh is stood in failing: a view of a train with no window asks GitHub for its record, which is not under test here.
  fs.writeFileSync(path.join(bin, 'gh'), '#!/bin/sh\nexit 9\n', { mode: 0o755 });
  const run = (...args) => spawnSync('bash', [WATCH, ...args], { encoding: 'utf8', timeout: 30_000, env: { ...process.env, HOME: dir, PATH: `${bin}:${process.env.PATH}`, TRAIN_WATCH_STATE_DIR: state, TERM: 'xterm' } });
  return { run, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('train-watch follows the dispatcher\'s train, not the highest window', () => {
  const m = machine({ windows: [{ n: 970, created: 1000 }, { n: 884, created: 2000 }], lock: 884 });
  try {
    const r = m.run('-s');
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /^pane of train-884$/m);
  } finally {
    m.done();
  }
});

test('train-watch with no lock follows the newest window by its creation time', () => {
  const m = machine({ windows: [{ n: 970, created: 1000 }, { n: 884, created: 2000 }] });
  try {
    const r = m.run('-s');
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /^pane of train-884$/m);
  } finally {
    m.done();
  }
});

test('train-watch skips a lock whose window is closed', () => {
  const m = machine({ windows: [{ n: 970, created: 1000 }], lock: 884 });
  try {
    const r = m.run('-s');
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /^pane of train-970$/m);
  } finally {
    m.done();
  }
});

test('train-watch never takes a window whose name the lock\'s train only prefixes', () => {
  const m = machine({ windows: [{ n: 884, created: 2000 }], lock: 88 });
  try {
    const r = m.run('-s');
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /^pane of train-884$/m);
  } finally {
    m.done();
  }
});

const ago = (min) => new Date(Date.now() - min * 60_000).toISOString();
const DAY = 24 * 60;
const ARRIVED = [
  { train: 1251, state: 'arrived', stateAt: ago(DAY + 600), arrivedAt: ago(DAY + 600), shortName: 'Shared Ground', version: '0.5.24' },
  { train: 1252, state: 'arrived', stateAt: ago(DAY), arrivedAt: ago(DAY), shortName: 'Copies & Splits', version: '0.5.25' },
  { train: 1351, state: 'arrived', stateAt: ago(120), arrivedAt: ago(120), shortName: 'Ambulance #4', version: '0.5.26' },
];
const LEFTOVERS = [
  { n: 1251, at: ago(DAY + 700), done: 13, total: 13, mtime: ago(DAY + 700) },
  { n: 1162, at: ago(5 * DAY), done: 12, total: 12, mtime: ago(5 * DAY) },
];
const first = (r) => r.stdout.split('\n')[0];

test('#1215: with nothing running, the view follows the last train to arrive, not the newest leftover heartbeat', () => {
  const m = machine({ beats: LEFTOVERS, journal: { ok: true, at: ago(0), trains: ARRIVED } });
  try {
    const r = m.run('-s');
    assert.match(first(r), /^train #1351: no conductor is running \(no window train-1351\)/, r.stderr);
    assert.match(r.stdout, /^no train running · last: #1351 Ambulance #4 0\.5\.26, arrived \d{4}-\d\d-\d\d \d\d:\d\d UTC$/m);
  } finally {
    m.done();
  }
});

test('#1215: with the journal unreadable, the newest heartbeat is followed and the view says why', () => {
  const m = machine({ beats: LEFTOVERS, journal: { ok: false, at: ago(0), error: 'no token from gcloud' } });
  try {
    const r = m.run('-s');
    assert.match(first(r), /^train #1251: no conductor is running/);
    assert.match(r.stdout, /^the journal could not be read \(no token from gcloud\): following the newest heartbeat$/m);
  } finally {
    m.done();
  }
});

test('#1215: a heartbeat of an arrived train never wins, whatever its age', () => {
  const m = machine({
    beats: [{ n: 1351, at: ago(1), done: 2, total: 9 }],
    journal: { ok: true, at: ago(0), trains: [...ARRIVED, { train: 1420, state: 'running', stateAt: ago(300), arrivedAt: null, shortName: 'Honest Numbers', version: '0.5.27' }] },
  });
  try {
    const r = m.run('-s');
    assert.match(first(r), /^train #1420: no conductor is running/);
    assert.doesNotMatch(r.stdout, /no train running/);
  } finally {
    m.done();
  }
});

test('#1215: a train started by hand, with no window and no heartbeat, is followed from the journal', () => {
  const m = machine({ beats: LEFTOVERS, journal: { ok: true, at: ago(0), trains: [...ARRIVED, { train: 1167, state: 'running', stateAt: ago(30), arrivedAt: null, shortName: 'Touch Layout', version: '0.5.21.1' }] } });
  try {
    assert.match(first(m.run('-s')), /^train #1167: no conductor is running/);
  } finally {
    m.done();
  }
});

test('#1215: an attached window of a finished train loses to a newer train beating now', () => {
  const byJournal = machine({
    windows: [{ n: 970, created: 1000 }],
    beats: [{ n: 884, at: ago(2), done: 3, total: 21 }],
    journal: { ok: true, at: ago(0), trains: [{ train: 970, state: 'arrived', stateAt: ago(2000), arrivedAt: ago(2000), shortName: 'Uncoupled Cars', version: '0.5.19' }] },
  });
  const byBeat = machine({
    windows: [{ n: 970, created: 1000 }],
    beats: [{ n: 970, at: ago(2000), done: 21, total: 21 }, { n: 884, at: ago(2), done: 3, total: 21 }],
    journal: { ok: false, at: ago(0), error: 'down' },
  });
  try {
    for (const m of [byJournal, byBeat]) assert.match(first(m.run('-s')), /^train #884: no conductor is running/);
  } finally {
    byJournal.done();
    byBeat.done();
  }
});

test('#1215: a running window still wins, and a finished one is kept while nothing is newer', () => {
  const running = machine({
    windows: [{ n: 1420, created: 1000 }],
    beats: [{ n: 1351, at: ago(1), done: 1, total: 9 }],
    journal: { ok: true, at: ago(0), trains: [{ train: 1420, state: 'running', stateAt: ago(300), arrivedAt: null, shortName: null, version: null }] },
  });
  const kept = machine({ windows: [{ n: 1351, created: 1000 }], beats: LEFTOVERS, journal: { ok: true, at: ago(0), trains: ARRIVED } });
  try {
    assert.match(running.run('-s').stdout, /^pane of train-1420$/m);
    assert.match(kept.run('-s').stdout, /^pane of train-1351$/m);
  } finally {
    running.done();
    kept.done();
  }
});

test('#1215: train-watch parses as a whole', () => {
  const r = spawnSync('bash', ['-n', WATCH], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
});

test('#1857: the snapshot as the follow\'s reading', async () => {
  const { followInputs } = await import('../../train/watch/train-follow.mjs');
  const trains = [
    { train: 1351, state: 'arrived', state_at: '1761127200', kind: null, short_name: 'Ambulance #4', version: '0.5.26' },
    { train: 1420, state: 'ready', state_at: '1761127200', kind: null, short_name: null, version: '0.5.27' },
  ];
  const ok = followInputs({ at: 'T', journal: { ok: true }, trains, beats: [{ train: 1351, at: '2026-10-22T10:00:00Z', done: '3', total: 9 }, { train: 'x' }] }, 'f');
  assert.deepEqual(ok.reading, { ok: true, at: 'T', trains: [{ train: 1351, state: 'arrived', stateAt: '2025-10-22T10:00:00.000Z', arrivedAt: '2025-10-22T10:00:00.000Z', shortName: 'Ambulance #4', version: '0.5.26' }], listed: [1351, 1420], ready: [{ train: 1420, state: 'ready', stateAt: '2025-10-22T10:00:00.000Z', arrivedAt: null, shortName: null, version: '0.5.27' }] });
  assert.deepEqual(ok.beats, [{ train: 1351, at: '2026-10-22T10:00:00.000Z', done: 3, total: 9 }]);
  assert.equal(followInputs({ at: 'T', journal: { ok: false, error: 'down' }, trains }, 'f').reading.ok, true, 'the trains read before stand');
  assert.deepEqual(followInputs({ at: 'T', journal: { ok: false, error: 'down' }, trains: [] }, 'f').reading, { ok: false, at: 'T', error: 'the journal could not be read (down)' });
  assert.deepEqual(followInputs(null, '/s/snapshot.json'), { reading: { ok: false, at: '', error: 'no snapshot at /s/snapshot.json' }, beats: [] });
});

test('#1857: a window the snapshot does not list is no running train', async () => {
  const { followFrom, followInputs } = await import('../../train/watch/train-follow.mjs');
  const snap = { at: ago(0), journal: { ok: true }, trains: [{ train: 1837, state: 'arrived', state_at: ago(60), short_name: 'Test Tiers', version: '0.5.39' }], beats: [] };
  assert.equal(followFrom({ ...followInputs(snap, 'f'), window: 1783 }).train, 1837);
  assert.equal(followFrom({ ...followInputs(snap, 'f'), lock: 1783 }).train, 1837);
  const none = { ...snap, trains: [] };
  assert.equal(followFrom({ ...followInputs(none, 'f'), window: 1783 }).train, 1783, 'a snapshot with no trains says nothing about the window');
  const arrivedAt = ago(600);
  const closed = { ...snap, trains: [{ train: 1764, state: 'closed', state_at: ago(10), arrived_at: arrivedAt, short_name: 'Measurement', version: '0.5.38' }] };
  assert.equal(followInputs(closed, 'f').reading.trains[0].arrivedAt, arrivedAt);
  assert.equal(followFrom({ ...followInputs({ ...snap, trains: [...closed.trains, ...snap.trains] }, 'f'), window: 1764 }).train, 1837, 'the closed window loses to the later arrival');
});

test('#2060: a window off the road ranks lowest, its late beat included', async () => {
  const { followFrom, followInputs } = await import('../../train/watch/train-follow.mjs');
  const snap = { at: ago(0), journal: { ok: true }, trains: [{ train: 1837, state: 'arrived', state_at: ago(60), short_name: 'Test Tiers', version: '0.5.39' }], beats: [{ train: 1783, at: ago(5), done: 9, total: 9 }] };
  const picked = followFrom({ ...followInputs(snap, 'f'), window: 1783 });
  assert.equal(picked.train, 1837);
  assert.match(picked.note, /^no train running · last: #1837 Test Tiers 0\.5\.39, arrived /);
});

test('#1857: the snapshot\'s own note, the versions line and the heartbeat', async () => {
  const { viewLines, SNAPSHOT_STALE_MIN } = await import('../../train/watch/train-follow.mjs');
  const now = new Date('2026-10-30T12:00:00Z');
  const at = (min) => new Date(now.getTime() - min * 60_000).toISOString();
  const snap = { at: at(5), by: 'heartbeat', writer: { version: '0.7.35', sha: 'abcdef12' }, journal: { ok: true }, versions: { line: 'RT 0.4.0 · main 0.5.39.0 @4ad0e555 · dispatcher 0.5.39.0 ✓ · 🚆 #1860 0.5.40' }, beats: [{ train: 1860, at: at(3), line: '2 of 9 done' }, { train: 1, at: '' }] };
  const view = (/** @type {any} */ s, /** @type {number | null} */ train) => viewLines(s, 'f', train, { now, own: '0.7.35' });
  assert.deepEqual(view(snap, 1860), ['WRITER\theartbeat 0.7.35', 'VERSIONS\tRT 0.4.0 · main 0.5.39.0 @4ad0e555 · dispatcher 0.5.39.0 ✓ · 🚆 #1860 0.5.40', `BEAT\t${at(3)}\t2 of 9 done`]);
  assert.deepEqual(view(snap, 1), view(snap, 1).slice(0, 2), 'a beat with no time prints no line');
  assert.deepEqual(view({ ...snap, at: at(SNAPSHOT_STALE_MIN) }, null).filter((l) => l.startsWith('SNAPSHOT')), [], 'two ticks old is not stale yet');
  assert.deepEqual(view({ ...snap, at: at(150), journal: { ok: false, read_at: at(600), error: 'no token' } }, null)[0], 'SNAPSHOT\tthe snapshot is 2h 30m old: nothing has written it since 2026-10-30 09:30 UTC; its trains are from 2026-10-30 02:00 UTC: the journal could not be read (no token)');
  assert.deepEqual(viewLines(null, '/s/snapshot.json', 1860, { now }), ["SNAPSHOT\tno snapshot at /s/snapshot.json: the dispatcher's tick and the conductor's heartbeat write it"]);
  // protects: tw naming a snapshot an older release wrote, or one from before the writer field, as current (#1414)
  assert.deepEqual(view({ ...snap, by: 'dispatcher', writer: { version: '0.7.31', sha: null } }, null).slice(0, 2), ['SNAPSHOT\twritten by an older version (dispatcher 0.7.31; this view 0.7.35)', 'WRITER\tdispatcher 0.7.31']);
  assert.deepEqual(view({ ...snap, by: 'reader', writer: undefined }, null).slice(0, 2), ['SNAPSHOT\twritten by an older version (reader of a version that names none; this view 0.7.35)', 'WRITER\treader of a version that names none']);
});

test('#1857: no snapshot: the view says so', () => {
  const m = machine({ snapshot: false });
  try {
    const r = m.run('-s');
    assert.equal(r.status, 1);
    assert.match(r.stdout.trim(), /^no train is running: .* in the snapshot; no snapshot at .*snapshot\.json$/);
  } finally {
    m.done();
  }
});

test('#1215: a closed window loses to a train that arrived after it; missing moments sort last', async () => {
  const { followFrom } = await import('../../train/watch/train-follow.mjs');
  const t = (train, state, stateAt, arrivedAt) => ({ train, state, stateAt, arrivedAt, shortName: null, version: null });
  const closedLater = followFrom({
    reading: { ok: true, at: ago(0), trains: [t(970, 'closed', ago(60), ago(600)), t(884, 'arrived', ago(300), ago(300))] },
    beats: [],
    window: 970,
  });
  assert.equal(closedLater.train, 884);
  const missing = followFrom({
    reading: { ok: true, at: ago(0), trains: [t(1, 'running', null, null), t(2, 'running', null, null), t(3, 'running', ago(5), null), t(4, 'running', null, null)] },
    beats: [],
  });
  assert.equal(missing.train, 3);
});

test('#1451: a closed train is noted closed at its close, an arrived one at its arrival', async () => {
  const { followFrom } = await import('../../train/watch/train-follow.mjs');
  const t = (train, state, stateAt, arrivedAt) => ({ train, state, stateAt, arrivedAt, shortName: 'Ambulance #4', version: '0.5.26' });
  const closed = followFrom({ reading: { ok: true, at: '2026-10-20T10:00:00Z', trains: [t(1351, 'closed', '2026-10-20T09:00:00Z', '2026-10-20T07:00:00Z')] }, beats: [] });
  assert.deepEqual(closed, { train: 1351, note: 'no train running · last: #1351 Ambulance #4 0.5.26, closed 2026-10-20 09:00 UTC' });
  const arrived = followFrom({ reading: { ok: true, at: '2026-10-20T10:00:00Z', trains: [t(1351, 'arrived', '2026-10-20T07:30:00Z', '2026-10-20T07:00:00Z')] }, beats: [] });
  assert.deepEqual(arrived, { train: 1351, note: 'no train running · last: #1351 Ambulance #4 0.5.26, arrived 2026-10-20 07:00 UTC' });
});

const READY_ROAD = (at) => [
  { train: 1351, state: 'arrived', state_at: at, short_name: 'Ambulance #4', version: '0.5.26' },
  { train: 3, state: 'ready', state_at: at, short_name: 'Second', version: '0.7.31' },
  { train: 5, state: 'ready', state_at: at, short_name: 'First', version: '0.7.30' },
];

// protects: #1182 a ready train waiting for its tick shown as no train at all, or an older arrival in its place
test('#1182: with nothing running, the next ready train in the queue is followed, its tick named', async () => {
  const { followFrom, followInputs } = await import('../../train/watch/train-follow.mjs');
  const now = new Date(2026, 10, 15, 16, 10);
  const snap = { at: now.toISOString(), journal: { ok: true }, trains: READY_ROAD(ago(600)), queue: [5, 3], beats: [], versions: { dispatcher: { minutes: [4, 24, 44] } } };
  assert.deepEqual(followFrom({ ...followInputs(snap, 'f'), now }), { train: 5, note: 'no train running · next: #5 First 0.7.30, ready: the dispatcher reads its signal at its next tick, 16:24' });
  assert.equal(followFrom({ ...followInputs({ ...snap, versions: null }, 'f'), now }).note, 'no train running · next: #5 First 0.7.30, ready: the dispatcher reads its signal at its next tick');
  const green = { ...snap, signal: { train: 5, light: '🟢', reason: 'green: go' } };
  assert.equal(followFrom({ ...followInputs(green, 'f'), now }).note, 'no train running · next: #5 First 0.7.30, ready: the dispatcher starts it at its next tick, 16:24');
  const red = { ...snap, signal: { train: 5, light: '🔴', reason: 'red: #1351 has not arrived' } };
  assert.equal(followFrom({ ...followInputs(red, 'f'), now }).note, 'no train running · next: #5 First 0.7.30, ready: held by the signal (red: #1351 has not arrived); the dispatcher reads it again at its next tick, 16:24');
  assert.equal(followFrom({ ...followInputs({ ...snap, signal: { train: 3, light: '🟢', reason: 'green' } }, 'f'), now }).train, 3, 'the train the signal names comes first');
  assert.match(followFrom({ ...followInputs({ ...snap, signal: { train: 5, light: '🚑' } }, 'f'), now }).note, /ready: the dispatcher starts it at its next tick, 16:24$/);
  assert.match(followFrom({ ...followInputs({ ...snap, signal: { train: 5, light: '🔴' } }, 'f'), now }).note, /held by the signal \(no reason given\)/);
  const odd = { ...snap, signal: 'red', versions: { dispatcher: { minutes: '4' } }, trains: [...snap.trains, { train: 'x', state: 'ready' }] };
  assert.deepEqual(followFrom({ ...followInputs(odd, 'f'), now }), { train: 5, note: 'no train running · next: #5 First 0.7.30, ready: the dispatcher reads its signal at its next tick' });
  assert.equal(followFrom({ ...followInputs({ ...snap, queue: undefined }, 'f'), now }).train, 3, 'no queue: the snapshot\'s own order');
  assert.equal(followFrom({ ...followInputs(snap, 'f'), window: 1351, now }).train, 5, 'a finished window loses to a ready train');
  const running = { ...snap, trains: [...snap.trains, { train: 7, state: 'running', state_at: ago(5), short_name: null, version: null }] };
  assert.equal(followFrom({ ...followInputs(running, 'f'), now }).train, 7, 'a running train wins');
});

// protects: [1816-f65965] L5: a fresh green the last tick did not start, or a tick that found the dispatcher paused, promises no start
test('[1816-f65965] the ready header promises no start after a tick that said not started or paused', async () => {
  const { followFrom, followInputs } = await import('../../train/watch/train-follow.mjs');
  const now = new Date(2026, 10, 15, 16, 10);
  const at = (min) => new Date(now.getTime() - min * 60_000).toISOString();
  const snap = (line, light = '🟢') => ({ at: now.toISOString(), journal: { ok: true }, trains: READY_ROAD(ago(600)), queue: [5, 3], beats: [], versions: { dispatcher: { minutes: [4, 24, 44] } }, signal: { train: 5, light, reason: 'r', at: at(5) }, last_tick: { at: at(5), ok: true, line } });
  const note = (s) => followFrom({ ...followInputs(s, 'f'), now }).note;
  assert.match(note(snap('signal 🟢; started #5')), /ready: the dispatcher starts it at its next tick, 16:24$/);
  assert.equal(note(snap('signal 🟢; not started: #5\'s Lanes line says "9", not allowed; reported')), 'no train running · next: #5 First 0.7.30, ready: the last tick did not start it (not started: #5\'s Lanes line says "9", not allowed); the dispatcher reads its signal at its next tick, 16:24');
  assert.match(note(snap('paused since 2026-11-15 (by hand): nothing done')), /ready: the last tick did not start it \(paused since 2026-11-15 \(by hand\): nothing done\)/);
  assert.match(note(snap('not started: the lock holds', '🔴')), /ready: held by the signal \(r\)/, 'a red signal keeps its own words');
});

// protects: #1182 train-watch exiting 1 with no window while a ready train waits
test('#1182: train-watch with no window draws the ready train, not "no train is running"', () => {
  const at = ago(600);
  const m = machine({ journal: { ok: true, at: ago(0), trains: [] }, extra: { trains: READY_ROAD(at), queue: [5, 3] } });
  try {
    const r = m.run('-s');
    assert.match(first(r), /^train #5: no conductor is running/, r.stderr);
    assert.match(r.stdout, /^no train running · next: #5 First 0\.7\.30, ready: the dispatcher reads its signal at its next tick$/m);
  } finally {
    m.done();
  }
});

// protects: #1182 tw clearing away the reason a view ended
test('#1182: tw\'s loop keeps the view\'s last words on the screen when it ends', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tw-reason-'));
  try {
    const sys = path.join(dir, 'system');
    const bin = path.join(dir, 'bin');
    const log = path.join(dir, 'tmux.log');
    fs.mkdirSync(path.join(sys, 'train', 'watch'), { recursive: true });
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(sys, 'train', 'watch', 'train-watch'), '#!/usr/bin/env bash\necho "the reason"\nexit 1\n', { mode: 0o755 });
    fs.writeFileSync(path.join(bin, 'crontab'), `#!/usr/bin/env bash\necho "* * * * * '${sys}/train/dispatch.sh' --tick >> /l 2>&1 # #706 train dispatcher"\n`, { mode: 0o755 });
    fs.writeFileSync(path.join(bin, 'tmux'), `#!/usr/bin/env bash\n[ "$1" = -u ] && shift\ncase "$3" in has-session) exit 1 ;; new-session) printf '%s' "\${@: -1}" > '${log}'; echo '@1' ;; esac\nexit 0\n`, { mode: 0o755 });
    fs.writeFileSync(path.join(bin, 'clear'), '#!/bin/sh\necho CLEARED\n', { mode: 0o755 });
    fs.writeFileSync(path.join(bin, 'sleep'), '#!/bin/sh\nkill -TERM $PPID\n', { mode: 0o755 });
    const env = { ...process.env, HOME: dir, PATH: `${bin}:${process.env.PATH}`, TW_SOCKET: 'test' };
    const tw = path.join(systemRoot(), 'train/watch/tw');
    assert.equal(spawnSync('bash', [tw, 'start'], { encoding: 'utf8', env }).status, 0);
    const r = spawnSync('bash', ['-c', fs.readFileSync(log, 'utf8')], { encoding: 'utf8', env, timeout: 30_000 });
    assert.equal(r.stdout, 'the reason\ntrain-watch ended (1); starting again in 30 s (q or Esc to leave)\n');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
