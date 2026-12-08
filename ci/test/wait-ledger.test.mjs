import '../../lib/test-names.mjs';
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { stateDir } from '../../train/beat-file.mjs';
import { KIND, pushUnanswered, watchLanes, watchLines } from '../../train/lane-watch.mjs';
import { main, waitFor } from '../../train/wait-for.mjs';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const WAIT = path.join(ROOT, 'train/wait-for.mjs');
const OUTSIDE = 'outside wait past its timeout';
const TRAIN = 1748;
const MIN = 60_000;

function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wait-ledger-2106-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const dir = stateDir(home, null);
  const ledger = path.join(dir, 'waits.json');
  const mode = path.join(home, 'check-mode');
  fs.writeFileSync(mode, 'pending');
  const env = { ...process.env, HOME: home, RT_TEST_REAL_HOME: home, RT_WAIT_CEILING_MIN: '7' };
  delete env.RT_DEPLOYMENT;
  delete env.NODE_TEST_CONTEXT;
  return { home, dir, ledger, env, mode };
}

let runNumber = 0;
function run(args, f, input = '') {
  return new Promise((resolve, reject) => {
    const files = ['in', 'out', 'err'].map((suffix) => path.join(f.home, `run-${runNumber}-${suffix}`));
    runNumber++;
    fs.writeFileSync(files[0], input);
    const stdio = files.map((file, i) => fs.openSync(file, i === 0 ? 'r' : 'w'));
    const child = spawn(process.execPath, args, { cwd: f.home, env: f.env, stdio });
    stdio.forEach((fd) => fs.closeSync(fd));
    const timer = setTimeout(() => child.kill('SIGKILL'), 20_000);
    child.on('error', reject);
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, out: fs.readFileSync(files[1], 'utf8'), err: fs.readFileSync(files[2], 'utf8') });
    });
  });
}

async function prWait(f, args) {
  const names = ['HOME', 'RT_TEST_REAL_HOME', 'RT_DEPLOYMENT'];
  const saved = names.map((name) => [name, process.env[name]]);
  const stdout = process.stdout.write;
  const stderr = process.stderr.write;
  let out = '';
  let err = '';
  process.stdout.write = (s) => { out += String(s); return true; };
  process.stderr.write = (s) => { err += String(s); return true; };
  process.env.HOME = f.home;
  process.env.RT_TEST_REAL_HOME = f.home;
  delete process.env.RT_DEPLOYMENT;
  try {
    const code = await main(args, { env: f.env, wait: (target, options) => waitFor(target, { ...options, checks: () => {
      const mode = fs.readFileSync(f.mode, 'utf8');
      if (mode === 'unreadable') throw new Error('fixture: PR cannot be read');
      return mode === 'pending' ? [] : [{ name: 'review', sha: 'a', state: mode === 'passed' ? 'passed' : 'failed', conclusion: mode === 'passed' ? 'success' : 'failure', url: '', workflow: 'status' }];
    } }) });
    return { code, out, err };
  } finally {
    process.stdout.write = stdout;
    process.stderr.write = stderr;
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
  }
}

async function wait(f, target, code = 124, train = TRAIN) {
  const timeout = target.includes('--pr') ? (code === 124 ? '0.3s' : '10s') : '0.08s';
  const args = [...target, '--timeout', timeout, '--every', '0.01s', ...(train == null ? [] : ['--train', String(train)])];
  const r = target.includes('--pr') ? await prWait(f, args) : await run([WAIT, ...args], f);
  assert.equal(r.code, code, `${target.join(' ')}: ${r.out}${r.err}`);
  return r;
}

const rowsOf = (value) => {
  if (!value || typeof value !== 'object') return [];
  if ('since' in value && 'timeouts' in value) return [value];
  return Object.values(value).flatMap(rowsOf);
};
function read(f) {
  assert.ok(fs.existsSync(f.ledger), 'the train wait must keep waits.json in stateDir()');
  return JSON.parse(fs.readFileSync(f.ledger, 'utf8'));
}
const rows = (f) => rowsOf(read(f));
const byTrain = (f, train = TRAIN) => rows(f).filter((r) => Number(r.train) === train);
function one(f, train = TRAIN) {
  const found = byTrain(f, train);
  assert.equal(found.length, 1, 'one open episode for this train and target');
  return found[0];
}

