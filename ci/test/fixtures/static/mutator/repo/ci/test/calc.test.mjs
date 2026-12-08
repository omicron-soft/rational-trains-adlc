import assert from 'node:assert/strict';
import test from 'node:test';

import { add, isPositive } from '../../lib/calc.mjs';

test('adds', () => {
  assert.equal(add(2, 3), 5);
});

test('a positive number, never zero checked', () => {
  assert.equal(isPositive(5), true);
  assert.equal(isPositive(1), true);
  assert.equal(isPositive(-1), false);
});
