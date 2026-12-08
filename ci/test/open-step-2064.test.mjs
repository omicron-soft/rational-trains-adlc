import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { allViews } from '../../train/ops/core/model.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const fixture = JSON.parse(fs.readFileSync(path.join(here, 'fixtures/ops/raw.json'), 'utf8'));

const manualOf = (open) => {
  const raw = structuredClone(fixture);
  const base = raw.calls.status.data.status.trains.find((t) => t.train === 9104);
  Object.assign(raw.calls.status.data.status, { trains: [{ ...base, train: 9102, state: 'closed', version: '0.9.2', manual: { state: 'open', open, done: [], unread: [] } }], waiting: [], dispatch: [] });
  for (const name of ['board', 'depot']) raw.calls[name] = { ok: false, error: 'not read in this test' };
  return allViews(raw).line.manual;
};

// protects: openStep's split keeps each open step's id, issue and words as before, a missing id or text included
test('an open manual step: its issue from its id, else its train, and its words without the id and the quotes', () => {
  assert.deepEqual(
    manualOf([
      { what: '9112:7.1 "Device check on a clean machine"', step_id: '9112:7.1' },
      { what: 'a step said plainly', step_id: 'x:1' },
      { what: null, step_id: null },
    ]),
    [
      { train: 9102, id: '9112:7.1', issue: 9112, md: 'Device check on a clean machine' },
      { train: 9102, id: 'x:1', issue: 9102, md: 'a step said plainly' },
      { train: 9102, id: null, issue: 9102, md: '' },
    ],
  );
});