test('[2106-6c1ec3] retries keep the episode and count timeouts; completion clears it and a later wait gets a new identity', async (t) => {
  const f = fixture(t);
  const target = ['--file', 'result.json'];
  await wait(f, target);
  const first = one(f);
  assert.ok(first.id, 'an episode has an identity');
  assert.ok(first.what.includes('result.json'));
  assert.ok(Number.isFinite(Date.parse(first.since)));
  assert.ok(Number.isFinite(Date.parse(first.last)));
  assert.equal(first.timeouts, 1);

  const kept = read(f);
  const old = '2026-01-01T00:00:00.000Z';
  Object.assign(rowsOf(kept)[0], { since: old, last: old });
  fs.writeFileSync(f.ledger, JSON.stringify(kept));
  await wait(f, ['--file', path.join(f.home, 'result.json')]);
  const retry = one(f);
  assert.equal(retry.id, first.id, 'relative and absolute paths name the same target');
  assert.equal(retry.since, old, 'a retry never resets the open episode');
  assert.notEqual(retry.last, old, 'the completed timeout updates last');
  assert.equal(retry.timeouts, 2);

  fs.writeFileSync(path.join(f.home, 'result.json'), '{}');
  await wait(f, target, 0);
  assert.equal(byTrain(f).length, 0, 'the event removes the wait');
  fs.rmSync(path.join(f.home, 'result.json'));
  await wait(f, target);
  assert.notEqual(one(f).id, first.id, 'a later episode can send its own first-beat push');
  assert.equal(one(f).timeouts, 1);
  assert.notEqual(one(f).since, old);
});

test('[2106-6c1ec3] train, repository, full line, target kind and growth option distinguish waits', async (t) => {
  const f = fixture(t);
  const file = ['--file', path.join(f.home, 'shared.log')];
  await wait(f, file);
  await wait(f, file, 124, TRAIN + 1);
  await wait(f, [...file, '--grows']);
  const prefix = 'x'.repeat(80);
  const line = (suffix, log = 'shared.log') => ['--line', prefix + suffix, '--in', log];
  await wait(f, line('A'));
  await wait(f, line('B'));
  await wait(f, line('A', 'other.log'));
  const pr = ['--pr', '29', '--check', 'review'];
  await wait(f, [...pr, '--repo', 'example-owner/one']);
  await wait(f, [...pr, '--repo', 'example-owner/two']);
  await wait(f, [...pr, '--repo', 'example-owner/example-repo']);
  assert.equal(rows(f).length, 9);
  assert.equal(new Set(rows(f).map((r) => r.id)).size, 9, 'independent waits have independent identities');
  await wait(f, [...pr, '--repo', 'example-owner/example-repo']);
  assert.equal(rows(f).length, 9, 'retrying the same repository preserves its target');
  assert.equal(rows(f).filter((r) => r.timeouts === 2).length, 1);

  fs.writeFileSync(path.join(f.home, 'shared.log'), `${prefix}A\n`);
  await wait(f, line('A', path.join(f.home, 'shared.log')), 0);
  assert.equal(rows(f).length, 8, 'completing one full line leaves the similar line and other log open');
  await wait(f, file, 0);
  assert.equal(rows(f).length, 7, 'file existence and file growth are separate events');
  assert.equal(byTrain(f, TRAIN + 1).length, 1, 'another train keeps its own episode');
});

test('[2106-6c1ec3] a passed, failed or unreadable PR removes only its own wait', async (t) => {
  const f = fixture(t);
  const target = ['--pr', '29', '--check', 'review', '--repo', 'example-owner/one'];
  const other = ['--file', 'unrelated'];
  await wait(f, other);
  for (const [mode, code] of [['passed', 0], ['failed', 2], ['unreadable', 3]]) {
    fs.writeFileSync(f.mode, 'pending');
    await wait(f, target);
    assert.equal(rows(f).length, 2);
    fs.writeFileSync(f.mode, mode);
    await wait(f, target, code);
    assert.equal(rows(f).length, 1, `${mode} ends the PR episode`);
    assert.ok(one(f).what.includes('unrelated'));
  }
});

