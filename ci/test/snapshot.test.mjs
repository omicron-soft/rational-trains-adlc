// Imported first: the made-up names, before the code it tests.
import { REPO } from '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { build, FILE, gather, INPUTS_FILE, queueOf, remoteOf, SCHEMA, settle, SNAPSHOT_SQL, trainsOf, writeSnapshot } from '../../train/snapshot.mjs';
import { STATE_FILE } from '../../train/ingest.mjs';
import { heartbeatFile, lanesFile } from '../../train/beat-file.mjs';
import { config, runTick } from '../../train/dispatch.mjs';
import { productRoot, systemRoot } from '../../lib/system-root.mjs';
import { takeWriteLock } from '../../train/notify-decisions.mjs';
import { ACTIVATION, behindActivated, heldBy } from '../../train/status/writer.mjs';

const root = productRoot();
const AT = '2026-10-30T12:00:00.000Z';
const LATER = '2026-10-30T12:20:00.000Z';
const quiet = { warn: () => {} };
const FOLDER_INBOX = { RT_INBOX: 'folder:/nowhere/inbox' };

const ROWS = [
  { train_issue: '1837', state: 'arrived', state_at: '1761800000', kind: null, short_name: 'Test Tiers', version: '0.5.39' },
  { train_issue: '1764', state: 'closed', state_at: '1761700000', kind: null, short_name: 'Measurement', version: '0.5.38' },
  { train_issue: '1860', state: 'running', state_at: '1761810000', kind: null, short_name: 'Inbox', version: '0.5.40' },
  { train_issue: '1901', state: 'ready', state_at: '1761811000', kind: 'cart', short_name: 'Later', version: '0.5.42' },
  { train_issue: '1900', state: 'ready', state_at: '1761812000', kind: null, short_name: 'Sooner', version: '0.5.41' },
  { train_issue: '1902', state: 'ready', state_at: '1761813000', kind: null, short_name: 'Unversioned', version: '0.5.x' },
  { train_issue: '1903', state: 'draft', state_at: '1761814000', kind: null, short_name: 'Draft', version: null },
  { train_issue: 'x', state: 'running' },
];
const BEAT = { train: 1860, at: '2026-10-30T11:55:00.000Z', line: '4 of 12 done; in progress: #1856 (lane 1)', done: 4, total: 12, account: 'second', inProgress: [{ car: 1856, status: 'In Progress', lane: '1', since: '2026-10-30T11:00:00.000Z' }] };
const VERSIONS = { rt: '0.4.0', main: { version: '0.5.39.0', sha: '4ad0e555' }, dispatcher: { installed: true, version: '0.5.39.0', behind: 0 }, train: { number: 1860, version: '0.5.40', mark: '🚆' } };

/** @param {Partial<import('../../train/snapshot.mjs').State>} [o] @returns {import('../../train/snapshot.mjs').State} */
const state = (o = {}) => ({
  by: 'dispatcher',
  at: LATER,
  repo: REPO,
  deployment: null,
  rowsAt: LATER,
  journalError: null,
  dispatcher: { at: LATER, train: 1860, light: '🔴', reason: 'red: 1. #1860 is running', line: '2026-10-30T12:20:00Z | #1860 | 🔴 | red: 1. #1860 is running | nothing to start', ok: true },
  beats: { 1860: BEAT },
  lanes: { 1860: { 2: 1853, 1: 1856 } },
  versions: VERSIONS,
  closeoutReviewers: ['codex'],
  previous: null,
  ...o,
});

const tmp = (/** @type {string} */ name) => fs.mkdtempSync(path.join(os.tmpdir(), `snapshot-1856-${name}-`));

