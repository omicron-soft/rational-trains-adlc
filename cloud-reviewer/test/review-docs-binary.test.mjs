import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { buildDiff, listFiles } from '../lib/diff.mjs';
import { changedReads } from '../lib/check-quotes.mjs';

function repo(t, files) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'review-docs-binary-2108-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git('init', '-q');
  git('commit', '-q', '--allow-empty', '-m', 'base');
  const base = git('rev-parse', 'HEAD');
  for (const [file, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true });
    fs.writeFileSync(path.join(cwd, file), body);
  }
  git('add', '-A');
  git('commit', '-q', '-m', 'head');
  return { cwd, base, head: git('rev-parse', 'HEAD') };
}

// protects: [2108-bd2e5f] a binary the filename filter keeps (a PDF) hiding the car's changed page from the read gate
test('a page beside a binary only its content shows as one is still the car result', (t) => {
  const { cwd, base, head } = repo(t, { 'README.md': '# Guide\nThe store is RT_GCP_PROJECT.\n', 'assets/guide.pdf': Buffer.from([37, 80, 68, 70, 0, 1, 2, 0]) });
  const diff = buildDiff(cwd, base, head);
  assert.deepEqual(diff.binary, ['assets/guide.pdf']);
  assert.deepEqual(diff.included, ['README.md']);
  assert.deepEqual(diff.skipped, []);
  assert.deepEqual(changedReads(diff, listFiles(cwd), []).readable, ['README.md']);
});

// protects: [2108-e0abeb] a page shown beside source text the reviewer already has
test('a page beside a binary and a text source stays skipped', (t) => {
  const { cwd, base, head } = repo(t, { 'README.md': '# Guide\n', 'assets/guide.pdf': Buffer.from([37, 80, 68, 70, 0, 1, 2, 0]), 'src/a.mjs': 'export const a = 1;\n' });
  const diff = buildDiff(cwd, base, head);
  assert.deepEqual(diff.included, ['src/a.mjs']);
  assert.deepEqual(diff.skipped, ['README.md']);
});