test('[2106-6c1ec3] the PR fixture reports real wait outcomes without recording a manual wait', async (t) => {
  const f = fixture(t);
  const target = ['--pr', '29', '--check', 'review', '--repo', 'example-owner/one'];
  for (const [mode, code] of [['pending', 124], ['passed', 0], ['failed', 2], ['unreadable', 3]]) {
    fs.writeFileSync(f.mode, mode);
    await wait(f, target, code, null);
    assert.equal(fs.existsSync(f.ledger), false);
  }
});

test('[2106-6c1ec3] a wait by hand records nothing; failed ledger writes report briefly and the wait goes on', async (t) => {
  const f = fixture(t);
  await wait(f, ['--file', 'manual'], 124, null);
  assert.equal(fs.existsSync(f.ledger), false);
  fs.mkdirSync(f.dir, { recursive: true });
  fs.writeFileSync(f.ledger, '{}');
  const before = fs.readFileSync(f.ledger, 'utf8');
  await wait(f, ['--file', 'manual'], 124, null);
  assert.equal(fs.readFileSync(f.ledger, 'utf8'), before, 'a manual wait never rewrites the ledger');
  fs.rmSync(f.ledger);
  fs.mkdirSync(f.ledger);
  const failed = await wait(f, ['--file', 'never']);
  assert.match(failed.out, /timed out/);
  assert.ok(failed.err.trim(), 'a failed ledger write is reported');
  assert.ok(failed.err.trim().split('\n').length <= 2, 'at most one line for each start/end write');
  assert.doesNotMatch(failed.err, /\n\s+at /, 'no stack trace for a ledger write failure');
});

test('[2106-6c1ec3] concurrent processes keep every target and every timeout on a shared target', async (t) => {
  const f = fixture(t);
  const shared = ['--file', 'shared'];
  await wait(f, shared);
  const id = one(f).id;
  await Promise.all([
    ...Array.from({ length: 8 }, () => wait(f, shared)),
    ...Array.from({ length: 4 }, (_, n) => wait(f, ['--file', `other-${n}`], 124, TRAIN + n + 1)),
  ]);
  assert.equal(rows(f).length, 5, 'no independent update was overwritten');
  assert.equal(one(f).id, id);
  assert.equal(one(f).timeouts, 9, 'increments come from a fresh serialized ledger read');
  for (let n = 1; n <= 4; n++) assert.equal(one(f, TRAIN + n).timeouts, 1);
});

function watch(f, now) {
  return watchLanes(TRAIN, {
    dir: f.dir, now, root: 100, prefix: 'example-wt-', groups: () => [],
    read: () => [
      { pid: 100, ppid: 1, seconds: 3600, args: 'claude', cwd: f.home },
      { pid: 101, ppid: 100, seconds: 1800, args: `node ${WAIT} --file never --timeout 1m --train ${TRAIN}`, cwd: f.home },
    ],
    io: { mtime: () => null, prUpdated: () => null, activity: () => ({ at: null, unread: [] }), logsAt: () => null },
  });
}

function age(f, minutes, now, timeouts) {
  const ledger = read(f);
  for (const row of rowsOf(ledger)) {
    row.since = new Date(now.getTime() - minutes * MIN).toISOString();
    if (timeouts !== undefined) row.timeouts = timeouts;
  }
  fs.writeFileSync(f.ledger, JSON.stringify(ledger));
}

test('[2106-384be1] the watch flags only this train after a timeout and the ceiling, even with a live waiter; completion clears the flag', async (t) => {
  const f = fixture(t);
  const target = ['--file', 'never'];
  await wait(f, target);
  const now = new Date('2026-12-06T12:00:00.000Z');
  const previous = process.env.RT_WAIT_CEILING_MIN;
  process.env.RT_WAIT_CEILING_MIN = '7';
  t.after(() => { if (previous === undefined) delete process.env.RT_WAIT_CEILING_MIN; else process.env.RT_WAIT_CEILING_MIN = previous; });
  age(f, 6, now);
  assert.deepEqual(watch(f, now).flags, [], 'still inside the configured ceiling');
  age(f, 8, now, 0);
  assert.deepEqual(watch(f, now).flags, [], 'age alone is no block before a timeout');
  age(f, 8, now, 1);
  const w = watch(f, now);
  assert.equal(w.error, undefined);
  assert.equal(w.flags.length, 1);
  assert.equal(w.flags[0].kind, OUTSIDE);
  const line = watchLines(w).find((s) => s.startsWith('⛔ '));
  assert.ok(line.includes('never'), line);
  assert.match(line, /2026-12-06[ T]11:52/);
  assert.ok(line.includes('the conductor names who should act and asks them, or blocks the car'), line);
  assert.ok(line.includes('a wait past its timeout is never begun again silently'), line);
  const ledger = read(f);
  rowsOf(ledger)[0].train = TRAIN + 1;
  fs.writeFileSync(f.ledger, JSON.stringify(ledger));
  assert.deepEqual(watch(f, now).flags, [], 'a different train is never flagged here');
  rowsOf(ledger)[0].train = TRAIN;
  fs.writeFileSync(f.ledger, JSON.stringify(ledger));
  fs.writeFileSync(path.join(f.home, 'never'), 'done');
  await wait(f, target, 0);
  assert.deepEqual(watch(f, now).flags, []);
  assert.ok(watchLines(watch(f, now)).includes('nothing flagged'));
});

