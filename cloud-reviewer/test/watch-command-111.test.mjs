import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { LEAVE, watchSaid } from '../../train/arrival.mjs';
import { cronLine, placesOf } from '../../train/dispatch-cron.mjs';
import { systemPrefix, systemRoot } from '../../lib/system-root.mjs';
import { OLD_MACHINE_NAMES } from '../../lib/settings.mjs';

const RT = systemRoot();
const envWith = (extra = {}) => ({ ...Object.fromEntries(Object.entries(process.env).filter(([k]) => k !== 'RT_DEPLOYMENT')), ...extra });

test('#111, #163: the command to watch a train is built from its own deployment, pinned, its dispatcher worktree and its socket', () => {
  const of = (deployment, prefix) => watchSaid(placesOf({ env: {}, home: '/home/x', checkout: () => '/src/product', deployment }), 708, prefix);
  const first = of(null, 'rational-trains/');
  assert.equal(first.watch, 'RT_DEPLOYMENT= /src/rt-dispatcher/rational-trains/train/watch/train-watch 708');
  assert.equal(first.attach, 'tmux -L rt-trains attach -t train-708');
  const system = of('rational-trains', '');
  assert.equal(system.watch, 'RT_DEPLOYMENT=rational-trains /src/rt-dispatcher-rational-trains/train/watch/train-watch 708');
  assert.equal(system.attach, 'tmux -L rt-trains-rational-trains attach -t train-708');
  const standIn = of('stand-in', 'rational-trains/');
  assert.equal(standIn.watch, 'RT_DEPLOYMENT=stand-in /src/rt-dispatcher-stand-in/rational-trains/train/watch/train-watch 708');
  assert.equal(standIn.attach, 'tmux -L rt-trains-stand-in attach -t train-708');
  assert.equal(standIn.comment, `**To watch it** (it only reads): \`${standIn.watch}\`. To type into its conductor: \`${standIn.attach}\` (${LEAVE}).`);
  assert.equal(standIn.push, `Watch: ${standIn.watch}. Attach: ${standIn.attach} (${LEAVE}).`);
  assert.equal(watchSaid({ worktree: '/s/my dispatcher' }, 9, '').watch, "RT_DEPLOYMENT= '/s/my dispatcher/train/watch/train-watch' 9");
});

test('#111: watch-command.mjs prints the two lines, and refuses anything but a train number', () => {
  const run = (...args) => spawnSync(process.execPath, [path.join(RT, 'train/watch-command.mjs'), ...args], { encoding: 'utf8', env: envWith({ DISPATCH_WORKTREE: '/src/dispatcher', RT_DEPLOYMENT: 'stand-in' }) });
  const ok = run('121');
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(ok.stdout, `RT_DEPLOYMENT=stand-in ${path.join('/src/dispatcher', systemPrefix(), 'train/watch/train-watch')} 121\ntmux -L rt-trains-stand-in attach -t train-121   (${LEAVE})\n`);
  assert.equal(run('x').status, 64);
});

test("#111, #163: train-watch -l lists every deployment's train windows once, each with its own pinned command, cron's \\% undone, never a commented-out line's", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'watch-111-'));
  try {
    const bin = path.join(dir, 'bin');
    fs.mkdirSync(bin, { recursive: true });
    const cron = ['4-59/20 * * * * /s/rt-dispatcher/rational-trains/train/dispatch.sh --tick >> /l 2>&1  # #706 train dispatcher', "4-59/20 * * * * '/s/rt-dispatcher-rational-trains/train/dispatch.sh' --tick >> /l 2>&1  # #706 train dispatcher, deployment rational-trains", '# 4-59/20 * * * * /old/rt-dispatcher/rational-trains/train/dispatch.sh --tick >> /l 2>&1  # #706 train dispatcher', '4-59/20 * * * * /s/again/train/dispatch.sh --tick >> /l 2>&1  # #706 train dispatcher, deployment rational-trains', "4-59/20 * * * * '/s/it'\\''s here/rt-dispatcher-stand-in/rational-trains/train/dispatch.sh' --tick >> /l 2>&1  # #706 train dispatcher, deployment stand-in", cronLine(placesOf({ env: {}, home: '/home/x', checkout: () => '/s/100%/product', deployment: 'pct' })), '*/2 * * * * /x/reaper.py  # #611 browser reaper'];
    fs.writeFileSync(path.join(bin, 'crontab'), `#!/usr/bin/env bash\nprintf '%s\\n' ${cron.map((l) => JSON.stringify(l)).join(' ')}\n`, { mode: 0o755 });
    // The socket's old name for stand-in: a conductor an older dispatcher started there (#494).
    fs.writeFileSync(path.join(bin, 'tmux'), '#!/usr/bin/env bash\ncase "$2" in rt-trains) printf "train-2241\\nmove-1428\\n" ;; rt-trains-rational-trains) echo train-121 ;; rt-trains-stand-in) echo train-7 ;; ' + OLD_MACHINE_NAMES.socket + '-stand-in) echo train-6 ;; rt-trains-pct) echo train-5 ;; *) exit 1 ;; esac\n', { mode: 0o755 });
    const watch = () => spawnSync('bash', [path.join(RT, 'train/watch/train-watch'), '-l'], { encoding: 'utf8', timeout: 60_000, env: envWith({ HOME: dir, TERM: 'xterm', RT_DEPLOYMENT: 'stand-in' }) });
    const r = watch();
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(r.stdout.trim().split('\n'), [
      `the first deployment · train #2241: RT_DEPLOYMENT= /s/rt-dispatcher/rational-trains/train/watch/train-watch 2241   (to type into it: tmux -L rt-trains attach -t train-2241; ${LEAVE})`,
      `rational-trains · train #121: RT_DEPLOYMENT=rational-trains /s/rt-dispatcher-rational-trains/train/watch/train-watch 121   (to type into it: tmux -L rt-trains-rational-trains attach -t train-121; ${LEAVE})`,
      `stand-in · train #7: RT_DEPLOYMENT=stand-in /s/it\\'s\\ here/rt-dispatcher-stand-in/rational-trains/train/watch/train-watch 7   (to type into it: tmux -L rt-trains-stand-in attach -t train-7; ${LEAVE})`,
      `stand-in · train #6: RT_DEPLOYMENT=stand-in /s/it\\'s\\ here/rt-dispatcher-stand-in/rational-trains/train/watch/train-watch 6   (to type into it: tmux -L ${OLD_MACHINE_NAMES.socket}-stand-in attach -t train-6; ${LEAVE})`,
      `pct · train #5: RT_DEPLOYMENT=pct ${path.join('/s/100%/rt-dispatcher-pct', systemPrefix(), 'train/watch/train-watch')} 5   (to type into it: tmux -L rt-trains-pct attach -t train-5; ${LEAVE})`,
    ]);
    fs.writeFileSync(path.join(bin, 'tmux'), '#!/usr/bin/env bash\nexit 1\n', { mode: 0o755 });
    assert.equal(watch().stdout, 'no train windows are open\n');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
