import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { answerOf } from '../verify-findings.mjs';

const FENCE = '```';
const verdicts = (note) => JSON.stringify([{ id: 'R1C1', verdict: 'real', note }, { id: 'S2', verdict: 'false' }]);

// protects: a verdict whose note quotes a code fence leaves every finding of the car pending (#1626)
test('#1626 answerOf: a note that quotes a fence, with and without json, still gives the verdicts', () => {
  for (const quoted of [`${FENCE}json\n[1]\n${FENCE}`, `${FENCE}\nx\n${FENCE}`]) {
    const answer = `I read [R1C1] and S2.\n\n${FENCE}json\n${verdicts(`the lazy match stops at ${quoted}`)}\n${FENCE}\n\nDone.`;
    const got = answerOf(answer, ['R1C1', 'S2']);
    assert.equal(got.length, 2);
    assert.match(got[0], /^R1C1=real:the lazy match stops at ```/);
    assert.equal(got[1], 'S2=false');
  }
});

// protects: an unfenced answer whose note holds a fence inside its JSON string (#1626)
test('#1626 answerOf: an unfenced answer with a fence inside a JSON string gives the verdicts', () => {
  const answer = `Verdicts:\n${verdicts(`quotes ${FENCE}json\n{}\n${FENCE} here`)}`;
  assert.deepEqual(answerOf(answer, ['S2']), ['S2=false']);
});

// protects: an answer with no list fails and names both tries, never an empty verdict set (#1626)
test('#1626 answerOf: an answer that is not a list still fails, naming why', () => {
  assert.throws(() => answerOf(`${FENCE}json\n{"id":"S1"}\n${FENCE}`, ['S1']), /fenced block: not a list; its outermost \[ … \]: none/);
  assert.throws(() => answerOf('no verdicts [here', ['S1']), /fenced block: none; its outermost \[ … \]: none/);
  assert.throws(() => answerOf(`${FENCE}json\n[{"id":\n${FENCE} then [ oops ]`, ['S1']), /fenced block: .*JSON.*; its outermost \[ … \]: .*JSON/);
});
