import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { buildDiff, listFiles, MAX_DIFF_CHARS } from '../lib/diff.mjs';
import { changedReads } from '../lib/check-quotes.mjs';
import { reviewLocal } from '../lib/local-review.mjs';
import { reviewReading } from '../claude-pr.mjs';

function repo(t, after, before = { 'README.md': '# Context\n' }) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'review-docs-2108-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', [
    '-c', 'user.name=test', '-c', 'user.email=test@example.com',
    '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args,
  ], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const commit = (files) => {
    for (const [file, text] of Object.entries(files)) {
      const target = path.join(cwd, file);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, text);
    }
    git('add', '-A');
    git('commit', '-q', '--allow-empty', '-m', 'fixture');
    return git('rev-parse', 'HEAD');
  };
  git('init', '-q');
  return { cwd, base: commit(before), head: commit(after) };
}

test('[2108-bd2e5f] a docs-only car gives reviewers its page and counts its read', (t) => {
  const { cwd, base, head } = repo(t, { 'docs/page.md': '# Store\nUse RT_GCP_PROJECT to choose the store.\n' });
  const diff = buildDiff(cwd, base, head);
  assert.deepEqual(diff.included, ['docs/page.md']);
  assert.deepEqual(diff.omitted, []);
  assert.deepEqual(diff.skipped, []);
  assert.match(diff.diff, /^\+Use RT_GCP_PROJECT to choose the store\.$/m);
  assert.deepEqual(changedReads(diff, listFiles(cwd), []), { readable: ['docs/page.md'], read: [] });
  assert.deepEqual(changedReads(diff, listFiles(cwd), ['docs/page.md']), {
    readable: ['docs/page.md'], read: ['docs/page.md'],
  });
});

test('[2108-bd2e5f] docs include root Markdown and pages under docs with other extensions', (t) => {
  const { cwd, base, head } = repo(t, { 'GUIDE.md': '# Guide\n', 'docs/guide.txt': 'Guide\n' });
  const diff = buildDiff(cwd, base, head);
  assert.deepEqual(diff.included, ['GUIDE.md', 'docs/guide.txt']);
  assert.deepEqual(changedReads(diff, listFiles(cwd), diff.included).readable, diff.included);
});

test('[2108-bd2e5f] docs remain the result beside tests, while generated, lock and binary files stay noise', (t) => {
  const { cwd, base, head } = repo(t, {
    'docs/page.md': '# Result\n',
    'test/result.test.mjs': "test('result', () => {});\n",
    'test/fixtures/page.md': '# Generated fixture\n',
    'docs/state.generated.json': '{}\n',
    'package-lock.json': '{}\n',
    'docs/logo.png': Buffer.from([0, 1, 2, 0]),
    'docs/raw.md': Buffer.from([0, 1, 2, 0]),
  });
  const diff = buildDiff(cwd, base, head);
  assert.deepEqual(diff.included, ['test/result.test.mjs', 'docs/page.md']);
  assert.deepEqual([...diff.skipped].sort(), ['docs/logo.png', 'docs/state.generated.json', 'package-lock.json', 'test/fixtures/page.md']);
  assert.deepEqual(diff.binary, ['docs/raw.md']);
  assert.deepEqual(changedReads(diff, listFiles(cwd), listFiles(cwd)), {
    readable: ['test/result.test.mjs', 'docs/page.md'],
    read: ['test/result.test.mjs', 'docs/page.md'],
  });
});

test('[2108-bd2e5f] docs over the budget are named after tests and still count as readable', (t) => {
  const { cwd, base, head } = repo(t, {
    'docs/page.md': `${'Page content.\n'.repeat(MAX_DIFF_CHARS / 10)}\n`,
    'test/result.test.mjs': "test('result', () => {});\n",
  });
  const diff = buildDiff(cwd, base, head);
  assert.deepEqual(diff.included, ['test/result.test.mjs']);
  assert.deepEqual(diff.omitted, ['docs/page.md']);
  assert.deepEqual(diff.skipped, []);
  assert.deepEqual(changedReads(diff, listFiles(cwd), ['docs/page.md']), {
    readable: ['test/result.test.mjs', 'docs/page.md'], read: ['docs/page.md'],
  });
});

