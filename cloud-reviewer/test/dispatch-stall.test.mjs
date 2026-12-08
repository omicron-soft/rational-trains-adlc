import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { config, filesOf, logLine, writeLog } from '../../train/dispatch.mjs';
import { alertSelfWaits, startWatch, watchFile, watchSelfWaits, WATCH_SECONDS } from '../../train/self-wait-watch.mjs';
import { OLD_SWITCH_PREFIX } from '../../lib/env-names.mjs';

const NOW = new Date('2026-11-22T19:00:00Z');
const INCIDENT = 'until ! pgrep -f "claude-pr.mjs --pr 1580 --effort" >/dev/null; do sleep 15; done';
const wrap = (cmd) => `/bin/bash -c -l source /home/x/.claude/shell-snapshots/snapshot-bash.sh && eval '${cmd.replace(/'/g, `'"'"'`)}' < /dev/null && pwd -P >| /tmp/claude-a1b2-cwd`;
const CONDUCTOR = ['      1       0  1-01:00:00 /sbin/init', '   4242       1    02:30:00 /home/x/.local/bin/claude --model claude-opus-5-5', '   4300    4242       50:00 /usr/bin/node /home/x/mcp/server.js'];
// A lane's shell two levels under the conductor's pane, its loop under that.
const laneLoop = (pid = 4600, cmd = INCIDENT, age = '00:30') => [...CONDUCTOR, `   4500    4242       40:00 /bin/bash -c -l source /home/x/s.sh && eval 'node rational-trains/train/car-report.mjs' < /dev/null`, `   ${pid}    4500       ${age} ${wrap(cmd)}`, `   ${pid + 1}    ${pid}       00:05 sleep 15`].join('\n');

function world() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'stall-1586-'));
  const w = { home, ps: CONDUCTOR.join('\n'), comments: [], pushes: [], commentsOk: true, alive: true, panes: '4242\n', calls: [] };
  w.c = config({ HOME: home, DISPATCH_CHECKOUT: '/repo/primary', DISPATCH_GH: 'GH', DISPATCH_TMUX: 'TMUX', DISPATCH_PS: 'PS', DISPATCH_CRONTAB: 'CRONTAB', DISPATCH_TICK_LOCKED: '1' });
  w.f = filesOf(w.c);
  const r = (status, stdout = '') => ({ status, stdout, stderr: status ? 'boom\n' : '', error: null });
  const answers = {
    'TMUX list-panes': () => r(w.alive ? 0 : 1, w.panes),
    'TMUX has-session': () => r(w.alive ? 0 : 1),
    'TMUX new-window': () => r(w.alive ? 0 : 1),
    'PS -A': () => r(0, `${w.ps}\n`),
    'GH comment': (args, opts) => {
      if (w.commentsOk) w.comments.push([Number(args[2]), opts.input]);
      return r(w.commentsOk ? 0 : 1);
    },
  };
  w.run = (cmd, args, opts = {}) => {
    w.calls.push([cmd, ...args].join(' '));
    const answer = answers[`${cmd} ${cmd === 'TMUX' ? args[2] : cmd === 'GH' ? args[1] : args[0]}`];
    if (!answer) throw new Error(`unexpected call: ${cmd} ${args.join(' ')}`);
    return answer(args, opts);
  };
  w.notify = (m) => {
    w.pushes.push(m);
    return true;
  };
  w.say = (n, body) => w.run('GH', ['issue', 'comment', String(n), '--body-file', '-'], { input: body }).status === 0;
  w.deps = { run: w.run, notify: w.notify, say: w.say, log: (at, n, line) => writeLog(w.c, logLine(at, n, null, null, line)), files: w.f };
  w.lock = (train) => {
    fs.mkdirSync(w.c.stateDir, { recursive: true });
    fs.writeFileSync(w.f.lock, JSON.stringify({ train, session: `train-${train}`, socket: 'rt-trains', light: '🟢', startedAt: '2026-11-22T17:00:00.000Z' }));
  };
  w.done = () => fs.rmSync(home, { recursive: true, force: true });
  return w;
}

