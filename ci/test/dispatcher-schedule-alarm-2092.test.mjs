// protects: [2092-3b30ac] [2092-112ca5] the merged schedule alarm requirements of car #2092
import '../../lib/test-names.mjs';
import { mock, test } from 'node:test';
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { syncBuiltinESMExports } from 'node:module';

import { tagOf } from '../../train/dispatch-cron.mjs';
import { healthOf, machineReads } from '../../train/status/health-view.mjs';
import { watch } from '../../train/watchdog.mjs';

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-schedule-alarm-2092-'));
  const primary = path.join(dir, 'primary');
  const script = path.join(dir, 'dispatcher worktree/rational-trains/train/dispatch.sh');
  const other = path.join(dir, 'other/rational-trains/train/dispatch.sh');
  const state = path.join(dir, 'state');
  fs.mkdirSync(state);
  fs.mkdirSync(primary);
  let schedule = `4-59/20 * * * * '${script}' --tick >> /dev/null 2>&1  ${tagOf('shop')}\n4-59/20 * * * * '${other}' --tick >> /dev/null 2>&1  ${tagOf('other')}\n`;
  let unread = false;
  const pushes = [];
  const comments = [];
  const originalEnv = { ...process.env };
  Object.assign(process.env, { RT_DEPLOYMENT: 'shop', RT_PRODUCT_ROOT: primary, DISPATCH_CRONTAB: 'crontab', WATCHDOG_NOTIFY_CMD: 'fixture-notify' });
  const external = (command, args, opts = {}) => {
    let status = 0, stdout = '', stderr = '';
    if (command === 'crontab') {
      assert.deepEqual(args, ['-l'], 'the watchdog and health only read the schedule');
      if (unread) { status = 1; stderr = 'fixture: schedule permission denied'; }
      else stdout = schedule;
    } else if (command === 'sh') pushes.push({ text: String(opts.input), severity: opts.env.RT_NOTICE_SEVERITY });
    else if (command === 'gh') comments.push(args);
    else if (command === 'git') { status = 128; stderr = 'not a git repository'; }
    else assert.fail(`unexpected external command: ${command}`);
    return { status, stdout, stderr, error: undefined, signal: null, pid: 1, output: [null, stdout, stderr] };
  };
  const patches = [
    mock.method(childProcess, 'spawnSync', external),
    mock.method(childProcess, 'execFileSync', (command, args, opts = {}) => {
      const r = external(command, args, opts);
      if (r.status !== 0) throw Object.assign(new Error(r.stderr), r);
      return opts.encoding ? r.stdout : Buffer.from(r.stdout);
    }),
  ];
  syncBuiltinESMExports();
  t.after(() => {
    for (const patch of patches.reverse()) patch.mock.restore();
    syncBuiltinESMExports();
    for (const name of Object.keys(process.env)) if (!(name in originalEnv)) delete process.env[name];
    Object.assign(process.env, originalEnv);
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const present = () => {
    fs.mkdirSync(path.dirname(script), { recursive: true });
    fs.writeFileSync(script, '#!/bin/sh\n');
  };
  return { dir, primary, state, script, pushes, comments, present, remove: () => fs.rmSync(script, { force: true }), noLine: () => { schedule = schedule.split('\n').filter((l) => !l.includes(tagOf('shop'))).join('\n'); }, unread: () => { unread = true; } };
}

const off = { from: 'fixture', why: 'not read in this test' };
const base = { now: new Date('2026-12-05T12:00:00Z'), clock: null, versions: off, lastTick: null, journal: off, lastGood: null, reviewers: off, costs: off, nightly: off, usage: off, trains: off, newest: off, probes: off, rides: off, reserves: null, repo: null };

test('[2092-3b30ac] health reports a red dispatcher_schedule only for its own missing scheduled script, and an unread schedule stays unknown', { skip: os.platform() !== 'linux' && 'Linux crontab fixture' }, (t) => {
  const f = fixture(t);
  const read = () => healthOf({ ...base, ...machineReads({
    stateDir: () => f.state, beatDir: () => f.state, log: () => path.join(f.dir, 'dispatch.log'), home: process.env.HOME,
    settings: () => ({ get: (name) => ({ gcpProject: 'none', deployment: 'shop', busyPushAfter: 3 }[name]) }),
  }) });
  const red = read();
  const mark = red.checked.find((s) => s.signal === 'dispatcher_schedule');
  assert.ok(mark, 'the health tool checks the scheduled script as its own signal');
  assert.equal(mark.ok, false);
  assert.equal(mark.revision, 1);
  const finding = red.findings.find((s) => s.signal === 'dispatcher_schedule');
  assert.equal(finding.severity, 'red');
  assert.ok(finding.what.includes(f.script));
  assert.match(finding.what, /every tick fails/);
  assert.match(finding.what, /dispatch\.sh --install/);
  assert.match(finding.what, /manual mode/);
  f.present();
  const quiet = read();
  assert.equal(quiet.checked.find((s) => s.signal === 'dispatcher_schedule').ok, true, 'another deployment’s missing path does not make this one red');
  assert.equal(quiet.findings.filter((s) => s.signal === 'dispatcher_schedule').length, 0);
  f.noLine();
  assert.equal(read().findings.filter((s) => s.signal === 'dispatcher_schedule').length, 0, 'no tagged line is quiet here');
  f.unread();
  const unknown = read().checked.find((s) => s.signal === 'dispatcher_schedule');
  assert.equal(unknown.ok, null);
  assert.match(unknown.why, /permission denied/);
});

test('[2092-112ca5] a watchdog with no running train pushes once for a gone scheduled script and rearms only after recovery', { skip: os.platform() !== 'linux' && 'Linux crontab fixture' }, (t) => {
  const f = fixture(t);
  const run = () => watch({ dir: f.state, clock: null });
  run();
  assert.equal(f.pushes.length, 1, 'a broken schedule alarms even when no train heartbeat exists');
  assert.equal(f.pushes[0].severity, 'action');
  assert.ok(f.pushes[0].text.includes(f.script));
  assert.match(f.pushes[0].text, /dispatch\.sh --install/);
  assert.ok(fs.existsSync(path.join(f.state, 'dispatcher-schedule.json')), 'deduplication survives the installed watchdog process');
  run();
  assert.equal(f.pushes.length, 1, 'the same absent path does not notify twice');
  f.present();
  run();
  assert.equal(f.pushes.length, 1, 'recovery rearms without an alarm');
  f.remove();
  run();
  assert.equal(f.pushes.length, 2, 'the next loss alarms once again');
  run();
  assert.equal(f.pushes.length, 2);
  assert.deepEqual(f.comments, [], 'there is no train issue to comment on');
});
