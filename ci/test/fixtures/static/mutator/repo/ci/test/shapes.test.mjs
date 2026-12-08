import assert from 'node:assert/strict';
import test from 'node:test';

import { area } from './helpers/measure.mjs';

test('an area', () => {
  assert.equal(area(2, 3), 6);
});
