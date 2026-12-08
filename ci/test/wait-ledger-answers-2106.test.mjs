import '../../lib/test-names.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { stateDir } from '../../train/beat-file.mjs';
import { KIND, watchLanes } from '../../train/lane-watch.mjs';
import { EXIT, main } from '../../train/wait-for.mjs';

const TRAIN = 2098;

function world(t) {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wait-answers-2106-')));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const env = { ...process.env, HOME: home, RT_TEST_REAL_HOME: home, RT_WAIT_CEILING_MIN: '7' };
  delete env.RT_DEPLOYMENT;
  const dir = stateDir(home, null);
  return { home, env, dir, ledger: path.join(dir, 'waits.json') };
}

/** @param {(print: (line: string) => void) => Promise<number>} fn */
async function quietly(fn) {
  const said = [];
  return { code: await fn((line) => said.push(line)), said: said.join('\n') };
}

/** @param {{ env: NodeJS.ProcessEnv, home: string }} w @param {string[]} args @param {{ exit?: number, cwd?: string, gate?: Promise<void> }} [o] */
const run = (w, args, { exit = EXIT.timeout, cwd = w.home, gate } = {}) =>
  quietly((print) => main([...args, '--train', String(TRAIN)], { env: w.env, cwd, print, wait: async () => (await gate, { exit, line: 'stand-in' }) }));

const timedOut = (w, args, o) => run(w, [...args, '--timeout', '1m'], o);
const open = (w) => Object.values(JSON.parse(fs.readFileSync(w.ledger, 'utf8')).waits);

const watched = (w, now) =>
  watchLanes(TRAIN, { dir: w.dir, now, root: 1, prefix: 'example-wt-', groups: () => [], read: () => [{ pid: 1, ppid: 0, seconds: 60, args: 'claude', cwd: w.home }], io: { mtime: () => null, prUpdated: () => null, activity: () => ({ at: null, unread: [] }), logsAt: () => null } });

// protects: an answered outside wait has a way out of the ledger, so its flag does not stand for the rest of the train
test('[2106-6c1ec3] --answered closes the episode with no wait, and the watch then flags nothing', async (t) => {
  const w = world(t);
  const ceiling = process.env.RT_WAIT_CEILING_MIN;
  process.env.RT_WAIT_CEILING_MIN = '7';
  t.after(() => (ceiling === undefined ? delete process.env.RT_WAIT_CEILING_MIN : (process.env.RT_WAIT_CEILING_MIN = ceiling)));
  const target = ['--pr', '29', '--check', 'review', '--repo', 'example-owner/one'];
  await timedOut(w, target);
  const later = new Date(Date.now() + 60 * 60_000);
  assert.deepEqual(watched(w, later).flags.map((f) => f.kind), [KIND.outside]);
  assert.match(watched(w, later).flags[0].route, /--answered/);
  const closed = await quietly((print) => main([...target, '--train', String(TRAIN), '--answered'], { env: w.env, cwd: w.home, print, wait: async () => assert.fail('an answer never waits') }));
  assert.equal(closed.code, EXIT.event);
  assert.match(closed.said, /answered/);
  assert.deepEqual(open(w), []);
  assert.deepEqual(watched(w, later).flags, []);
});

test('[2106-6c1ec3] --answered without --train, or with a timeout, is a usage error', async (t) => {
  const w = world(t);
  assert.equal(await main(['--file', 'x', '--answered'], { env: w.env, cwd: w.home }), EXIT.usage);
  assert.equal(await main(['--file', 'x', '--answered', '--train', '7', '--timeout', '1m'], { env: w.env, cwd: w.home }), EXIT.usage);
  assert.equal(fs.existsSync(w.ledger), false);
});

// protects: a timeout written after another run closed the same target cannot bring back a closed wait
test('[2106-6c1ec3] a delayed timeout of a run begun before the close is dropped; a later run opens a new episode', async (t) => {
  const w = world(t);
  const target = ['--file', 'result.json'];
  let release;
  const gate = new Promise((r) => (release = r));
  const slow = timedOut(w, target, { gate });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal((await timedOut(w, target, { exit: EXIT.event })).code, EXIT.event);
  release();
  assert.equal((await slow).code, EXIT.timeout);
  assert.deepEqual(open(w), [], 'the closed episode stays closed');
  await timedOut(w, target);
  assert.equal(open(w).length, 1, 'a run begun after the close is a new episode');
});

// protects: a PR wait's key never depends on a network read, so its close always finds its open
test('[2106-6c1ec3] a PR wait without --repo is keyed by the checkout origin, the same as with it', async (t) => {
  const w = world(t);
  const repo = path.join(w.home, 'checkout');
  fs.mkdirSync(repo);
  assert.equal(spawnSync('git', ['-C', repo, 'init', '-q']).status, 0);
  assert.equal(spawnSync('git', ['-C', repo, 'remote', 'add', 'origin', 'git@github.com:Example-Owner/Example-Repo.git']).status, 0);
  await timedOut(w, ['--pr', '29', '--check', 'review'], { cwd: repo });
  await timedOut(w, ['--pr', '29', '--check', 'review', '--repo', 'example-owner/example-repo'], { cwd: repo });
  assert.equal(open(w).length, 1);
  assert.equal(open(w)[0].timeouts, 2);
  await timedOut(w, ['--pr', '29', '--check', 'review'], { cwd: repo, exit: EXIT.event });
  assert.deepEqual(open(w), []);
});

// protects: a path through a symlink and its real path are one wait
test('[2106-6c1ec3] a log named through a symlinked folder and by its real path is one target', async (t) => {
  const w = world(t);
  const real = path.join(w.home, 'real');
  fs.mkdirSync(real);
  fs.symlinkSync(real, path.join(w.home, 'link'));
  await timedOut(w, ['--line', 'done', '--in', path.join(w.home, 'link', 'run.log')]);
  await timedOut(w, ['--line', 'done', '--in', path.join(real, 'run.log')]);
  assert.equal(open(w).length, 1);
  assert.equal(open(w)[0].timeouts, 2);
});