// protects: #1572's loop, a lane's under the conductor's session, is said once and pushed once as a block, at once
test("#1586 a lane's self-matching loop under the conductor is said once and pushed once as ⛔ BLOCK, its command never", () => {
  const w = world();
  try {
    w.ps = laneLoop();
    const said = alertSelfWaits(w.c, 1485, { ...w.deps, now: NOW });
    assert.equal(said, "SAID and pushed a self-matching wait under #1485's conductor (pid 4600, 0 min)");
    assert.equal(w.comments.length, 1);
    const [train, body] = w.comments[0];
    assert.equal(train, 1485);
    assert.match(body, /^⛔ \*\*A wait that never ends, under #1485's conductor\*\* \(2026-11-22 19:00 UTC\): pid 4600, running for 0 min, in the conductor's shell or one of its lanes'\./);
    assert.match(body, /stops that task \(`TaskStop`\) and waits on a PID .* The dispatcher kills nothing\./);
    assert.deepEqual(w.pushes, ["⛔ BLOCK #1485: a self-matching wait under #1485's conductor (pid 4600, 0 min) never ends: its pgrep -f/pkill -f pattern matches its own shell. Its session stops that task (TaskStop) and waits on a PID."]);
    for (const text of [body, ...w.pushes, said, fs.readFileSync(watchFile(w.c), 'utf8')]) for (const words of ['claude-pr', '1580', 'car-report']) assert.ok(!text.includes(words), `${words} stays on the machine`);
    assert.equal(alertSelfWaits(w.c, 1485, { ...w.deps, now: new Date(NOW.getTime() + 60_000) }), null, 'once');
    assert.deepEqual([w.comments.length, w.pushes.length], [1, 1]);
    assert.ok(!w.calls.some((c) => /kill|send-keys/.test(c)), 'never a kill, never a key');
    w.ps = CONDUCTOR.join('\n');
    alertSelfWaits(w.c, 1485, { ...w.deps, now: NOW });
    assert.deepEqual(JSON.parse(fs.readFileSync(watchFile(w.c), 'utf8')).said, {}, 'a loop gone is forgotten');
    w.ps = laneLoop(4600, 'until ! kill -0 4300; do sleep 15; done');
    assert.equal(alertSelfWaits(w.c, 1485, { ...w.deps, now: NOW }), null, 'a PID wait is no alert');
    w.ps = laneLoop(4600, 'until ! pgrep -Af "claude-pr.mjs --pr 1580"; do sleep 15; done');
    assert.equal(alertSelfWaits(w.c, 1485, { ...w.deps, now: NOW }), null, '-A leaves its own shell out');
  } finally {
    w.done();
  }
});

// protects: a failed comment is tried again at the next poll, and the push already sent is not sent twice
test('#1586 a comment that fails is said at the next poll; a dry run writes nothing', () => {
  const w = world();
  try {
    w.ps = laneLoop();
    assert.equal(alertSelfWaits(w.c, 1485, { ...w.deps, dry: true, now: NOW }), "would say and push a self-matching wait under #1485's conductor (pid 4600, 0 min)");
    assert.deepEqual([w.comments.length, w.pushes.length, fs.existsSync(watchFile(w.c))], [0, 0, false]);
    w.commentsOk = false;
    assert.match(alertSelfWaits(w.c, 1485, { ...w.deps, now: NOW }), /: not said, pushed \(the next poll tries again\)$/);
    w.commentsOk = true;
    assert.match(alertSelfWaits(w.c, 1485, { ...w.deps, now: NOW }), /^SAID and pushed /);
    assert.deepEqual([w.comments.length, w.pushes.length], [1, 1]);
  } finally {
    w.done();
  }
});

// protects: G4 of #1585, the alert on its own cadence: a loop begun right after a poll is said at the next, a minute on
test('#1586 the watch polls every minute, whatever the pane or the heartbeat, and ends with the train', () => {
  const w = world();
  try {
    w.lock(1485);
    let t = NOW.getTime();
    const slept = [];
    const sleep = (ms) => {
      slept.push(ms);
      t += ms;
      if (slept.length === 1) w.ps = laneLoop();
    };
    assert.equal(watchSelfWaits(w.c, 1485, { ...w.deps, now: () => new Date(t), sleep, pid: 77, polls: 3 }), '3 polls');
    assert.deepEqual(slept, [WATCH_SECONDS * 1000, WATCH_SECONDS * 1000, WATCH_SECONDS * 1000]);
    assert.equal(w.comments.length, 1, 'said at the poll after it began, no heartbeat file and no pane read');
    assert.ok(!w.calls.some((c) => c.includes('list-windows') || c.includes('capture-pane')));
    assert.match(fs.readFileSync(w.c.log, 'utf8'), /\| #1485 \| - \| - \| self-wait watch: SAID and pushed a self-matching wait under #1485's conductor \(pid 4600, 0 min\)\n$/);
    assert.deepEqual(JSON.parse(fs.readFileSync(watchFile(w.c), 'utf8')).pid, 77);

    const ends = (over) => watchSelfWaits(w.c, 1485, { ...w.deps, now: () => NOW, sleep: () => {}, pid: 78, polls: 2, ...over });
    w.alive = false;
    assert.equal(ends(), 'tmux train-1485 is gone');
    w.alive = true;
    w.panes = '78\n';
    assert.equal(ends(), "the conductor's window is gone", 'its own window alone never keeps a dead conductor alive');
    w.panes = '4242\n';
    w.lock(1586);
    assert.equal(ends(), "the lock is not #1485's");
    w.lock(1485);
    fs.writeFileSync(w.f.paused, '{}');
    assert.equal(ends(), 'paused');
    fs.rmSync(w.f.paused);
    assert.equal(ends({ sleep: () => fs.writeFileSync(watchFile(w.c), JSON.stringify({ train: 1485, pid: 79, at: NOW.toISOString() })) }), 'another watch took over');
  } finally {
    w.done();
  }
});

// protects: the watch lives in the train's own tmux session, so it ends with it and no process outlives the train
test("#1586 the watch starts in a window of the train's tmux session, its output in the cron log", () => {
  const w = world();
  try {
    w.lock(1485);
    assert.equal(startWatch(w.c, w.run, '/srv/rt dispatcher/train/dispatch.mjs')(1485), true);
    const [, ...args] = w.calls.at(-1).split(' ');
    assert.deepEqual(args.slice(0, 9), ['-L', 'rt-trains', 'new-window', '-d', '-t', '=train-1485:', '-n', 'self-wait', 'exec']);
    assert.ok(w.calls.at(-1).endsWith(`'/srv/rt dispatcher/train/dispatch.mjs' --watch 1485 >> ${w.c.cronLog} 2>&1`), w.calls.at(-1));
    assert.ok(w.calls.at(-1).includes(` env HOME=${w.home} `) && w.calls.at(-1).includes(' DISPATCH_TMUX=TMUX ') && !w.calls.at(-1).includes('DISPATCH_TICK_LOCKED'), "the tick's own settings, never the tmux server's");
    w.alive = false;
    assert.equal(startWatch(w.c, w.run, '/x/dispatch.mjs')(1485), false);
  } finally {
    w.done();
  }
});

test("[1823-d47ddd] a tick run with the journal off starts its watch with the journal off", () => {
  const w = world();
  try {
    w.lock(1485);
    const window = (/** @type {Record<string, string>} */ env) => {
      startWatch({ ...w.c, env: { ...w.c.env, ...env } }, w.run, '/x/dispatch.mjs')(1485);
      return w.calls.at(-1);
    };
    assert.match(window({ RT_QUALITY_OFF: '1' }), / RT_QUALITY_OFF=1 /);
    assert.match(window({ [`${OLD_SWITCH_PREFIX}QUALITY_OFF`]: '1' }), / RT_QUALITY_OFF=1 /, 'by its old name too');
    assert.doesNotMatch(window({}), /QUALITY_OFF/);
    assert.doesNotMatch(window({ RT_QUALITY_OFF: '0' }), /QUALITY_OFF/);
  } finally {
    w.done();
  }
});
