import assert from 'node:assert/strict';
import test from 'node:test';

import { double } from '../../lib/grade.mjs';

test('doubles', () => {
  assert.equal(double(2), 4);
});
