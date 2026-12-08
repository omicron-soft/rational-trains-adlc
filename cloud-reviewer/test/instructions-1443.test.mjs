import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { CONCERNS, INSTRUCTIONS, instructionFile, loadInstructions, loadInstructionSet, namedInstructions, SETS } from '../../lib/instructions.mjs';
import { conductorCommand } from '../../train/dispatch.mjs';
import { productRoot, systemPrefix, systemRoot } from '../../lib/system-root.mjs';
import { notHeld } from '../../ci/test/fixtures/product.mjs';

const root = productRoot();
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const ALL = CONCERNS.map(instructionFile);
const missing = (text) => namedInstructions(text).filter((f) => !fs.existsSync(path.join(root, f)));

const READERS = {
  'CLAUDE.md': ALL,
  [`${systemPrefix()}skills/train-review/SKILL.md`]: ['reviews'],
  [`${systemPrefix()}skills/train-polish/SKILL.md`]: ['release', 'roadmap', 'trains'],
  [`${systemPrefix()}skills/train-groom/SKILL.md`]: ['trains', 'roadmap', 'release'],
  [`${systemPrefix()}skills/train-depot/SKILL.md`]: ['migrations', 'trains'],
  '.github/ISSUE_TEMPLATE/autopilot-train.md': ALL,
  '.github/ISSUE_TEMPLATE/ambulance-train.md': ALL,
  '.github/ISSUE_TEMPLATE/train-close-out.md': ['trains', 'reviews', 'release', 'migrations'],
};

test('namedInstructions reads a path written out and a relative link', () => {
  const text = [
    'Read [`reviews.md`](../../../rational-trains/instructions/reviews.md) first,',
    'then `rational-trains/instructions/trains.md` and rational-trains/instructions/trains.md again,',
    'and [the folder](rational-trains/instructions/), and rational-trains/instructions/nope.md#a-heading.',
    'Not docs/rational-trains-instructions.md, nor rational-trains/instructions/x.mdx.',
  ].join('\n');
  assert.deepEqual(namedInstructions(text), [`${INSTRUCTIONS}/reviews.md`, `${INSTRUCTIONS}/trains.md`, `${INSTRUCTIONS}/nope.md`]);
  assert.deepEqual(missing(text), [`${INSTRUCTIONS}/nope.md`]);
});

test("#1443 the conductor's start prompt names its instruction files", () => {
  const prompt = conductorCommand({ checkout: '/x', claude: 'claude', roles: { conductorModel: 'm', conductorEffort: 'high', subagentModel: 's', developerEffort: 'xhigh' } }, 9001, 'green').at(-1);
  assert.deepEqual(namedInstructions(prompt), [...SETS.conductor.reads]);
  assert.deepEqual(SETS.conductor.reads, ALL);
  assert.deepEqual(missing(prompt), []);
  assert.match(prompt, /The rules \(#1443\): CLAUDE\.md does not load them; before the first gate, read /);
  assert.ok(prompt.includes(`as origin/main has them (git show origin/main:${INSTRUCTIONS}/trains.md and so on), never from the checkout you start in`), prompt);
  assert.doesNotMatch(prompt, /'/, 'no apostrophe for the dry run to mangle');
});

test('#1443 every reader names the instruction files its role reads, and each one exists', () => {
  for (const [file, needs] of Object.entries(READERS).filter(([f]) => f !== 'CLAUDE.md' || !notHeld(f))) {
    const text = read(file);
    assert.deepEqual(missing(text), [], `${file} names a file that is not there`);
    const named = namedInstructions(text);
    for (const need of needs) {
      const want = need.includes('/') ? need : instructionFile(need);
      assert.ok(named.includes(want), `${file} does not name ${want}`);
    }
  }
  for (const dir of fs.readdirSync(path.join(systemRoot(), 'skills'))) {
    const skill = `${systemPrefix()}skills/${dir}/SKILL.md`;
    if (fs.existsSync(path.join(root, skill))) assert.deepEqual(missing(read(skill)), [], `${skill} names a file that is not there`);
  }
});

// protects: [1978-c237bb] a train rule leaking into an app-only start, or missing from a conductor's, in a product and in the system's own repository
test('#1443 an app-only start carries no train rule, a conductor start carries them all', () => {
  const app = loadInstructions(root).text;
  const conductor = loadInstructionSet(root, 'conductor').text;
  for (const rule of [
    '**Every train starts from a control issue**',
    '- **the gate before every car**',
    '**Every train ends with a close-out issue**',
    '| **2, the last by default** | Sonnet alone | only after round 1\'s fixes |',
    '**A car\'s release goes through the queue**',
    '**Milestones are the sprints',
    '**The full suite runs where the deployment runs it**',
    '**Applying is a separate, deliberate job**',
  ]) {
    assert.equal(app.includes(rule), false, `an app-only start carries ${rule}`);
    assert.ok(conductor.includes(rule), `a conductor's start lacks ${rule}`);
  }

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'instructions-1443-'));
  try {
    fs.writeFileSync(path.join(dir, 'CLAUDE.md'), '# x\n');
    fs.mkdirSync(path.join(dir, INSTRUCTIONS), { recursive: true });
    assert.throws(() => loadInstructionSet(dir, 'conductor'), { message: `the conductor set reads ${instructionFile('trains')}, which does not exist` });
    for (const f of ALL) fs.writeFileSync(path.join(dir, f), '# rules\n');
    assert.equal(loadInstructionSet(dir, 'conductor').files.length, 1 + ALL.length);
    fs.writeFileSync(path.join(dir, instructionFile('reviews')), '# rules\n@ladder.md\n');
    assert.throws(() => loadInstructionSet(dir, 'conductor'), /reviews\.md imports @ladder\.md: a file read on demand is read as written/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("#1443 an app-only start carries the product's always rules", { skip: notHeld('CLAUDE.md') }, () => {
  const app = loadInstructions(root).text;
  for (const rule of ['**Never apply a migration in auto mode.**', '**Merging a PR does not apply its migration. Nothing does**', '**Do every task in its own git worktree**']) assert.ok(app.includes(rule), rule);
});