test('#1856 build: the road from the rows and the tick alone, the same at any clock', (t) => {
  const s = build({ trains: ROWS }, state());
  assert.equal(s.schema, SCHEMA);
  assert.deepEqual(
    s.trains.map((x) => [x.train, x.state]),
    [
      [1860, 'running'],
      [1900, 'ready'],
      [1901, 'ready'],
      [1902, 'ready'],
      [1903, 'draft'],
      [1837, 'arrived'],
    ],
  );
  assert.deepEqual(s.trains[0], { train: 1860, state: 'running', state_at: '2025-10-30T07:40:00.000Z', arrived_at: null, kind: null, short_name: 'Inbox', version: '0.5.40', go: null });
  const closedLater = trainsOf([
    { train_issue: '1837', state: 'arrived', state_at: '1761800000', arrived_at: '1761800000' },
    { train_issue: '1764', state: 'closed', state_at: '1761900000', arrived_at: '1761700000' },
  ]);
  assert.deepEqual(
    closedLater.map((x) => [x.train, x.arrived_at]),
    [[1837, '2025-10-30T04:53:20.000Z']],
  );
  assert.deepEqual(s.queue, [1860, 1900, 1901, 1902]);
  assert.deepEqual(s.lanes, [
    { train: 1860, lane: '1', car: 1856, status: 'In Progress', since: '2026-10-30T11:00:00.000Z' },
    { train: 1860, lane: '2', car: 1853, status: null, since: null },
  ]);
  assert.equal(s.account, 'second');
  assert.deepEqual(s.beats, [{ train: 1860, at: BEAT.at, line: BEAT.line, done: 4, total: 12, account: 'second' }]);
  assert.deepEqual(s.signal, { at: LATER, train: 1860, light: '🔴', reason: 'red: 1. #1860 is running' });
  assert.deepEqual(s.last_tick, { at: LATER, ok: true, line: state().dispatcher?.line });
  assert.equal(s.versions?.line, 'RT 0.4.0 · main 0.5.39.0 @4ad0e555 · dispatcher 0.5.39.0 ✓ · 🚆 #1860 0.5.40');
  assert.deepEqual(s.closeout_reviewers, [
    { name: 'codex', on: true },
    { name: 'deepseek', on: false },
    { name: 'claude', on: false },
  ]);
  assert.deepEqual(s.journal, { ok: true, read_at: LATER, error: null, store: null, synced_at: null });

  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2031-01-01T00:00:00Z') });
  assert.deepEqual(build({ trains: ROWS }, state()), s, 'no clock: another time, the same snapshot');
  assert.deepEqual(trainsOf([...ROWS].reverse()), s.trains, 'nor the rows order');
  assert.deepEqual(queueOf([]), []);
});

test('#1856 build: what this event did not read stays as the previous snapshot said it', () => {
  const previous = build({ trains: ROWS }, state());
  const blip = build(null, state({ rowsAt: null, journalError: 'query: 503', previous, at: '2026-10-30T12:40:00.000Z' }));
  assert.deepEqual([blip.trains, blip.queue], [previous.trains, previous.queue]);
  assert.deepEqual(blip.journal, { ok: false, read_at: LATER, error: 'query: 503', store: null, synced_at: null });

  const beat = build({ trains: ROWS }, state({ by: 'heartbeat', dispatcher: null, previous }));
  assert.deepEqual([beat.by, beat.signal, beat.last_tick], ['heartbeat', previous.signal, previous.last_tick]);

  const paused = build({ trains: ROWS }, state({ dispatcher: { at: '2026-10-30T12:40:00.000Z', train: null, light: null, reason: null, line: '… | paused: nothing done', ok: true }, previous }));
  assert.deepEqual(paused.signal, previous.signal);
  assert.deepEqual(paused.last_tick, { at: '2026-10-30T12:40:00.000Z', ok: true, line: '… | paused: nothing done' });

  const first = build(null, state({ rowsAt: null, journalError: 'no token', dispatcher: { ok: false, line: 'FAILED' }, beats: {}, lanes: {}, versions: null, closeoutReviewers: null }));
  assert.deepEqual([first.trains, first.queue, first.signal, first.versions, first.closeout_reviewers, first.account], [[], [], null, null, null, null]);
  assert.deepEqual(first.last_tick, { at: LATER, ok: false, line: 'FAILED' });
});

