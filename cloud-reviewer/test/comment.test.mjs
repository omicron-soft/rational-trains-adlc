import test from 'node:test';
import assert from 'node:assert/strict';
import { renderComment, inlineCode, codeBlock } from '../lib/comment.mjs';

const result = (over = {}) => ({
  gate: 'FAIL (1 critical finding)',
  fileReads: 9,
  changedRead: 3,
  diffFiles: 4,
  unreadChanged: ['apps/web/src/a.js'],
  kept: [],
  dropped: [],
  seconds: 120,
  costUsd: 1.2,
  ...over,
});

test("the model's text reaches the comment only as code", () => {
  const hostile = 'ping @andrei ![x](https://evil.example/p.png) <img src=x> </details> [click](https://evil.example)';
  const body = renderComment(
    result({
      kept: [{ severity: 'P1', title: `title @someone \`x\``, where: 'a.js:3', verdict: 'kept', text: `${hostile}\n~~~\nstill inside\n~~~~~` }],
      dropped: [{ severity: 'P2', title: '<b>bold</b> @team', verdict: 'dropped: file not found' }],
      sideNotes: `## Needs a test\n${hostile}`,
    }),
  );
  const outside = body
    .replace(/^(~{3,})text\n[\s\S]*?\n\1$/gm, '')
    .replace(/(`+) [\s\S]*? \1/g, '');
  assert.doesNotMatch(outside, /@|!\[|<img|evil\.example|<b>/);
  assert.equal(outside.match(/<details>/g).length, outside.match(/<\/details>/g).length);
  assert.match(body, /^~{6}text\n/m);
});

test('a delimiter is always longer than any run inside it', () => {
  assert.equal(inlineCode('a `b` c ``d``'), '``` a `b` c ``d`` ```');
  assert.equal(inlineCode('line one\nline two'), '` line one line two `');
  assert.equal(codeBlock('x ~~~~ y', 100), '~~~~~text\nx ~~~~ y\n~~~~~');
});

test('a review with many long findings stays under the comment limit', () => {
  const kept = Array.from({ length: 40 }, (_, i) => ({ severity: 'P2', title: `t${i}`, where: 'a.js:1', verdict: 'kept', text: 'x'.repeat(20000) }));
  const dropped = Array.from({ length: 300 }, (_, i) => ({ severity: 'P3', title: 'y'.repeat(500), verdict: `dropped ${i}` }));
  const body = renderComment(result({ kept, dropped, sideNotes: 'z'.repeat(50000) }));
  assert.ok(body.length < 65536, `${body.length}`);
  assert.match(body, /250 more in the job log/);
  assert.match(body, /truncated; the full text is in the job log/);
});

test('an unknown severity prints as a question mark', () => {
  const body = renderComment(result({ kept: [{ severity: 'P1] @x [', title: 't', where: 'a.js:1', verdict: 'kept', text: 'x' }] }));
  assert.match(body, /^#### \[\?\] ` t `$/m);
});

test('a long tilde run is cut, so its fence stays short', () => {
  const body = renderComment(result({ kept: [{ severity: 'P2', title: 't', where: 'a.js:1', verdict: 'kept', text: `a ${'~'.repeat(40000)} b` }] }));
  assert.ok(body.length < 1000, `${body.length}`);
  assert.match(body, /^~{33}text$/m);
});

test('a body still too long falls back to a short summary', () => {
  const kept = Array.from({ length: 400 }, (_, i) => ({ severity: 'P3', title: 'y'.repeat(200), where: `a.js:${i}`, verdict: 'kept', text: 'z'.repeat(200) }));
  const body = renderComment(result({ kept }));
  assert.ok(body.length < 65536, `${body.length}`);
  assert.match(body, /too long for a comment \(400 findings kept\)/);
  assert.match(body, /^### Cloud review \(Gemini\): /);
});
