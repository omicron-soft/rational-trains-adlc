// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { conductorCommand, config } from '../../train/dispatch.mjs';
import { productRoot, systemPrefix } from '../../lib/system-root.mjs';

const root = productRoot();
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const section = (text, heading) => {
  const at = text.indexOf(`\n## ${heading}`);
  assert.ok(at >= 0, `no section "${heading}"`);
  const end = text.indexOf('\n## ', at + 1);
  return text.slice(at, end < 0 ? undefined : end);
};
const flat = (s) => s.replace(/\s+/g, ' ');

// protects: [2086-1774b3] the brief's sandbox rule, worded without the first product's names
test('#1534 the lane brief carries the sandbox rule, first', () => {
  const lanes = read('docs/designs/train-lanes.md');
  const brief = flat(section(lanes, '5. The lane brief'));
  const car = brief.indexOf('**the car:**');
  const rule = brief.indexOf('**the sandbox rule** (#1534, §4)');
  assert.ok(car >= 0 && rule > car, 'the sandbox rule right after the car');
  assert.ok(rule < brief.indexOf("**the car's settings:**"), 'and before everything else the brief carries');
  for (const words of ['`git fetch -q origin`, then `git worktree add -b <branch> <absolute path>/<prefix><car> origin/train/<Version>`', 'each run on its own (#2110), from the sandbox with no `cd`', '"never run any other mutating git command in the sandbox"', 'do not retry it in another shape: stop that path and report the refusal, its words quoted', '**Not** the old `cd <primary checkout> && git worktree add …` form: the harness refuses it', 'every refused command among them, with its words** (#1534)']) {
    assert.ok(brief.includes(words), `§5: "${words}"`);
  }

  const steps = flat(section(lanes, '4. What a lane does'));
  for (const words of ['**The sandbox rule** (#1534)', 'Interfere With Workloads', '`git fetch -q origin`, then `git worktree add -b feat/<issue>-<slug> <primary\'s parent>/<prefix><issue> origin/train/<Version>`', '**absolute path**', 'A relative `../<prefix><issue>` from the sandbox resolves to `.claude/worktrees/<prefix><issue>`', "changes directory to the shared checkout (…) before running git. Refusing to run it — a worktree-isolated agent's git operations must target its own worktree.", 'names git in a form too complex to verify that it stays inside the worktree', 'no `switch`, `checkout`, `reset`, `commit`, `branch`, `stash` or `worktree remove` there', '**A refused command is a stop, not a puzzle.**', '**nobody asks the owner** (#1251)', '**Why the lane keeps `isolation: "worktree"`**', '(train-dispatcher.md#a-permission-prompt-is-answered-no-1534)']) {
    assert.ok(steps.includes(words), `§4: "${words}"`);
  }
  const keeps = flat(section(lanes, '6. What the conductor keeps'));
  assert.match(keeps, /\*\*A lane's refused command\*\* \(#1534\)\..*re-route the car .*or block it.*\*\*Never the owner\*\*, and never a machine-wide setting/);
  assert.match(read('docs/designs/train-dispatcher.md'), /^### A permission prompt is answered No \(#1534\)$/m);
});

test('#1534 the start prompt, the instruction file and both templates carry the sandbox rule', () => {
  const c = config({ HOME: '/home/x', DISPATCH_CHECKOUT: '/repo/primary', DISPATCH_CLAUDE: '/home/x/.local/bin/claude' });
  const started = conductorCommand(c, 708, '🟢').at(-1);
  assert.match(started, /The sandbox rule \(#1534\): the brief of each lane makes its first act, run in its Agent sandbox with no cd to the primary checkout, git fetch -q origin && git worktree add -b <its branch> <the worktree of the car, as an absolute path beside the primary checkout> origin\/train\/<version>, and forbids every other mutating git command in the sandbox; a lane whose command is refused does not retry it in another shape and reports it to you, and you re-route or block the car, never asking the owner\./);
  assert.doesNotMatch(started, /'/);

  const trains = flat(read(`${systemPrefix()}instructions/trains.md`));
  for (const words of ['**The sandbox rule** (#1534)', '**no mutating git command in it** but its first act, from the sandbox with no `cd`', 'git worktree add -b <branch> <absolute path>/<prefix><car> origin/train/<Version>', '**not retried in another shape**', 'never asks the owner', 'answered **No** by the dispatcher, never Yes']) {
    assert.ok(trains.includes(words), `trains.md: "${words}"`);
  }

  for (const file of ['.github/ISSUE_TEMPLATE/autopilot-train.md', '.github/ISSUE_TEMPLATE/ambulance-train.md']) {
    const start = read(file).split('\n').find((l) => l.startsWith('- Start it with the Agent tool'));
    assert.ok(start, `${file}: the line that starts a lane`);
    assert.ok(start.includes("The brief carries **the sandbox rule**: the lane's first act, in its sandbox and with no `cd` to the primary checkout, is `git worktree add` of its car's worktree at an absolute path beside the primary checkout; no other mutating git command runs in the sandbox; a refused command is reported to the conductor, never retried in another shape and never put to the owner."), file);
    assert.ok(read(file).includes('except a permission prompt: that one it answers No, never Yes, by its one key and nothing typed after it.'), `${file}: the dispatcher's No`);
  }
});
