// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { ingestSteps } from '../../train/render.mjs';
import { tailCheck, tailItems } from '../../train/manual-tail.mjs';

const NOW = '2026-11-10T12:00:00.000Z';
const said = (text) => tailCheck(text).map((i) => `${i.level} ${i.text}`);

// protects: C2, a command's environment continued onto the next line with a backslash is still a command's environment
test('#972 C2: a shell line continuation keeps the command after its environment', () => {
  assert.deepEqual(said('RT_RAILGUN_BASELINE_REPO=a/b \\\nnode quality/railgun-check.mjs'), []);
  assert.deepEqual(said('```\nRT_RAILGUN_BASELINE_REPO=a/b \\\r\n  node quality/railgun-check.mjs\n```'), []);
});

// protects: L1, a name a car of the same train adds is a ⚠️ with the nearest known name, so the make-up stays ready
test('#972 L1: an unknown name is a warning, never an error', () => {
  const [item] = tailCheck('after the release: set RT_FOO_KEY_FILE in ~/.config/rt-train/dispatch.env');
  assert.equal(item.level, 'warn');
  assert.match(item.text, /^RT_FOO_KEY_FILE: no tool reads it yet .* \(the nearest known one is RT_[A-Z0-9_]+\), or one a car of this train adds\?$/);
  assert.equal(tailItems({ manual: 'RT_NOPE_THING=1 node x.mjs' }).some((i) => i.level === 'error'), false);
});

// protects: L2, a key taken out of a file or only named beside one is never read as put there
test('#972 L2: a removal or a mention beside a file is at most a warning', () => {
  for (const text of ['after the release: take RT_RAILGUN_BASELINE_REPO out of rational-trains.env', 'remove RT_DEPLOYMENT from ~/.config/rt-train/dispatch.env']) {
    const items = tailCheck(text);
    assert.deepEqual(items.map((i) => i.level), ['warn'], text);
    assert.match(items[0].text, /is named beside .* with no NAME=value and no add, put or set/);
  }
  assert.deepEqual(said('the lane reads RT_TEST_WORKERS from its brief, never rational-trains.env'), []);
  assert.deepEqual(said('RT_GCP_PROJECT is read from rational-trains.env'), [], 'a mention in its own file');
  assert.equal(tailCheck('set RT_DEPLOYMENT in ~/.config/rt-train/dispatch.env')[0].level, 'error', 'put wording still counts');
  assert.equal(tailCheck('put RT_RAILGUN_BASELINE_REPO into rational-trains.env')[0].level, 'error');
});

const closeOut = (box) => ['- [ ] **7. The owner\'s steps between trains**: every machine-wide change.', `  - [ ] ${box}`, '- [ ] **8. Next.**'].join('\n');

// protects: C3, an open step edited on the close-out is recorded with its new words, which the make-up then lints
test('#972 C3: an ingested step edited on the close-out is recorded again, once', () => {
  const first = ingestSteps({ train: 841, closeOut: 906, body: closeOut('Add RT_DATASET=x to rational-trains.product.conf'), steps: [], now: NOW });
  assert.equal(tailItems({ steps: first.steps })[0].level, 'error');
  const body = first.body.replace('rational-trains.product.conf', 'rational-trains.env').replace(/\n.*tail-check -->/, '');
  const edited = ingestSteps({ train: 841, closeOut: 906, body, steps: first.steps, now: NOW });
  assert.equal(edited.rows.manual_steps.length, 1);
  assert.equal(edited.rows.manual_steps[0].title, 'Add RT_DATASET=x to rational-trains.env');
  assert.deepEqual(tailItems({ steps: edited.steps }).map((i) => i.level), ['ok']);
  assert.equal(ingestSteps({ train: 841, closeOut: 906, body: edited.body, steps: edited.steps, now: NOW }).rows.manual_steps.length, 0, 'unchanged: no row');
});
