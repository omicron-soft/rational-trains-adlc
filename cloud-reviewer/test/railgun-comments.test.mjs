import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { COMMENT_RULES, diffRows, lineKinds, NO_KINDS } from '../../quality/railgun.mjs';
import { productRoot, systemRoot } from '../../lib/system-root.mjs';

const root = productRoot();
const KINDS = Object.keys(NO_KINDS);
const kinds = (ca, cd, ba, bd, ta) => ({ comment_additions: ca, comment_deletions: cd, blank_additions: ba, blank_deletions: bd, type_comment_additions: ta });
const patch = (...lines) => lines.join('\n');

const JSDOC = patch(
  '@@ -0,0 +1,10 @@',
  '+/**',
  '+ * Adds one.',
  '+ * @param {number} x',
  '+ * @returns {number}',
  '+ */',
  '+export const inc = (x) => x + 1; // a trailing comment keeps the line code',
  '+',
  '+  // an indented line comment',
  '+const y = /** @type {string} */ (z);',
  '+/** @typedef {{ a: number }} A @template T */',
);

test('#1726 lineKinds: a JSDoc block, a // line, a blank, and the type tags among the added comments', () => {
  assert.deepEqual(lineKinds('src/inc.mjs', JSDOC, { additions: 10, deletions: 0 }), kinds(7, 0, 1, 0, 3));
  assert.deepEqual(lineKinds('a.js', '@@ -0,0 +1,2 @@\n+// crlf\r\n+  \r\n'), kinds(1, 0, 1, 0, 0), 'a CRLF line and a trailing newline');
});

test('#1726 lineKinds: the deletion side, context lines, two hunks and a no-newline marker', () => {
  const p = patch(
    '@@ -1,6 +1,3 @@',
    ' const a = 1;',
    '-// gone',
    '-',
    '-/* block */',
    '-const b = 2;',
    '+const b = 3;',
    ' const c = 4;',
    '@@ -20,2 +17,3 @@',
    ' x();',
    '+ * a continued block line',
    ' y();',
    '\\ No newline at end of file',
  );
  assert.deepEqual(lineKinds('lib/a.ts', p, { additions: 2, deletions: 4 }), kinds(1, 2, 0, 1, 0));
});

test("#1726 lineKinds: SQL's -- and /* */, a deleted -- line read as a deletion, never a file header", () => {
  const p = patch('@@ -1,2 +1,5 @@', '--- the old head', '+-- the new head', '+/* a block */', ' SELECT 1', '+  -- indented', '+FROM t -- trailing is code');
  assert.deepEqual(lineKinds('rational-trains/quality/views/v.sql', p), kinds(3, 1, 0, 0, 0));
});

test('#1726 lineKinds: # is a comment in shell, YAML, Python, TOML, .env, Dockerfile and .gitignore; #! never', () => {
  const sh = patch('@@ -0,0 +1,4 @@', '+#!/usr/bin/env bash', '+# says what it runs', '+set -euo pipefail', '+  # indented');
  assert.deepEqual(lineKinds('ci/run.sh', sh), kinds(2, 0, 0, 0, 0));
  for (const file of ['a.bash', 'cloudbuild.yaml', '.github/w.yml', 'x.py', 'pyproject.toml', 'rational-trains.env', 'apps/web/.env', '.env.example', 'Dockerfile', 'ci/Dockerfile', '.gitignore']) {
    assert.deepEqual(lineKinds(file, '@@ -0,0 +1,2 @@\n+# c\n+#!x'), kinds(1, 0, 0, 0, 0), file);
  }
  assert.deepEqual(lineKinds('a.mjs', '@@ -0,0 +1,1 @@\n+# not a JS comment'), kinds(0, 0, 0, 0, 0));
});

test('#1726 lineKinds: a file with no rule counts blanks and no comments', () => {
  const p = patch('@@ -0,0 +1,4 @@', '+# A heading', '+', '+// not code here', '+<!-- html -->');
  for (const file of ['docs/a.md', 'page.html', 'data.json', 'Makefile']) assert.deepEqual(lineKinds(file, p), kinds(0, 0, 1, 0, 0), file);
  assert.equal(COMMENT_RULES.find(([re]) => re.test('docs/a.md')), undefined);
});

test('#1726 lineKinds: no patch is NULL in every column, never 0; an empty patch is 0', () => {
  for (const missing of [undefined, null, 42]) assert.deepEqual(lineKinds('a.js', missing), { ...NO_KINDS });
  assert.ok(KINDS.length === 5 && KINDS.every((k) => NO_KINDS[k] === null));
  assert.deepEqual(lineKinds('a.js', '', { additions: 0, deletions: 0 }), kinds(0, 0, 0, 0, 0));
});

test('#1726 lineKinds: a patch that is not whole throws, naming why', () => {
  assert.throws(() => lineKinds('a.js', '+// before any hunk'), /line 1 of the patch is outside its hunk/);
  assert.throws(() => lineKinds('a.js', '@@ -0,0 +1,3 @@\n+a\n+b'), /cut short/);
  assert.throws(() => lineKinds('a.js', '@@ -1,1 +1,1 @@\n-a\n+b\n+c'), /line 4 of the patch is outside its hunk/);
  assert.throws(() => lineKinds('a.js', '@@ -1 +1 @@\n?a'), /outside its hunk/);
  assert.throws(() => lineKinds('a.js', '@@ -0,0 +1 @@\n+a', { additions: 5, deletions: 0 }), /the patch has 1 additions, the file 5/);
});

test('#1726 diffRows: the five columns per file, NULL without a patch, NULL and a warning for an unreadable one', () => {
  const warned = [];
  const rows = diffRows({
    pr: 1726,
    head: 'a'.repeat(40),
    recordedAt: '2026-10-28T12:00:00.000Z',
    warn: (line) => warned.push(line),
    files: [
      { filename: 'src/inc.mjs', status: 'added', additions: 10, deletions: 0, patch: JSDOC },
      { filename: 'img/logo.png', status: 'added', additions: 0, deletions: 0 },
      { filename: 'big.js', status: 'modified', additions: 3000, deletions: 10 },
      { filename: 'cut.js', status: 'modified', additions: 9, deletions: 0, patch: '@@ -0,0 +1,9 @@\n+// one' },
    ],
  });
  assert.deepEqual(
    rows.map((r) => [r.path, ...KINDS.map((k) => r[k])]),
    [
      ['src/inc.mjs', 7, 0, 1, 0, 3],
      ['img/logo.png', null, null, null, null, null],
      ['big.js', null, null, null, null, null],
      ['cut.js', null, null, null, null, null],
    ],
  );
  assert.deepEqual(warned, ['PR #1726 cut.js: comment and blank lines not counted (a hunk of the patch is cut short)']);
});

test('#1726 the schema: the five columns NULLABLE INTEGER, each saying when it is NULL', () => {
  const columns = JSON.parse(fs.readFileSync(path.join(systemRoot(), 'quality/schema/car_diffs.json'), 'utf8'));
  for (const name of KINDS) {
    const c = columns.find((col) => col.name === name);
    assert.ok(c, `${name} is no column`);
    assert.deepEqual([c.type, c.mode], ['INTEGER', 'NULLABLE'], name);
    assert.match(c.description, /NULL when GitHub sent no patch[\s\S]*never 0/, name);
  }
});