test('#1856 writeSnapshot: the state folder, from the journal and the local files, no GitHub', async () => {
  const dir = tmp('local');
  fs.writeFileSync(heartbeatFile(1860, dir), JSON.stringify(BEAT));
  fs.writeFileSync(lanesFile(1860, dir), JSON.stringify({ 1: 1856 }));
  fs.writeFileSync(lanesFile(1999, dir), JSON.stringify({ 1: 1 }));
  const bin = tmp('bin');
  const ghCalls = path.join(bin, 'gh-calls');
  fs.writeFileSync(path.join(bin, 'gh'), `#!/bin/sh\necho "$@" >> '${ghCalls}'\n`, { mode: 0o755 });
  /** @type {string[]} */
  const asked = [];
  /** @type {string[]} */
  const fetched = [];
  /** @type {string[]} */
  const warned = [];
  const o = { dir, env: FOLDER_INBOX, fetchImpl: /** @type {typeof fetch} */ (async (url) => (fetched.push(String(url)), new Response('', { status: 500 }))), now: () => new Date(LATER), closeoutImpl: () => ['codex', 'deepseek'], warn: (/** @type {string} */ l) => warned.push(l) };
  const path0 = process.env.PATH;
  process.env.PATH = bin;
  try {
    const out = await writeSnapshot({ ...o, by: 'heartbeat', train: 1860, queryImpl: async (sql) => (asked.push(sql), ROWS) });
    assert.deepEqual(out, { local: path.join(dir, FILE), remote: null, errors: [] });
  } finally {
    process.env.PATH = path0;
  }
  assert.equal(asked[0], SNAPSHOT_SQL);
  assert.ok(asked.every((q) => JSON.stringify(q).includes('`{{project}}.{{dataset}}.')), 'the journal alone (#833: schema 2 reads its rows there too)');
  assert.match(SNAPSHOT_SQL, /WHERE l\.repo = '\{\{repo\}\}'$/);
  assert.match(SNAPSHOT_SQL, /WHERE state = 'arrived' AND \(repo = '\{\{repo\}\}' OR \(repo IS NULL AND '\{\{deployment\}\}' = ''\)\)/);
  assert.equal(fs.existsSync(ghCalls), false, 'no gh process');
  assert.deepEqual([fetched, warned], [[], []]);
  const written = JSON.parse(fs.readFileSync(path.join(dir, FILE), 'utf8'));
  assert.deepEqual([written.by, written.at, written.repo, written.queue, written.account], ['heartbeat', LATER, REPO, [1860, 1900, 1901, 1902], 'second']);
  assert.deepEqual(written.lanes, [{ train: 1860, lane: '1', car: 1856, status: 'In Progress', since: '2026-10-30T11:00:00.000Z' }], 'only the running trains, never a stale lanes file');
  assert.equal(written.closeout_reviewers.length, 3);
  assert.equal(fs.readdirSync(dir).filter((f) => f.endsWith('.part')).length, 0, 'written whole');

  /** @type {any} */
  let versionsRead = null;
  const again = await writeSnapshot({ ...o, by: 'dispatcher', tick: { at: '2026-10-30T12:40:00.000Z', train: null, light: '🟢', reason: 'green', line: 'L', ok: true }, versionsImpl: (/** @type {any} */ r) => ((versionsRead = r), VERSIONS), queryImpl: async () => Promise.reject(new Error('query: 503 backend error')) });
  assert.deepEqual(again.errors, []);
  assert.deepEqual(warned, ["the journal was not read (query: 503 backend error); its trains are the previous snapshot's"]);
  const kept = JSON.parse(fs.readFileSync(path.join(dir, FILE), 'utf8'));
  assert.deepEqual([kept.trains, kept.journal, kept.signal.light, kept.at], [written.trains, { ok: false, read_at: LATER, error: 'query: 503 backend error', store: written.journal.store, synced_at: written.journal.synced_at }, '🟢', '2026-10-30T12:40:00.000Z']);
  assert.deepEqual(kept.lanes, written.lanes, "the previous snapshot's running trains still name the files read");
  assert.deepEqual(versionsRead.trains.filter((/** @type {any} */ r) => r.state === 'running').map((/** @type {any} */ r) => r.train_issue), [1860], 'and the versions line reads them too');
});

