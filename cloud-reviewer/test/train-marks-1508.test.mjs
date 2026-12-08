// @ts-check
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { manualOf } from '../../quality/project-fields.mjs';
import { doneText, markTable } from '../../quality/train-marks.mjs';

const step = (stepId, status, why = null) => ({ stepId, train: 1447, status, issue: 1447, ordinal: null, title: `title of ${stepId}`, why, blocks: null, owner: 'Owner', ts: null, recordedAt: '2026-10-23T12:00:00.000Z', source: 'manual-step' });

const J1447 = [
  step('1447:m1', 'done'),
  step('1447:m2', 'done'),
  step('1447:m3', 'dropped', 'duplicate of 1447:m1, added by mistake'),
  step('1447:m4', 'dropped', 'duplicate of 1447:m2, added by mistake'),
];

const base = { body: '**Manual:** prose', cars: [], migrations: [], functions: [], recorded: true, state: 'arrived' };

test('#1508 a dropped step is shown as dropped with its reason, never as done, and the mark is unchanged', () => {
  const reading = manualOf({ ...base, steps: J1447 });
  assert.equal(reading.manual, false, 'every step done or dropped: no mark');
  assert.deepEqual(reading.open, []);
  assert.deepEqual(reading.done.map(doneText), [
    'manual step 1447:m1 "title of 1447:m1"',
    'manual step 1447:m2 "title of 1447:m2"',
    'manual step 1447:m3 dropped: duplicate of 1447:m1, added by mistake',
    'manual step 1447:m4 dropped: duplicate of 1447:m2, added by mistake',
  ]);
  assert.equal(doneText({ rule: 'step', what: 'x', step: step('1447:m9', 'dropped') }), 'manual step 1447:m9 dropped', 'no reason: just dropped');

  const name = 'Three Levels v0.5.28';
  const table = markTable([{ train: 1447, old: name, name, ingested: null, ...reading }]);
  const doneCell = table.split('\n')[2].split(' | ')[3];
  assert.match(doneCell, /1447:m3 dropped: duplicate of 1447:m1/);
  assert.doesNotMatch(doneCell, /1447:m3 "/, 'never the plain done form');

  const open = manualOf({ ...base, steps: [...J1447.slice(1), step('1447:m1', 'open')] });
  assert.equal(open.manual, true);
  assert.deepEqual(open.open.map((o) => o.step.stepId), ['1447:m1']);
});
