// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { removalLine, transcriptsOf, worktreesOf } from '../../train/worktree-reaper.mjs';
import { OLD_CACHES } from '../../lib/files.mjs';
import { processCwds } from '../../lib/platform.mjs';
import { systemPrefix } from '../../lib/system-root.mjs';
import { OLD_WORKTREE_PREFIX } from '../../lib/product.mjs';
import { ago, cliEnv, lineOf, NOW, REAPER, sized, world } from './fixtures/reaper-world.mjs';

// protects: the two kinds the issue names are removed, the sandbox's own branch with it and the car's branch never
test('rt#325 a finished sandbox goes with its branch; a finished car worktree goes and its branch stays', () => {
  const w = world();
  try {
    const sandbox = w.sandbox('a1b2c3d4e5f6');
    fs.mkdirSync(path.join(sandbox, 'node_modules', 'dep'), { recursive: true });
    fs.writeFileSync(path.join(sandbox, 'node_modules', 'dep', 'index.js'), '');
    const car = w.car(11);
    const stale = w.sandbox('a1b2c3d4e5f7');
    w.git(w.primary, 'worktree', 'lock', '--reason', 'claude agent agent-a1b2c3d4e5f7 (pid 999999 start 12)', stale);
    const alive = (/** @type {number} */ pid) => pid !== 999999;
    const dry = w.reap({ reader: { alive } });
    assert.equal(sized(dry.summary), "worktrees: 3 removable, 2 kept: 1 the dispatcher's worktree, 1 the primary checkout (a dry run at 24 h; worktrees N, 31 GB free)");
    assert.equal(lineOf(dry, stale), `removable ${stale}: its transcript and its session's last written 30 h ago; its lock's process is gone`);
    assert.equal(lineOf(dry, sandbox), `removable ${sandbox}: its transcript and its session's last written 30 h ago`);
    assert.equal(lineOf(dry, car), `removable ${car}: its last PR closed 48 h ago`);
    assert.ok(fs.existsSync(sandbox) && fs.existsSync(car), 'a dry run removes nothing');

    const run = w.reap({ apply: true, reader: { alive } });
    assert.equal(sized(run.summary), "worktrees: 3 removed, 2 kept: 1 the dispatcher's worktree, 1 the primary checkout (at 24 h; worktrees N, 31 GB free)");
    assert.equal(lineOf(run, stale), `REMOVED ${stale}: its transcript and its session's last written 30 h ago; its lock's process is gone; its branch worktree-agent-a1b2c3d4e5f7 deleted`);
    assert.equal(lineOf(run, sandbox), `REMOVED ${sandbox}: its transcript and its session's last written 30 h ago; its branch worktree-agent-a1b2c3d4e5f6 deleted`);
    assert.equal(lineOf(run, car), `REMOVED ${car}: its last PR closed 48 h ago`);
    assert.deepEqual([fs.existsSync(sandbox), fs.existsSync(car), fs.existsSync(stale)], [false, false, false]);
    assert.deepEqual(w.branches(), ['feat/11-x', 'main']);
    assert.deepEqual(w.listed(), [w.primary, w.dispatcher]);
  } finally {
    w.done();
  }
});

