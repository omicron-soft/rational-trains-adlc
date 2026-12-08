import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { buildDiff, isNoise } from '../lib/diff.mjs';
import { commentRule, fileKinds } from '../../lib/line-kinds.mjs';
import { CLASSES, parsePaths, pathsAt } from '../../lib/product-paths.mjs';

const repo = () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'tables-475-'));
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { cwd, encoding: 'utf8' }).trim();
  git('init', '-q');
  const write = (rel, text) => {
    fs.mkdirSync(path.dirname(path.join(cwd, rel)), { recursive: true });
    fs.writeFileSync(path.join(cwd, rel), text);
  };
  const commit = () => {
    git('add', '-A');
    git('commit', '-q', '-m', 'x');
    return git('rev-parse', 'HEAD');
  };
  return { cwd, write, commit, done: () => fs.rmSync(cwd, { recursive: true, force: true }) };
};

// protects: a Kotlin test reaching the reviewer after its source, and the product's classes read at the base commit only
test('a Kotlin test reaches the reviewer; the product names its generated code, and a PR cannot add to the list', () => {
  const r = repo();
  try {
    r.write('README', 'x\n');
    r.write('.rational/paths.json', JSON.stringify({ generated: ['^app/build/generated/'] }));
    const base = r.commit();
    r.write('app/src/test/kotlin/FooTest.kt', 'class FooTest\n');
    r.write('app/src/main/kotlin/Foo.kt', 'class Foo\n');
    r.write('app/build/generated/R.kt', 'object R\n');
    r.write('app/src/main/kotlin/Hidden.kt', 'class Hidden\n');
    r.write('.rational/paths.json', JSON.stringify({ generated: ['^app/build/generated/', 'Hidden'] }));
    const out = buildDiff(r.cwd, base, r.commit());
    assert.deepEqual(out.included, ['.rational/paths.json', 'app/src/main/kotlin/Foo.kt', 'app/src/main/kotlin/Hidden.kt', 'app/src/test/kotlin/FooTest.kt']);
    assert.deepEqual(out.skipped, ['app/build/generated/R.kt']);
  } finally {
    r.done();
  }
});

// protects: a mistyped class or a broken pattern reading as no extension, silently
test('the file is held to its table: an unknown key, a pattern that does not compile, a comment entry with no start', () => {
  assert.deepEqual(CLASSES, ['generated', 'test', 'lockfile', 'docs', 'binary', 'ui']);
  assert.throws(() => parsePaths(JSON.stringify({ generatd: [] }), 'f'), /\$\.generatd: not in the contract/);
  assert.throws(() => parsePaths(JSON.stringify({ docs: ['('] }), 'f'), /\$\.docs\[0\]: /);
  assert.throws(() => parsePaths(JSON.stringify({ comments: [{ files: '\\.zig$' }] }), 'f'), /\$\.comments\[0\]\.start: not a non-empty string/);
  const own = parsePaths(JSON.stringify({ binary: ['\\.aab$'], comments: [{ files: '\\.nim$', start: '^#' }] }), 'f');
  assert.ok(isNoise('out/app.aab', own) && !isNoise('out/app.aab'));
  assert.equal(commentRule('src/a.nim', own.comments)?.source, '^#');
  const r = repo();
  try {
    r.write('README', 'x\n');
    assert.deepEqual(pathsAt(r.cwd, r.commit()).comments, []);
  } finally {
    r.done();
  }
});

// protects: a UI file hidden from the reviewers as noise once the product names its UI paths (#1508)
test('a `ui` path is source: shown to the reviewers, never noise', () => {
  const own = parsePaths(JSON.stringify({ ui: ['^app/src/', '\\.svg$'] }), 'f');
  assert.ok(!isNoise('app/src/Inbox.tsx', own));
  assert.ok(isNoise('app/src/icon.svg', own), 'a binary stays binary');
  const r = repo();
  try {
    r.write('.rational/paths.json', JSON.stringify({ ui: ['^app/src/'] }));
    const base = r.commit();
    r.write('app/src/Inbox.tsx', 'export const Inbox = 1;\n');
    const out = buildDiff(r.cwd, base, r.commit());
    assert.deepEqual([out.included, out.skipped], [['app/src/Inbox.tsx'], []]);
    assert.match(out.diff, /export const Inbox = 1;/);
  } finally {
    r.done();
  }
});

// protects: Kotlin, Swift and Dart lines all counted as code
test('.kt, .swift and .dart comments are counted', () => {
  for (const file of ['A.kt', 'A.swift', 'a.dart']) assert.deepEqual(fileKinds(file, '// one\n/*\n * two\n */\nfun a() {}\n'), { code: 1, comment: 4, blank: 0, type_comment: 0 }, file);
});
