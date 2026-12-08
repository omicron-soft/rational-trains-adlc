import { test } from 'node:test';
import assert from 'node:assert/strict';

import { trailersOf } from '../../train/locked-tests.mjs';

const CLAUDE = 'claude-code:5e6d5c4b-1111-4222-8333-944455551804/c3d4e5';
const CODEX = 'codex:0f1e2d3c-4b5a-4968-8776-655443321804';

/** @param {string} body */
function read(body) {
  /** @type {string[][]} */
  const calls = [];
  const got = trailersOf((args) => (calls.push(args), body), 'abc1804');
  return { got, calls };
}

// protects: a rerun's lock row naming the wrong author, model or harness from its commit's trailers (#1797)
test("trailersOf reads the commit's own message and names the author, its model and its harness", () => {
  const { got, calls } = read(`test(#1804): the lock\n\nLocked-Test-Author: ${CLAUDE}\nLocked-Test-Model: claude-sonnet-5-5\n`);
  assert.deepEqual(calls, [['log', '-1', '--format=%B', 'abc1804']]);
  assert.deepEqual(got, { author: CLAUDE, model: 'claude-sonnet-5-5', harness: 'claude-code' });
  assert.deepEqual(read(`Locked-Test-Author: ${CODEX}\nLocked-Test-Model: gpt-6.1-sol`).got, { author: CODEX, model: 'gpt-6.1-sol', harness: 'codex' });
});

// protects: a missing, malformed or repeated trailer read as an author, a model or a harness it does not name
test('trailersOf reads a missing or malformed trailer as unknown or null, and a repeated one by its first line', () => {
  for (const [body, want] of [
    ['test(#1804): the lock\n', { author: 'unknown', model: null, harness: null }],
    [`Locked-Test-Author: ${CODEX}\n`, { author: CODEX, model: null, harness: 'codex' }],
    [`Locked-Test-Author: ${CODEX}\nLocked-Test-Model: unknown\n`, { author: CODEX, model: null, harness: 'codex' }],
    ['Locked-Test-Author: command:9a8b7c6d-1804\nLocked-Test-Model: gpt-6.1-sol\n', { author: 'command:9a8b7c6d-1804', model: 'gpt-6.1-sol', harness: null }],
    [`Locked-Test-Author: two words\nLocked-Test-Model: \n`, { author: 'unknown', model: null, harness: null }],
    [`  Locked-Test-Author: ${CODEX}\nLocked-Test-Model:gpt-6.1-sol\n`, { author: 'unknown', model: null, harness: null }],
    [`Locked-Test-Author: x${CODEX}\n`, { author: `x${CODEX}`, model: null, harness: null }],
    [`Locked-Test-Author: ${CLAUDE}\nLocked-Test-Author: ${CODEX}\nLocked-Test-Model: claude-sonnet-5-5\nLocked-Test-Model: gpt-6.1-sol\n`, { author: CLAUDE, model: 'claude-sonnet-5-5', harness: 'claude-code' }],
  ]) {
    assert.deepEqual(read(body).got, want, body);
  }
});