// protects: every condition that keeps a worktree, each named in the dry run, and none of them removed by --apply
test('rt#325 kept, each with its reason: fresh, unfound, open, young, detached, reused, dirty, busy, off the remote, not ours', () => {
  const w = world();
  try {
    const fresh = w.sandbox('f00001', { agent: 1 });
    const live = w.sandbox('f00002', { agent: 30, session: 1 });
    const unfound = w.sandbox('f00003', { transcript: false });
    const orphan = w.sandbox('f00004', { session: null });
    const dirty = w.sandbox('f00005');
    fs.writeFileSync(path.join(dirty, 'a.txt'), 'changed\n');
    const young = w.car(12, { closed: 2 });
    const none = w.car(13, { closed: null });
    const open = w.car(14);
    w.prs['feat/14-x'] = [{ number: 14, state: 'OPEN', closedAt: null }];
    const detached = path.join(w.solution, `${OLD_WORKTREE_PREFIX}15`);
    w.git(w.primary, 'worktree', 'add', '-q', '--detach', detached, 'main');
    const untracked = w.car(16);
    fs.writeFileSync(path.join(untracked, 'notes.md'), 'mine\n');
    const busy = w.car(17);
    const unread = w.car(18);
    w.prs['feat/18-x'] = 'fails';
    const squashed = w.car(19, { merge: false });
    const reused = path.join(w.solution, `${OLD_WORKTREE_PREFIX}23`);
    w.git(w.primary, 'worktree', 'add', '-q', '-b', 'feat/23-x', reused, 'main');
    w.prs['feat/23-x'] = [{ number: 23, state: 'CLOSED', closedAt: ago(72), headRefOid: 'f'.repeat(40) }];

    w.git(w.primary, 'push', '-q', 'origin', 'main:train/0.9');
    w.git(w.primary, 'fetch', '-q', 'origin');
    const gone = w.sandbox('f00006', { at: 'origin/train/0.9' });
    fs.writeFileSync(path.join(gone, 'b.txt'), 'b\n');
    w.git(gone, 'add', '-A');
    w.git(gone, 'commit', '-qm', 'only on train/0.9');
    w.git(gone, 'push', '-q', 'origin', 'HEAD:train/0.9');
    w.git(w.primary, 'fetch', '-q', 'origin');
    w.git(w.origin, 'update-ref', '-d', 'refs/heads/train/0.9');
    assert.ok(w.git(w.primary, 'rev-parse', '--verify', 'refs/remotes/origin/train/0.9'), 'the stale remote-tracking ref stays');

    const notes = path.join(w.solution, 'notes');
    const session = path.join(w.primary, '.claude', 'worktrees', 'my-session');
    const lettered = path.join(w.solution, `${OLD_WORKTREE_PREFIX}20b`);
    const elsewhere = path.join(w.top, 'elsewhere', `${OLD_WORKTREE_PREFIX}21`);
    const reviewer = path.join(w.top, 'cache', OLD_CACHES.reviews, 'sonnet-22', 'checkout');
    for (const dir of [notes, session, lettered, elsewhere, reviewer]) w.git(w.primary, 'worktree', 'add', '-q', '--detach', dir, 'main');
    const locked = w.sandbox('f00007');
    w.git(w.primary, 'worktree', 'lock', '--reason', 'a person holds it', locked);
    const claudeLive = w.sandbox('f00008');
    const liveLock = 'claude agent agent-f00008 (pid 4321 start 7)';
    w.git(w.primary, 'worktree', 'lock', '--reason', liveLock, claudeLive);
    const othersLock = w.sandbox('f00009');
    w.git(w.primary, 'worktree', 'lock', '--reason', 'claude agent agent-f00001 (pid 999999 start 7)', othersLock);

    const cwds = () => [{ pid: process.pid, cwd: os.tmpdir() }, { pid: 4242, cwd: path.join(busy, 'src') }];
    const expected = [
      [fresh, "kept: its transcript or its session's was written 1 h ago, under 24 h"],
      [live, "kept: its transcript or its session's was written 1 h ago, under 24 h"],
      [unfound, "kept: no subagents/agent-f00003.jsonl under any Claude account's projects/"],
      [orphan, "kept: its parent session's transcript is not found"],
      [dirty, 'kept: a tracked change or an untracked file'],
      [young, 'kept: its last PR closed 2 h ago, under 24 h'],
      [none, 'kept: no PR has feat/13-x as its head'],
      [open, 'kept: PR #14 is open'],
      [detached, 'kept: its HEAD is detached: no branch, so no PR to read'],
      [untracked, 'kept: a tracked change or an untracked file'],
      [busy, 'kept: process 4242 works inside it'],
      [unread, 'kept: its PRs could not be read (HTTP 502: Bad Gateway)'],
      [reused, "kept: its HEAD is not PR #23's head (fffffff): the branch may be in use again"],
      [squashed, 'kept: 1 commit(s) of its HEAD are on no branch the remote advertises (HEAD, train/*)'],
      [gone, 'kept: 1 commit(s) of its HEAD are on no branch the remote advertises (HEAD, train/*)'],
      [w.dispatcher, "kept: the dispatcher's worktree"],
      [w.primary, 'kept: the primary checkout'],
      [locked, 'kept: locked (a person holds it)'],
      [claudeLive, `kept: locked (${liveLock})`],
      [othersLock, 'kept: locked (claude agent agent-f00001 (pid 999999 start 7))'],
      ...[notes, session, lettered, elsewhere, reviewer].map((dir) => [dir, `kept: neither a lane's sandbox (.claude/worktrees/agent-<id>) nor a car worktree (${OLD_WORKTREE_PREFIX}<n>) beside the primary checkout`]),
    ];
    for (const apply of [false, true]) {
      const run = w.reap({ apply, reader: { cwds, alive: (/** @type {number} */ pid) => pid === 4321 } });
      for (const [dir, said] of expected) assert.equal(lineOf(run, dir), said.replace(/^kept: /, `kept ${dir}: `), dir);
      const kept = "5 another kind, 3 locked, 2 changes, 2 fresh, 2 not on the remote, 1 a process inside, 1 detached, 1 no PR, 1 no session, 1 no transcript, 1 not its PR head, 1 PR open, 1 PR recent, 1 PR unread, 1 the dispatcher's worktree, 1 the primary checkout";
      assert.equal(sized(run.summary), `worktrees: 0 ${apply ? 'removed' : 'removable'}, ${expected.length} kept: ${kept} (${apply ? 'at 24 h' : 'a dry run at 24 h'}; worktrees N, 31 GB free)`);
    }
    for (const [dir] of expected) assert.ok(fs.existsSync(dir), dir);
    assert.ok(w.branches().includes('worktree-agent-f00006'), "the unreachable sandbox's branch stays");
  } finally {
    w.done();
  }
});

