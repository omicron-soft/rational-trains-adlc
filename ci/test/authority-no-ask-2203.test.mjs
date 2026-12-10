import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { conductorCommand } from '../../train/dispatch.mjs';
import { productRoot } from '../../lib/system-root.mjs';

const read = (/** @type {string} */ f) => fs.readFileSync(path.join(productRoot(), f), 'utf8');
const TEMPLATES = ['.github/ISSUE_TEMPLATE/autopilot-train.md', 'train/setup/templates/autopilot-train.md'];

test('[2203-91fd94] both templates carry the three Authority sentences and stay byte-identical', () => {
  const [a, b] = TEMPLATES.map(read);
  assert.equal(a, b);
  const authority = a.slice(a.indexOf('\n## Authority'), a.indexOf('\n## The gate before every car'));
  const fork = authority.indexOf('- **At any fork, take the recommended option.**');
  const lines = [
    "- **A fix car is inside this Authority, never a question** (omicron-soft/rational-trains#2203): a fix car for a defect the train's own work found (a review's verified P1 or P2, the close-out's triage, the mobile sweep, a gate or a check a car broke) is filed, linked as a sub-issue with its row in the plan, and run through the gate and the queue.",
    "- **Widening a car's scope within its issue's goal is inside it too**, to make its Done-when true; a change of the goal is a question.",
    "- **A question this Authority answers is never sent to the owner**: the choice is written in the car's comment here, as at any fork.",
  ];
  for (const line of lines) assert.ok(authority.indexOf(`\n${line}\n`) > fork && fork > 0, line);
});

test('[2203-3d313c] the rendered conductor start prompt carries the line', () => {
  const roles = { conductorModel: 'm', conductorEffort: 'medium', subagentModel: 's', developerEffort: 'high' };
  for (const light of ['🟢', '🚑']) {
    const started = conductorCommand({ checkout: '/x', claude: 'claude', roles }, 4242, light).at(-1);
    assert.match(started, /The Authority \(#2203\): a question the Authority of #4242 answers is not a question, so never send it to the owner: a fix car for a defect the train found .* is filed, linked as a sub-issue with its row and run through the gate and the queue, and a car widened within the goal of its issue to make its Done-when true goes on too; write the choice in the comment of the car on #4242 and keep going\./);
    assert.ok(started.indexOf('The mode (#2193)') < started.indexOf('The Authority (#2203)'));
    assert.doesNotMatch(started, /'/, 'no apostrophe for the dry run to mangle');
  }
});
