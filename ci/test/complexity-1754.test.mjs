import assert from 'node:assert/strict';
import test from 'node:test';

import { complexityMetrics, MEASURED, measuresOf, withDeadline } from '../static/eslint.mjs';

const RULES = Object.keys(MEASURED);
const cyc = (n, name = `Function 'f${n}'`) => ({ ruleId: 'complexity', message: `${name} has a complexity of ${n}. Maximum allowed is 0.` });
const cog = (n) => ({ ruleId: 'sonarjs/cognitive-complexity', message: `Refactor this function to reduce its Cognitive Complexity from ${n} to the 0 allowed.` });

// Three files: a.js with functions of 1, 2 and 10 (one suppressed by a disable comment), b.js with 4 and 3, c.js none.
const RESULTS = [
  { filePath: '/app/src/a.js', messages: [cyc(1, 'Arrow function'), cyc(2), cog(3), { ruleId: 'no-unused-vars', message: 'x' }, { ruleId: null, message: 'Unused eslint-disable directive' }], suppressedMessages: [cyc(10, "Method 'm'"), cog(20)] },
  { filePath: '/app/src/b.js', messages: [cyc(4), cyc(3), cog(1)] },
  { filePath: '/app/src/c.js', messages: [] },
];
const FILES = RESULTS.map((r) => r.filePath);

test('#1754 the distribution over a fixture with known complexities: max, mean, p90 and the module figures exact', () => {
  const m = complexityMetrics(FILES, measuresOf(RESULTS, RULES));
  assert.deepEqual(m, {
    // Functions 1, 2, 3, 4, 10: mean 4, p90 = 4 + 0.6 * 6 = 7.6.
    'complexity-max': 10,
    'complexity-mean': 4,
    'complexity-p90': 7.6,
    // 3, 20, 1 and two unreported 0s: 0, 0, 1, 3, 20: mean 4.8, p90 = 3 + 0.6 * 17 = 13.2.
    'cognitive-max': 20,
    'cognitive-mean': 4.8,
    'cognitive-p90': 13.2,
    // a.js 13, b.js 7, c.js 0.
    'module-complexity-max': 13,
    'module-complexity-mean': 6.67,
    'functions-measured': 5,
  });
  for (const value of Object.values(m)) assert.equal(typeof value, 'number', 'numbers only: no path, no message');
});

test('#1754 an unmeasured rule gives no figure, never a zero', () => {
  const m = complexityMetrics(FILES, measuresOf(RESULTS, ['complexity']));
  assert.deepEqual(Object.keys(m), ['complexity-max', 'complexity-mean', 'complexity-p90', 'module-complexity-max', 'module-complexity-mean', 'functions-measured']);
  assert.deepEqual(complexityMetrics(FILES, measuresOf(RESULTS, ['sonarjs/cognitive-complexity'])), {});
});

test('#1754 a message with no number throws, naming the rule only', () => {
  const secret = 'Function has a complexity of many';
  assert.throws(() => measuresOf([{ filePath: '/a.js', messages: [{ ruleId: 'complexity', message: secret }] }], RULES), (error) => !error.message.includes(secret) && /complexity/.test(error.message));
});

test('#1754 the second pass past its deadline gives null', async () => {
  assert.equal(await withDeadline(new Promise(() => {}), 5), null);
  assert.equal(await withDeadline(Promise.resolve(7), 1000), 7);
  await assert.rejects(withDeadline(Promise.reject(new Error('broke')), 1000), /broke/);
});