// protects: no prune: an apply run never takes another worktree's record, even one whose folder is gone for now
test('rt#325 a worktree whose folder is moved away keeps its .git/worktrees record through an --apply run', () => {
  const w = world();
  try {
    const notes = path.join(w.solution, 'notes');
    w.git(w.primary, 'worktree', 'add', '-q', '--detach', notes, 'main');
    const moved = w.sandbox('abcdef01');
    const finished = w.sandbox('abcdef02');
    const admin = (/** @type {string} */ name) => path.join(w.primary, '.git', 'worktrees', name);
    fs.renameSync(notes, `${notes}-away`);
    fs.renameSync(moved, `${moved}-away`);
    const run = w.reap({ apply: true });
    assert.equal(lineOf(run, moved), `kept ${moved}: its folder is missing (never pruned)`);
    assert.match(lineOf(run, finished), /^REMOVED /);
    assert.deepEqual([fs.existsSync(admin('notes')), fs.existsSync(admin('agent-abcdef01'))], [true, true]);
    assert.ok(w.branches().includes('worktree-agent-abcdef01'));
    fs.renameSync(`${notes}-away`, notes);
    assert.equal(spawnSync('git', ['-C', notes, 'status', '--porcelain'], { encoding: 'utf8' }).status, 0, 'it works again once back');
  } finally {
    w.done();
  }
});

