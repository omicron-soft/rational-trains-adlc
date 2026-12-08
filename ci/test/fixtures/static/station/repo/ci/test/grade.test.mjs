import assert from 'node:assert/strict';
import test from 'node:test';

import { isPositive } from '../../lib/grade.mjs';

test('a positive number, never zero checked', () => {
  assert.equal(isPositive(5), true);
  assert.equal(isPositive(-1), false);
});