test('[2106-b0ae8a] outside waits push on the first beat, once per episode, while other kinds still require two beats', async (t) => {
  const f = fixture(t);
  const target = ['--file', 'never'];
  await wait(f, target);
  await wait(f, ['--file', 'another']);
  const now = new Date('2026-12-06T12:00:00.000Z');
  age(f, 241, now);
  const flags = watch(f, now).flags;
  assert.equal(flags.length, 2);
  const pushed = [];
  const options = { dir: f.dir, push: (text, train) => { pushed.push({ text, train }); return true; } };
  assert.equal(pushUnanswered(TRAIN, flags, [], options).length, 2, 'independent outside waits each push at their first beat');
  assert.equal(pushed.length, 2);
  assert.ok(pushed.every((p) => p.text.startsWith(`⛔ BLOCK #${TRAIN}`) && p.train === TRAIN));
  assert.deepEqual(pushUnanswered(TRAIN, flags, flags, options), [], 'standing flags never push twice');
  assert.deepEqual(pushUnanswered(TRAIN, flags, [], options), [], 'deduplication is kept on disk');
  fs.writeFileSync(path.join(f.home, 'never'), 'done');
  await wait(f, target, 0);
  fs.rmSync(path.join(f.home, 'never'));
  await wait(f, target);
  age(f, 241, now);
  assert.equal(pushUnanswered(TRAIN, watch(f, now).flags, flags, options).length, 1, 'a new episode pushes even with no intervening clear heartbeat');
  const ordinary = { kind: KIND.empty, pid: 555, lane: '1', car: 2106, minutes: 30, why: 'gone', route: 'stop the wait' };
  assert.deepEqual(pushUnanswered(TRAIN, [ordinary], [], options), []);
  assert.equal(pushUnanswered(TRAIN, [ordinary], [ordinary], options).length, 1);
  const silent = { ...ordinary, kind: KIND.silent };
  assert.deepEqual(pushUnanswered(TRAIN, [silent], [silent], options), []);
});

test('[2106-b0ae8a] the default outside-wait push reaches the notification command at severity action', async (t) => {
  const f = fixture(t);
  await wait(f, ['--file', 'never']);
  age(f, 241, new Date('2026-12-06T12:00:00.000Z'));
  const flags = watch(f, new Date('2026-12-06T12:00:00.000Z')).flags;
  const notices = [];
  const actual = childProcess.spawnSync;
  const transport = t.mock.method(childProcess, 'spawnSync', (command, args, options) => {
    if (command !== 'sh') return actual(command, args, options);
    notices.push({ severity: options.env.RT_NOTICE_SEVERITY, text: options.input });
    return { status: 0 };
  });
  const previous = process.env.WATCHDOG_NOTIFY_CMD;
  process.env.WATCHDOG_NOTIFY_CMD = 'fixture-push';
  syncBuiltinESMExports();
  try {
    assert.equal(pushUnanswered(TRAIN, flags, [], { dir: f.dir }).length, 1);
    assert.deepEqual(pushUnanswered(TRAIN, flags, flags, { dir: f.dir }), []);
    assert.equal(notices.length, 1);
    assert.equal(notices[0].severity, 'action');
    assert.match(notices[0].text, /^⛔ BLOCK/);
  } finally {
    transport.mock.restore();
    syncBuiltinESMExports();
    if (previous === undefined) delete process.env.WATCHDOG_NOTIFY_CMD;
    else process.env.WATCHDOG_NOTIFY_CMD = previous;
  }
});