test('#1856 write: the bucket copy replaces its one object outside the inbox prefix, and a refusal fails nothing', async () => {
  assert.equal(remoteOf({ env: FOLDER_INBOX }), null, 'a folder inbox: the state folder only');
  assert.deepEqual(remoteOf({ env: { RT_INBOX: 'gcs' }, reportsBucket: () => 'reports' }), { bucket: 'reports', name: 'snapshot/first/snapshot.json' });
  assert.deepEqual(remoteOf({ env: { RT_INBOX: 'gcs:own-bucket/x/y/', RT_DEPLOYMENT: 'rd' } }), { bucket: 'own-bucket', name: 'snapshot/rd/snapshot.json' });

  const dir = tmp('gcs');
  /** @type {{ url: string, init: RequestInit }[]} */
  const calls = [];
  let status = 200;
  const o = { dir, env: { RT_INBOX: 'gcs:own-bucket/inbox/' }, token: () => 'tok', fetchImpl: /** @type {typeof fetch} */ (async (url, init = {}) => (calls.push({ url: String(url), init }), new Response(status === 200 ? '{}' : 'Forbidden: no delete', { status }))), queryImpl: async () => ROWS, versionsImpl: () => null, closeoutImpl: () => null, now: () => new Date(AT), warn: () => {} };
  const out = await writeSnapshot({ ...o, by: 'heartbeat', train: 1860 });
  assert.deepEqual(out, { local: path.join(dir, FILE), remote: 'gs://own-bucket/snapshot/first/snapshot.json', errors: [] });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://storage.googleapis.com/upload/storage/v1/b/own-bucket/o?uploadType=media&name=snapshot%2Ffirst%2Fsnapshot.json');
  assert.equal(calls[0].init.method, 'POST');
  assert.deepEqual(JSON.parse(String(calls[0].init.body)), JSON.parse(fs.readFileSync(path.join(dir, FILE), 'utf8')));

  status = 403;
  /** @type {string[]} */
  const warned = [];
  const refused = await writeSnapshot({ ...o, by: 'heartbeat', train: 1860, warn: (l) => warned.push(l) });
  assert.equal(refused.local, path.join(dir, FILE));
  assert.equal(refused.remote, null);
  assert.match(warned.join('\n'), /^not written: the bucket's copy \(replacing gs:\/\/own-bucket\/snapshot\/first\/snapshot\.json: HTTP 403 Forbidden: no delete\)$/);

  const blocked = path.join(tmp('blocked'), 'a-file');
  fs.writeFileSync(blocked, '');
  const nowhere = await writeSnapshot({ ...quiet, ...o, dir: blocked, env: FOLDER_INBOX, by: 'heartbeat', train: null });
  assert.equal(nowhere.local, null);
  assert.equal(nowhere.errors.length, 1);
  const broken = await gather({ by: 'heartbeat', dir: blocked, queryImpl: async () => ROWS, versionsImpl: () => { throw new Error('no git'); }, closeoutImpl: () => { throw new Error('refused'); }, cfg: () => { throw new Error('no env'); } });
  assert.deepEqual([broken.state.versions, broken.state.closeoutReviewers, broken.state.repo, broken.state.previous], [null, null, null, null]);
});

test('#1856 the dispatcher and the heartbeat call it; tick() hands it the signal it decided', () => {
  const home = tmp('tick');
  const c = config({ HOME: home, DISPATCH_CHECKOUT: '/repo/primary', DISPATCH_SIGNAL: 'SIGNAL', DISPATCH_GH: 'GH', DISPATCH_TMUX: 'TMUX', DISPATCH_GATE: 'GATE', DISPATCH_PS: 'PS', DISPATCH_CLAUDE: '/x/claude', DISPATCH_CRONTAB: 'CRONTAB', DISPATCH_START_CHECK_MS: '0' });
  const runner = (/** @type {string} */ cmd) => (cmd === 'SIGNAL' ? { status: 4, stdout: '#698 🔴 red: 1. #708 is running\n', stderr: '', error: null } : { status: 1, stdout: '', stderr: 'no server running', error: null });
  /** @type {any[]} */
  const heard = [];
  const r = runTick({ c, run: runner, notify: () => true, sleep: () => {}, now: new Date(LATER), repo: () => ({ head: () => '0'.repeat(40), files: () => [], resolve: () => null, version: () => null }), heard: (/** @type {any} */ x) => heard.push(x) });
  assert.equal(r.ok, true);
  assert.deepEqual(heard, [{ at: LATER, train: 698, light: '🔴', reason: 'red: 1. #708 is running', line: r.line }]);

  const dispatch = fs.readFileSync(path.join(systemRoot(), 'train/dispatch.mjs'), 'utf8');
  assert.match(dispatch, /^ {6}const r = runTick\(\{[^\n]*, heard: \(t\) => \(last = t\), hold: a\.tick \}\);\n {6}console\.log\(\(a\.tick \? await loggedTick\(c, r, \{ log: writeLog \}\) : r\)\.line\);\n(?: {6}(?:\/\/|if \(a\.tick && r\.rows\.length\))[^\n]*\n){2} {6}if \(a\.tick\) await writeSnapshot\(\{ by: 'dispatcher', tick: \{ \.\.\.last, ok: r\.ok, line: r\.line \} \}\);\n {6}if \(!r\.ok\) \{/m);
  const heartbeat = fs.readFileSync(path.join(systemRoot(), 'train/heartbeat.mjs'), 'utf8');
  assert.match(heartbeat.slice(heartbeat.indexOf('if (isMain(import.meta.url)) {')), /\n {2}await writeSnapshot\(\{ by: 'heartbeat', train: Number\(a\.train\) \}\);\n\}\s*$/);
  const snapshot = fs.readFileSync(path.join(systemRoot(), 'train/snapshot.mjs'), 'utf8');
  assert.doesNotMatch(snapshot, /\bgh(Text|Now|-bounded)?\b|board\.mjs|signal\.mjs/, 'no GitHub reader in the builder');
});

test('#1856 a beat carries forward the tick that wrote while its query was out', async () => {
  const dir = tmp('race');
  const o = { dir, env: FOLDER_INBOX, versionsImpl: () => null, closeoutImpl: () => null, now: () => new Date(AT), warn: () => {} };
  await writeSnapshot({ ...o, by: 'dispatcher', tick: { at: AT, train: 1860, light: '🔴', reason: 'old', line: 'T0', ok: true }, queryImpl: async () => ROWS });
  const slowQuery = async () => {
    await writeSnapshot({ ...o, by: 'dispatcher', tick: { at: LATER, train: 1900, light: '🟢', reason: 'new', line: 'T1', ok: true }, queryImpl: async () => ROWS });
    return ROWS;
  };
  await writeSnapshot({ ...o, by: 'heartbeat', train: 1860, queryImpl: slowQuery });
  const s = JSON.parse(fs.readFileSync(path.join(dir, FILE), 'utf8'));
  assert.deepEqual([s.by, s.signal.reason, s.last_tick.line], ['heartbeat', 'new', 'T1']);
});

test('#2060 a tick renamed after the beat gathered: its signal, and its later trains, stand', async () => {
  const dir = tmp('rename');
  const o = { dir, env: FOLDER_INBOX, versionsImpl: () => null, now: () => new Date(AT), warn: () => {} };
  await writeSnapshot({ ...o, closeoutImpl: () => null, by: 'dispatcher', tick: { at: AT, train: 1860, light: '🔴', reason: 'old', line: 'T0', ok: true }, queryImpl: async () => ROWS });
  const started = ROWS.map((r) => (r.train_issue === '1903' ? { ...r, state: 'running' } : r));
  const tick = build({ trains: started }, state({ dispatcher: { at: LATER, train: 1903, light: '🟢', reason: 'new', line: 'T1', ok: true }, versions: { ...VERSIONS, train: { number: 1903, version: null, mark: '🚆' } } }));
  const renamed = () => (fs.writeFileSync(path.join(dir, FILE), JSON.stringify(tick)), null);
  await writeSnapshot({ ...o, by: 'heartbeat', train: 1860, closeoutImpl: renamed, queryImpl: async () => ROWS });
  const s = JSON.parse(fs.readFileSync(path.join(dir, FILE), 'utf8'));
  assert.deepEqual([s.by, s.signal.reason, s.last_tick.line], ['heartbeat', 'new', 'T1']);
  assert.deepEqual([s.queue, s.journal], [[1860, 1903, 1900, 1901, 1902], { ok: true, read_at: LATER, error: null, store: null, synced_at: null }], 'the tick read the journal after the beat');
  assert.equal(s.versions?.line, tick.versions?.line, "the versions line read with the tick's trains");

  const mine = state({ by: 'heartbeat', dispatcher: null, rowsAt: '2026-10-30T12:30:00.000Z' });
  const [rows, kept] = settle({ trains: ROWS }, mine, tick);
  assert.deepEqual([rows?.trains, kept.previous, kept.rowsAt], [ROWS, tick, mine.rowsAt], "the beat's rows are the newer: its own trains");
  const same = settle({ trains: ROWS }, { ...mine, previous: tick }, JSON.parse(JSON.stringify(tick)));
  assert.equal(same[1].previous, tick, 'nothing renamed: as gathered');
});

// protects: an older writer that timed out on the lock publishing anyway over the newer writer that holds it (#1414, the grill's G4)
test('#1414 an older writer timing out on the lock publishes nothing, local or remote, while the newer one publishes', async () => {
  const dir = tmp('timeout');
  /** @type {string[]} */
  const uploads = [];
  const o = { dir, env: { RT_INBOX: 'gcs:own-bucket/inbox/' }, token: () => 'tok', fetchImpl: /** @type {typeof fetch} */ (async (url) => (uploads.push(String(url)), new Response('{}', { status: 200 }))), queryImpl: async () => ROWS, versionsImpl: () => null, closeoutImpl: () => null, now: () => new Date(AT) };
  const held = await takeWriteLock(dir);
  assert.ok(held);
  /** @type {string[]} */
  const warned = [];
  const older = await writeSnapshot({ ...o, by: 'dispatcher', writerImpl: () => ({ version: '0.7.31', sha: null }), lockWaitMs: 300, warn: (l) => warned.push(l) });
  assert.deepEqual([older.local, older.remote, uploads, fs.existsSync(path.join(dir, FILE))], [null, null, [], false], 'neither copy');
  assert.match(String(older.skipped), /snapshot\.write\.lock was not taken .*: nothing written, the next write publishes$/);
  assert.deepEqual(warned, [older.skipped]);
  held?.();
  const newer = await writeSnapshot({ ...o, ...quiet, by: 'heartbeat', train: 1860, writerImpl: () => ({ version: '0.7.35', sha: 'abcdef12' }) });
  assert.deepEqual([newer.local, newer.remote, uploads.length], [path.join(dir, FILE), 'gs://own-bucket/snapshot/first/snapshot.json', 1]);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, FILE), 'utf8')).writer, { version: '0.7.35', sha: 'abcdef12' });
});