test('[2108-e0abeb] a code car still skips its docs', (t) => {
  const { cwd, base, head } = repo(t, { 'src/a.mjs': 'export const a = 1;\n', 'docs/page.md': '# Page\n' });
  const diff = buildDiff(cwd, base, head);
  assert.deepEqual(diff.included, ['src/a.mjs']);
  assert.deepEqual(diff.skipped, ['docs/page.md']);
  assert.deepEqual(changedReads(diff, listFiles(cwd), ['docs/page.md']), { readable: ['src/a.mjs'], read: [] });
});

test('[2108-e0abeb] a lock-file-only car still has no readable files', (t) => {
  const { cwd, base, head } = repo(t, { 'package-lock.json': '{}\n' });
  const diff = buildDiff(cwd, base, head);
  assert.deepEqual(diff.included, []);
  assert.deepEqual(diff.omitted, []);
  assert.deepEqual(diff.skipped, ['package-lock.json']);
  assert.deepEqual(changedReads(diff, listFiles(cwd), ['package-lock.json']), { readable: [], read: [] });
});

test('[2108-e0abeb] an explicit brief keeps its paths and order on a docs-only car', (t) => {
  const { cwd, base, head } = repo(t, { 'docs/a.md': '# A\n', 'docs/b.md': '# B\n', 'package-lock.json': '{}\n' });
  const diff = buildDiff(cwd, base, head, ['package-lock.json', 'docs/b.md']);
  assert.deepEqual(diff.included, ['package-lock.json', 'docs/b.md']);
  assert.deepEqual(diff.omitted, []);
  assert.deepEqual(diff.skipped, []);
});

// A Sonnet stream cut to its successful Read of unchanged context and final answer.
const UNREAD_PAGE_STREAM = [
  '{"type":"assistant","message":{"content":[{"type":"tool_use","id":"context","name":"Read","input":{"file_path":"@CHECKOUT@/README.md"}}]}}',
  '{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"context","content":"# Context\\n"}]}}',
  '{"type":"result","subtype":"success","is_error":false,"result":"NO FINDINGS","num_turns":2,"total_cost_usd":0.01}',
].join('\n');
const READ_PAGE_STREAM = [
  '{"type":"assistant","message":{"content":[{"type":"tool_use","id":"page","name":"Read","input":{"file_path":"@CHECKOUT@/docs/page.md"}}]}}',
  '{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"page","content":"# Page\\n"}]}}',
  '{"type":"result","subtype":"success","is_error":false,"result":"NO FINDINGS","num_turns":2,"total_cost_usd":0.01}',
].join('\n');

for (const readsOnRetry of [true, false]) {
  test(`[2108-25f576] Sonnet reading no changed page fails and gets one re-run (${readsOnRetry ? 'reads page' : 'still unread'})`, async (t) => {
    const checkout = repo(t, { 'docs/page.md': '# Page\n' });
    const focuses = [];
    const runs = [];
    const said = [];
    const result = await reviewReading(async (focus) => {
      focuses.push(focus);
      const stream = focuses.length === 1 || !readsOnRetry ? UNREAD_PAGE_STREAM : READ_PAGE_STREAM;
      const run = await reviewLocal({
        ...checkout, reviewer: 'sonnet', focus, clean: (text) => text,
        run: async () => ({ code: 0, signal: null, error: null, stderr: '', stdout: stream.replaceAll('@CHECKOUT@', checkout.cwd) }),
      });
      runs.push(run);
      return run;
    }, { reviewer: 'sonnet', focus: 'general', gate: { minPercent: 30, minFiles: 8 }, say: (line) => said.push(line) });

    assert.deepEqual(runs[0].ev.read, ['README.md']);
    assert.equal(runs[0].gate, 'FAIL (read none of the 1 changed file)');
    assert.equal(runs.length, 2);
    assert.deepEqual(focuses, ['general', 'general. Open each changed file with Read before you judge it: docs/page.md']);
    assert.equal(said.length, 1);
    assert.equal(result.rerun.gate, 'FAIL (read none of the 1 changed file)');
    assert.equal(result.readable, 1);
    assert.equal(result.changedRead, readsOnRetry ? 1 : 0);
    assert.equal(result.gate, readsOnRetry ? 'PASS (no findings)' : 'FAIL (read none of the 1 changed file)');
  });
}
