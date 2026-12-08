import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { describe } from '../../train/ambulance.mjs';

// protects: the Ambulance's plan line for a blocker, a tick or an unknown step saying another action than it runs
test("describe: a blocker made a car or dropped, a known issue ticked off, and a step of no known action by its key", () => {
  assert.equal(describe({ action: 'blocker-fix', item: { number: 12 } }, 99), 'fix: #12 (`blocks-trains`) becomes a car of #99');
  assert.equal(describe({ action: 'blocker-drop', item: { number: 13 }, text: 'not needed\nany more' }, 99), 'drop: #13 (`blocks-trains`) closed as not planned: "not needed any more"');
  assert.equal(describe({ action: 'tick', item: { key: 'K1', number: 14 }, note: 'fixed by #20' }, 99), 'tick: K1 off in #14 (fixed by #20)');
  assert.equal(describe({ action: 'drop', item: { key: 'K3', kind: 'known', number: 15 }, text: 'x' }, 99), 'drop: K3 (ticked off in #15): "x"');
  assert.deepEqual([describe({ action: 'wait', item: { key: 'K2' } }, 99), describe({ action: 'wait' }, 99)], ['wait: K2', 'wait: ']);
});
