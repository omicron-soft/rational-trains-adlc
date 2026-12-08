// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { cronLine } from '../../train/dispatch-cron.mjs';
import { reapStep } from '../../train/reap-step.mjs';
import { productRoot, systemPrefix } from '../../lib/system-root.mjs';
import { cliEnv, REAPER, world } from './fixtures/reaper-world.mjs';

const DEPLOYMENT = 'shop';
const onMac = process.platform === 'darwin' && 'the schedule is a LaunchAgent there, not a crontab line';

/** A named deployment's world: its dispatcher's worktree as dispatch.sh --install names it, beside the primary checkout. */
function shop() {
  const w = world();
  const wt = path.join(w.solution, `rt-dispatcher-${DEPLOYMENT}`);
  w.git(w.primary, 'worktree', 'add', '-q', '--detach', wt, 'main');
  w.sandbox('2110a0b1c2');
  const crontab = path.join(w.top, 'crontab');
  /** @param {string[]} lines */
  const schedule = (lines) => fs.writeFileSync(crontab, `#!/bin/sh\ncat <<'EOF'\n0 5 * * * echo unrelated\n${lines.join('\n')}\nEOF\n`, { mode: 0o755 });
  const own = cronLine({ worktree: wt, cronLog: '/dev/null', deployment: DEPLOYMENT });
  /** @param {string} hours @param {string[]} [args] */
  const dry = (hours, args = []) => {
    const env = { ...cliEnv(w, { RT_WORKTREE_REAP_HOURS: hours, RT_DISK_FLOOR_GB: '0', RT_DEPLOYMENT: DEPLOYMENT, DISPATCH_CRONTAB: crontab }) };
    delete env.DISPATCH_WORKTREE;
    const r = spawnSync(process.execPath, [REAPER, ...args, '--checkout', w.primary], { env, encoding: 'utf8', timeout: 90_000 });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    return r.stdout.trim().split('\n');
  };
  return { w, wt, own, schedule, dry };
}

// protects: [2110-b6dc3a] a dry run that says nothing of who removes the worktrees, so a close-out ran --apply by hand
test('[2110-b6dc3a] hours above 0 and the deployment\'s schedule there: the last line names the tick and its kick at rt-dispatcher-<name>', { skip: onMac }, () => {
  const s = shop();
  try {
    s.schedule([s.own]);
    const lines = s.dry('24');
    assert.equal(lines.at(-1), `removal: the dispatcher's tick removes them (RT_WORKTREE_REAP_HOURS=24); kick it with ${s.wt}/${systemPrefix()}train/dispatch.sh --kick`);
    assert.match(lines.at(-2) ?? '', /^worktrees: 1 removable, .*\(a dry run at 24 h; /, 'the summary stays, just above');
  } finally {
    s.w.done();
  }
});

// protects: [2110-b6dc3a] the setting at its default 0, where the summary said "off" and named no one to turn removal on
test('[2110-b6dc3a] hours at 0: the last line says nothing removes them, and the owner\'s one setting line', { skip: onMac }, () => {
  const s = shop();
  try {
    s.schedule([s.own]);
    for (const args of [[], ['--no-inventory']]) {
      const lines = s.dry('0', args);
      assert.match(lines.at(-1) ?? '', /^removal: off \(RT_WORKTREE_REAP_HOURS=0\): nothing removes them; the owner turns it on with RT_WORKTREE_REAP_HOURS=24 in \S*rational-trains[^\s]*\.env$/);
      assert.match(lines.at(-2) ?? '', /^worktrees: 1 removable, .*\(off: a dry run at 24 h; /, 'the summary stays, just above');
    }
  } finally {
    s.w.done();
  }
});

// protects: [2110-b6dc3a] a machine with no dispatcher's schedule, where no tick ever removes and nobody is told
test('[2110-b6dc3a] no schedule line on the machine: the last line names the owner\'s --apply at rt-dispatcher-<name>', { skip: onMac }, () => {
  const s = shop();
  try {
    s.schedule([]);
    const lines = s.dry('24');
    assert.equal(lines.at(-1), `removal: no dispatcher's schedule on this machine, so no tick removes them; the owner runs node ${s.wt}/${systemPrefix()}train/worktree-reaper.mjs --apply by hand`);
  } finally {
    s.w.done();
  }
});

// protects: [2110-b6dc3a] the tick's reapStep reading the new removal: line as the reaper's failure
test('[2110-b6dc3a] the tick reads the summary above the removal: line; a timeout and a failure are still said', () => {
  const w = world();
  try {
    w.sandbox('2110d3e4f5');
    const env = { ...cliEnv(w, { RT_WORKTREE_REAP_HOURS: '0', RT_DISK_FLOOR_GB: '0', RT_DEPLOYMENT: '' }) };
    const c = { worktree: productRoot(), checkout: w.primary, env };
    /** @type {Parameters<typeof reapStep>[1]} */
    const real = (cmd, args, opts) => {
      const r = spawnSync(cmd, args, { env, encoding: 'utf8', timeout: opts.timeout });
      return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '', error: r.error ? String(r.error.message) : null };
    };
    assert.match(String(reapStep(c, real, { dry: false })), /^worktrees: 1 removable, 2 kept: .*\(off: a dry run at 24 h; /, 'a default-settings tick against the reaper as it prints');

    const summary = "worktrees: 1 removable, 2 kept: 1 the dispatcher's worktree, 1 the primary checkout (off: a dry run at 24 h; worktrees 16 kB, 31 GB free)";
    const said = (/** @type {string} */ stdout) => reapStep(c, () => ({ status: 0, stdout, stderr: '', error: null }), { dry: false });
    assert.equal(said(`${summary}\nremoval: off (RT_WORKTREE_REAP_HOURS=0): nothing removes them; the owner turns it on with RT_WORKTREE_REAP_HOURS=24 in /x/rational-trains.env\n`), summary);
    assert.equal(said(`${summary}\nremoval: the dispatcher's tick removes them (RT_WORKTREE_REAP_HOURS=24); kick it with /x/rt-dispatcher/train/dispatch.sh --kick\n`), summary);
    const warning = 'disk warning: 10 GB free after this run, under the 50 GB floor (RT_DISK_FLOOR_GB): the gate holds every car start until there is room';
    assert.equal(said(`${warning}\n${summary}\nremoval: no dispatcher's schedule on this machine, so no tick removes them; the owner runs node /x/train/worktree-reaper.mjs --apply by hand\n`), `${summary}; ${warning}`);

    assert.equal(reapStep(c, () => ({ status: null, stdout: '', stderr: '', error: 'spawnSync node ETIMEDOUT' }), { dry: false }), 'worktree reaper timed out after 120 s');
    assert.match(String(reapStep(c, () => ({ status: 1, stdout: '', stderr: 'Error: boom\n', error: null }), { dry: false })), /^worktree reaper failed \(/);
    assert.match(String(said('removal: off (RT_WORKTREE_REAP_HOURS=0): nothing removes them\n')), /^worktree reaper failed \(/, 'a removal: line with no summary is no summary');
  } finally {
    w.done();
  }
});
