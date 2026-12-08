import assert from 'node:assert/strict';
import test from 'node:test';

import { twice } from '../../lib/tools.mjs';

const real = (process.env.RT_TEST_REAL_TOOLS ?? '').split(',').includes('pnpm');

test('twice, where the lane names its real tools', { skip: !real && 'RT_TEST_REAL_TOOLS does not name pnpm' }, () => {
  assert.equal(twice(2), 4);
});
