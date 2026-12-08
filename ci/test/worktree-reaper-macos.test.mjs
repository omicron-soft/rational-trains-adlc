// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { kernelOf, processCwds } from '../../lib/platform.mjs';
import { OLD_WORKTREE_PREFIX } from '../../lib/product.mjs';
import { cliEnv, lineOf, REAPER, world } from './fixtures/reaper-world.mjs';

const DARWIN = { skip: kernelOf() !== 'darwin' && 'macOS only' };

/** The CLI under a stood-in darwin, `lsof` the stub `body` ahead of PATH. @param {ReturnType<typeof world>} w @param {string} body */
function onDarwin(w, body) {
  const bin = path.join(w.top, 'bin');
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, 'lsof'), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  const env = cliEnv(w, { RT_WORKTREE_REAP_HOURS: '24', RT_PLATFORM_STANDIN: 'darwin', PATH: `${bin}:${process.env.PATH}` });
  return spawnSync(process.execPath, [REAPER, '--apply', '--checkout', w.primary], { env, encoding: 'utf8', timeout: 60_000 });
}

// protects: lsof's -F fields read as macOS prints them, and a read that misses its own process counts as no read
test("rt#325 darwin: the working directories come from lsof's p and n fields", () => {
  const lsof = (/** @type {string} */ stdout, status = 0) => () => ({ status, stdout });
  const out = 'p100\nfcwd\nn/a/b\np200\nfcwd\nn/Users/x y/wt-1\n';
  assert.deepEqual(processCwds({ platform: 'darwin', lsof: lsof(out), self: 200 }), [{ pid: 100, cwd: '/a/b' }, { pid: 200, cwd: '/Users/x y/wt-1' }]);
  assert.equal(processCwds({ platform: 'darwin', lsof: lsof(out), self: 300 }), null);
  assert.equal(processCwds({ platform: 'darwin', lsof: lsof(out, 1), self: 200 }), null);
  assert.equal(processCwds({ platform: 'linux', proc: '/no/such/proc' }), null);
});

// protects: the reaper's darwin path end to end: a process lsof names keeps its worktree, a failed lsof keeps all
test('rt#325 a stood-in darwin: the reaper asks lsof, keeps what a process works in, and keeps everything when lsof fails', () => {
  const w = world();
  try {
    const sandbox = w.sandbox('aa11bb22');
    const busy = onDarwin(w, `echo "p$PPID"; echo fcwd; echo "n${sandbox}/src"`);
    assert.equal(busy.status, 0, busy.stderr);
    assert.match(busy.stdout, new RegExp(`^kept ${sandbox}: process \\d+ works inside it$`, 'm'));
    assert.match(busy.stderr, /darwin \(RT_PLATFORM_STANDIN: stood in\)/);
    const failed = onDarwin(w, 'exit 1');
    assert.match(failed.stdout, /^worktrees: 0 removed, 3 kept: 1 processes unread, /m);
    const idle = onDarwin(w, 'echo "p$PPID"; echo fcwd; echo n/');
    assert.match(idle.stdout, /^worktrees: 1 removed, /m);
    assert.equal(fs.existsSync(sandbox), false);
  } finally {
    w.done();
  }
});

// protects: the real lsof on a Mac finds a child whose working directory is in a worktree
test('rt#325 darwin: the real lsof keeps a worktree a running process works in', DARWIN, async () => {
  const w = world();
  const child = spawn('sleep', ['30'], { cwd: w.car(41), stdio: 'ignore' });
  try {
    await new Promise((r) => child.once('spawn', r));
    const run = w.reap({ apply: true, reader: { cwds: () => processCwds() } });
    const dir = path.join(w.solution, `${OLD_WORKTREE_PREFIX}41`);
    assert.equal(lineOf(run, dir), `kept ${dir}: process ${child.pid} works inside it`);
  } finally {
    child.kill();
    w.done();
  }
});
