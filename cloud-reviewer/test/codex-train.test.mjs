import { test } from 'node:test';
import assert from 'node:assert/strict';
import { trainFromLog, readEvents, costOf, scrub, scrubPosted, renderPr, renderPrPosted, filesRead } from '../codex-train.mjs';

test('a train is the PR merges in the range, oldest first', () => {
  const log = ['m3\0Merge pull request #472 from o/feat/468\0v0.1.179.0 feat: tests in the cloud\n\nmore body\x1e', '\nm2\0Merge branch main into x\0\x1e', '\nm1\0Merge pull request #471 from o/feat/465\0v0.1.178.0 feat: the job\x1e'].join('');
  assert.deepEqual(trainFromLog(log), [
    { merge: 'm1', pr: 471, title: 'v0.1.178.0 feat: the job' },
    { merge: 'm3', pr: 472, title: 'v0.1.179.0 feat: tests in the cloud' },
  ]);
});

test('the event stream yields commands, usage and the last message', () => {
  const ev = [
    { type: 'item.completed', item: { type: 'agent_message', text: 'reading' } },
    { type: 'item.started', item: { type: 'command_execution', command: 'sed -n 1,80p a.js' } },
    { type: 'item.completed', item: { type: 'command_execution', command: 'sed -n 1,80p a.js', exit_code: 0 } },
    { type: 'item.completed', item: { type: 'agent_message', text: 'NO FINDINGS' } },
    { type: 'turn.completed', usage: { input_tokens: 1000, cached_input_tokens: 400, output_tokens: 50, reasoning_output_tokens: 8 } },
  ].map((e) => JSON.stringify(e)).join('\n');
  assert.deepEqual(readEvents(ev), { commands: ['sed -n 1,80p a.js'], last: 'NO FINDINGS', usage: { input: 1000, cached: 400, cacheWrite: 0, output: 50 } });
  const failed = JSON.stringify({ type: 'item.completed', item: { type: 'command_execution', command: 'cat b.js', exit_code: 1 } });
  assert.deepEqual(readEvents(failed).commands, []);
});

test('cost needs a rates file, and cached input is cheaper', () => {
  assert.equal(costOf({ input: 1e6, cached: 0, output: 0 }, 'gpt-6-sol', null), null);
  assert.equal(costOf({ input: 2e6, cached: 1e6, output: 1e5 }, 'gpt-6-sol', { 'gpt-6-sol': { input: 1.25, cached_input: 0.125, output: 10 } }), 2.375);
  // Official gpt-6-sol prices, cache writes at their own rate.
  assert.equal(costOf({ input: 1e6, cached: 5e5, cacheWrite: 1e5, output: 1e4 }, 'gpt-6-sol', { 'gpt-6-sol': { input: 2, cached_input: 0.2, cache_write: 2.5, output: 10 } }), 1.25);
});

test('secret-shaped text is scrubbed from what is written and posted', () => {
  // Built from pieces, so this file does not trip rational-trains/ci/cloud-test.sh's upload scan.
  const pem = ['-----BEGIN', 'PRIVATE KEY-----\nabc\n-----END', 'PRIVATE KEY-----'].join(' ');
  const text = `token ghp_${'a'.repeat(36)} key sk-${'b'.repeat(40)} jwt eyJ${'c'.repeat(30)}.${'d'.repeat(30)}.${'e'.repeat(30)} and ${pem} ok`;
  const clean = scrub(text);
  assert.doesNotMatch(clean, /ghp_|sk-b|eyJc|BEGIN PRIVATE/);
  assert.match(clean, /ok$/);
  const body = renderPr({ pr: 1, title: 'x', gate: 'PASS', kept: [{ severity: 'P1', title: '@team look', where: 'a.js:1', text: '![x](https://evil)' }], dropped: [], readable: 1, changedRead: 1, seconds: 9, costUsd: null });
  assert.doesNotMatch(body.replace(/^(~{3,})text\n[\s\S]*?\n\1$/gm, '').replace(/(`+) [\s\S]*? \1/g, ''), /@|!\[/);
});

test('a read is a successful command naming a changed file', () => {
  const files = ['apps/web/src/a.js', 'supabase/migrations/1_x.sql'];
  assert.deepEqual(filesRead(['pwd', 'ls'], files), []);
  assert.deepEqual(filesRead(["/bin/bash -lc 'sed -n 1,120p apps/web/src/a.js'", 'rg -n foo supabase/migrations/1_x.sql'], files), files);
  assert.deepEqual(filesRead(['git status --short apps/web/src/a.js', 'ls -l supabase/migrations/1_x.sql'], files), []);
  assert.deepEqual(filesRead(["/bin/bash -lc 'git status apps/web/src/a.js; cat README.md'", 'rg --files supabase/migrations/1_x.sql'], files), []);
  assert.deepEqual(filesRead(["/bin/bash -lc \"nl -ba apps/web/src/a.js | sed -n '1,80p'\"", 'git show HEAD:supabase/migrations/1_x.sql'], files), files);
  assert.deepEqual(filesRead(['rg --count-matches foo apps/web/src/a.js', 'git grep -l foo -- supabase/migrations/1_x.sql', 'grep -c foo apps/web/src/a.js'], files), []);
  assert.deepEqual(filesRead(['git grep -n foo -- apps/web/src/a.js'], files), ['apps/web/src/a.js']);
  assert.deepEqual(filesRead(['rg -n "apps/web/src/a.js" docs/README.md', "grep -rn 'supabase/migrations/1_x.sql' ."], files), []);
  assert.deepEqual(filesRead(["sed -n '1,40p' ./apps/web/src/a.js", 'rg -n -e x apps/web/src/a.js'], files), ['apps/web/src/a.js']);
  assert.deepEqual(filesRead(["/bin/bash -lc 'nl -ba /tmp/run/checkout/supabase/migrations/1_x.sql'"], files, '/tmp/run/checkout'), ['supabase/migrations/1_x.sql']);
});

test('a posted PR carries titles and places only, encoded runs redacted', () => {
  const blob = Buffer.from('gho_' + 'z'.repeat(36)).toString('base64');
  const r = { pr: 7, title: 'car 7', gate: 'FAIL (1 critical finding)', kept: [{ severity: 'P1', title: `leak ${blob}`, where: 'a.js:3', text: 'the full body with @team and secrets' }], dropped: [], readable: 2, changedRead: 1 };
  const posted = renderPrPosted(r);
  assert.doesNotMatch(posted, /full body|@team/);
  assert.doesNotMatch(posted, new RegExp(blob.slice(0, 20)));
  assert.match(posted, /\[redacted\]/);
  assert.match(posted, /a\.js:3/);
  assert.equal(scrub(`key sb_secret_${'Q'.repeat(30)}`), 'key [redacted]');
  assert.equal(scrubPosted('see ' + 'Ab1'.repeat(14)), 'see [redacted]');
  assert.equal(scrubPosted('commit ' + 'a1'.repeat(20)), 'commit [redacted]');
  assert.equal(scrubPosted('rational-trains/cloud-reviewer/codex-train.mjs:109'), 'rational-trains/cloud-reviewer/codex-train.mjs:109');
  assert.match(renderPr(r), /the full body/);
});
