import assert from 'node:assert/strict';
import test from 'node:test';

import { six } from './uses.ts';

test('a .mjs reads a value from a .ts that imports a type', () => {
  assert.equal(six, 6);
});