// protects: a writer replacing a higher schema's fresh snapshot, or a snapshot from before #1414 holding a new writer off
test('#1414 the guard: a higher schema holds inside the window, a snapshot naming no writer never holds', async () => {
  const dir = tmp('guard');
  const o = { ...quiet, dir, env: FOLDER_INBOX, queryImpl: async () => ROWS, versionsImpl: () => null, closeoutImpl: () => null, now: () => new Date(AT), writerImpl: () => ({ version: '0.7.35', sha: null }) };
  const above = JSON.stringify({ schema: SCHEMA + 1, at: AT, by: 'heartbeat', writer: { version: '0.7.35', sha: null } });
  fs.writeFileSync(path.join(dir, FILE), above);
  const out = await writeSnapshot({ ...o, by: 'heartbeat' });
  assert.match(String(out.skipped), new RegExp(`^the heartbeat's snapshot of schema ${SCHEMA + 1}, written 0 min ago, is above this writer's ${SCHEMA}: not written$`));
  assert.equal(fs.readFileSync(path.join(dir, FILE), 'utf8'), above);
  fs.writeFileSync(path.join(dir, FILE), JSON.stringify({ schema: 2, at: AT, by: 'heartbeat' }));
  assert.equal((await writeSnapshot({ ...o, by: 'dispatcher' })).local, path.join(dir, FILE));
  assert.deepEqual(heldBy({ schema: 3, at: AT, writer: { version: '0.7.36' } }, { schema: 3, writer: { version: null, sha: null }, now: Date.parse(AT) }), null, 'a release that cannot be read is never compared');
});