// protects: a reading that fails keeps everything, never a guess
test('rt#325 a failed ls-remote, a failed process read and an unreadable account list each remove nothing', () => {
  const w = world();
  try {
    const sandbox = w.sandbox('0badc0de');
    const car = w.car(30);
    w.git(w.primary, 'remote', 'set-url', 'origin', path.join(w.top, 'nowhere.git'));
    const noRemote = w.reap({ apply: true });
    assert.match(noRemote.summary, /^worktrees: 0 removed, 4 kept: 2 remote unread, /);
    assert.match(lineOf(noRemote, car), /^kept \S+: git ls-remote origin failed \(/);
    w.git(w.primary, 'remote', 'set-url', 'origin', w.origin);

    const noCwds = w.reap({ apply: true, reader: { cwds: () => null } });
    assert.match(noCwds.summary, /^worktrees: 0 removed, 4 kept: 2 processes unread, /);
    assert.equal(lineOf(noCwds, sandbox), `kept ${sandbox}: the processes' working directories could not be read`);

    const noAccounts = w.reap({ apply: true, reader: { accounts: () => { throw new Error('RT_CLAUDE_ACCOUNTS is not valid'); } } });
    assert.equal(lineOf(noAccounts, sandbox), `kept ${sandbox}: the Claude accounts could not be read (RT_CLAUDE_ACCOUNTS is not valid)`);
    assert.match(lineOf(noAccounts, car), /^REMOVED /, 'a car worktree needs no account');

    const late = w.sandbox('0badc0d1');
    let t = NOW;
    const slow = w.reap({ apply: true, budgetMs: 1000, reader: { clock: () => (t += 600) } });
    assert.equal(lineOf(slow, late), `kept ${late}: not judged: this run's 1 s were spent`);
    assert.ok(fs.existsSync(sandbox) && fs.existsSync(late));

    const lock = 'claude agent agent-0badc0de (pid 999999 start 3)';
    w.git(w.primary, 'worktree', 'lock', '--reason', lock, sandbox);
    const git = (/** @type {string[]} */ args, /** @type {object} */ opts) => (args.includes('remove') ? { status: 128, stdout: '', stderr: 'fatal: boom\n', error: null } : w.reader().git(args, opts));
    const refused = w.reap({ apply: true, reader: { git, alive: () => false } });
    assert.equal(lineOf(refused, sandbox), `kept ${sandbox}: git worktree remove refused it (fatal: boom)`);
    assert.ok(w.git(w.primary, 'worktree', 'list', '--porcelain').includes(`locked ${lock}`), 'the lock it lifted is put back');
  } finally {
    w.done();
  }
});

// protects: the real live-process read keeps a worktree a running process works in
test('rt#325 a real process with its working directory in a worktree keeps it', async () => {
  const w = world();
  const child = spawn('sleep', ['30'], { cwd: w.car(40), stdio: 'ignore' });
  try {
    await new Promise((r) => child.once('spawn', r));
    const run = w.reap({ apply: true, reader: { cwds: () => processCwds() } });
    const dir = path.join(w.solution, `${OLD_WORKTREE_PREFIX}40`);
    assert.equal(lineOf(run, dir), `kept ${dir}: process ${child.pid} works inside it`);
  } finally {
    child.kill();
    w.done();
  }
});

// protects: the CLI's own reading of the setting: 0 is off and --apply then removes nothing; above 0 it applies
test('rt#325 the CLI: RT_WORKTREE_REAP_HOURS=0 removes nothing even with --apply, 24 removes, a bad value refuses', () => {
  const w = world();
  try {
    const sandbox = w.sandbox('c0ffee01');
    const cli = (/** @type {string} */ hours, /** @type {string[]} */ ...args) => spawnSync(process.execPath, [REAPER, ...args, '--checkout', w.primary], { env: cliEnv(w, { RT_WORKTREE_REAP_HOURS: hours }), encoding: 'utf8', timeout: 60_000 });
    const off = cli('0', '--apply');
    assert.equal(off.status, 0, off.stderr);
    assert.match(off.stdout.trim().split('\n').at(-1), /^worktrees: 1 removable, 2 kept: 1 the dispatcher's worktree, 1 the primary checkout \(off: a dry run at 24 h; worktrees \d+(?:\.\d)? [kMG]B, \d+(?:\.\d)? [kMG]B free\)$/);
    assert.ok(fs.existsSync(sandbox));
    const bad = cli('-1', '--apply');
    assert.equal(bad.status, 1);
    assert.match(bad.stdout, /^worktrees: not read \(.*RT_WORKTREE_REAP_HOURS.*\)\n$/);
    assert.equal(cli('24', '--nope').status, 2);
    const on = cli('24', '--apply');
    assert.equal(on.status, 0, on.stderr);
    assert.match(on.stdout.trim().split('\n').at(-1), /^worktrees: 1 removed, 2 kept: 1 the dispatcher's worktree, 1 the primary checkout \(at 24 h; worktrees \d+(?:\.\d)? [kMG]B, \d+(?:\.\d)? [kMG]B free\)$/);
    assert.equal(fs.existsSync(sandbox), false);
  } finally {
    w.done();
  }
});

test('rt#325 the porcelain and the transcripts are read as git and Claude Code write them', () => {
  const lock = 'claude agent agent-ab12cd (pid 1395184 start 64361738)';
  const text = ['worktree /p', 'HEAD 1111', 'branch refs/heads/main', '', 'worktree /p/.claude/worktrees/agent-ab12cd', 'HEAD 2222', 'detached', `locked ${lock}`, '', 'worktree /gone dir', 'HEAD 3333', 'branch refs/heads/feat/1-x', 'locked', 'prunable gitdir file points to non-existent location', '', ''].join('\0');
  assert.deepEqual(worktreesOf(text), [
    { path: '/p', head: '1111', branch: 'main', locked: null, prunable: false },
    { path: '/p/.claude/worktrees/agent-ab12cd', head: '2222', branch: null, locked: lock, prunable: false },
    { path: '/gone dir', head: '3333', branch: 'feat/1-x', locked: '', prunable: true },
  ]);
  const w = world();
  try {
    w.sandbox('d00d01', { agent: 50, session: 40 });
    const other = path.join(w.top, 'other-account');
    const s = path.join(other, 'projects', '-y', 's2');
    fs.mkdirSync(path.join(s, 'subagents'), { recursive: true });
    fs.writeFileSync(path.join(s, 'subagents', 'agent-d00d01.jsonl'), '{}\n');
    const found = transcriptsOf([w.claude, other, path.join(w.top, 'no-such-account')]);
    assert.equal(found.get('d00d01')?.session, null, 'a copy whose parent is missing anywhere keeps it');
    assert.ok(Math.abs(/** @type {number} */ (found.get('d00d01')?.agent) - Date.now()) < 60_000, 'the newest copy counts');
  } finally {
    w.done();
  }
});

// protects: [2110-b6dc3a] a schedule the reaper cannot read said as no schedule, and the hours' 0 losing to a missing schedule
test('[2110-b6dc3a] removalLine: 0 hours is off whatever the schedule; a schedule unread is said, never taken for none', () => {
  const o = { worktree: '/s/rt-dispatcher-shop', envFile: '/s/primary/rational-trains.env' };
  const unread = () => {
    throw new Error('crontab -l failed (denied)\nmore');
  };
  assert.equal(removalLine({ ...o, hours: 0, scheduled: unread }), 'removal: off (RT_WORKTREE_REAP_HOURS=0): nothing removes them; the owner turns it on with RT_WORKTREE_REAP_HOURS=24 in /s/primary/rational-trains.env');
  assert.equal(removalLine({ ...o, hours: 12, scheduled: unread }), "removal: not known, the dispatcher's schedule could not be read (crontab -l failed (denied))");
  assert.equal(removalLine({ ...o, hours: 12, scheduled: () => true }), `removal: the dispatcher's tick removes them (RT_WORKTREE_REAP_HOURS=12); kick it with ${path.join(o.worktree, systemPrefix(), 'train/dispatch.sh')} --kick`);
});

// protects: [2110-b6dc3a] hours at 0 with a disk floor said as "nothing removes them", while the tick removes under the floor (PR #2170's S3)
test('[2110-b6dc3a] removalLine: hours at 0 and a disk floor: the tick removes under the floor, and without a schedule the owner\'s line', () => {
  const o = { worktree: '/s/rt-dispatcher-shop', envFile: '/s/primary/rational-trains.env', hours: 0, floor: 50 };
  assert.equal(removalLine({ ...o, scheduled: () => true }), 'removal: the dispatcher\'s tick removes them only while the free space is under the 50 GB floor (RT_DISK_FLOOR_GB=50, RT_WORKTREE_REAP_HOURS=0); the owner turns it on with RT_WORKTREE_REAP_HOURS=24 in /s/primary/rational-trains.env for any free space');
  assert.match(removalLine({ ...o, scheduled: () => false }), /^removal: no dispatcher's schedule on this machine, so no tick removes them; /);
  assert.match(removalLine({ ...o, floor: 0, scheduled: () => true }), /^removal: off \(RT_WORKTREE_REAP_HOURS=0\): nothing removes them; /);
});