// protects: a reader's write from a checkout releases behind its deployment, as the primary checkout three behind main (#1414)
test('#1414 a reader in a copy behind the activated release writes nothing and names the command that brings it up', async () => {
  const dir = tmp('behind');
  fs.writeFileSync(path.join(dir, ACTIVATION), JSON.stringify({ version: '0.7.32', sha: 'a'.repeat(40), at: AT, caller: 'tick' }));
  const said = behindActivated(dir, { own: '0.7.29', root: '/x/checkout' });
  assert.equal(said, `this copy (/x/checkout) is Rational Trains 0.7.29, older than the 0.7.32 this deployment activated: not written; bring it up first: git -C /x/checkout fetch -q origin && git -C /x/checkout merge --ff-only ${'a'.repeat(40)}`);
  assert.deepEqual([behindActivated(dir, { own: '0.7.32' }), behindActivated(dir, { own: '0.7.33' }), behindActivated(tmp('none'), { own: '0.7.1' })], [null, null, null]);
  const o = { ...quiet, dir, env: FOLDER_INBOX, queryImpl: async () => ROWS, versionsImpl: () => null, closeoutImpl: () => null, now: () => new Date(AT), behindImpl: () => said };
  const reader = await writeSnapshot({ ...o, by: 'reader' });
  assert.deepEqual([reader.local, reader.errors, fs.existsSync(path.join(dir, FILE))], [null, [said], false]);
  assert.equal((await writeSnapshot({ ...o, by: 'heartbeat' })).local, path.join(dir, FILE), "a tick's write is the guard's, not this check's");
});

test('#2060 each train carries its go from the station\'s train-inputs file', async () => {
  assert.equal(INPUTS_FILE, STATE_FILE);
  const s = build({ trains: ROWS }, state({ inputs: { '1900|go': 'x-', '1860|go': 'xx', '1900|weekly_window': 'on' } }));
  assert.deepEqual(s.trains.map((t) => [t.train, t.go]), [[1860, 'xx'], [1900, 'x-'], [1901, null], [1902, null], [1903, null], [1837, null]]);
  assert.equal(build(null, state({ previous: s, rowsAt: null, journalError: 'down' })).trains[1].go, 'x-', 'unread rows keep the go they carried');
  const dir = tmp('inputs');
  fs.writeFileSync(path.join(dir, STATE_FILE), JSON.stringify({ '1901|go': '--' }));
  const { state: read } = await gather({ by: 'heartbeat', dir, queryImpl: async () => ROWS, versionsImpl: () => null, closeoutImpl: () => null });
  assert.deepEqual(read.inputs, { '1901|go': '--' });
});
