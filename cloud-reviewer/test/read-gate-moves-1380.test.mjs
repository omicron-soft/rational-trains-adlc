import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { changedReads, gateRun, readClaudeEvents } from '../claude-pr.mjs';
import { changedReads as shared } from '../lib/check-quotes.mjs';
import { buildDiff, listFiles, MAX_DIFF_CHARS } from '../lib/diff.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
// A recorded review, cut to what the gate reads; `@CHECKOUT@` stands for the checkout it ran in.
const FIXTURE = JSON.parse(fs.readFileSync(path.join(HERE, 'fixtures', 'sonnet-1379.json'), 'utf8'));

const checkoutOf = (files) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'read-gate-1380-'));
  for (const rel of files) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), 'export const x = 1;\n');
  }
  return { root, done: () => fs.rmSync(root, { recursive: true, force: true }) };
};

const gate = (root, readable, read, allFiles) => gateRun({ run: { code: 0 }, ev: { error: null, succeeded: 1 }, answer: 'NO FINDINGS', readable, read, checkout: root, allFiles, baseFiles: [] });

test("#1379's recorded Sonnet review: 9 of 17 counted before, every changed source file it opened now", () => {
  const { root, done } = checkoutOf(FIXTURE.atHead);
  try {
    const ev = readClaudeEvents(FIXTURE.stream.split('@CHECKOUT@').join(root), root);
    const before = changedReads(FIXTURE.included, FIXTURE.atHead, ev.read);
    assert.deepEqual([before.read.length, before.readable.length], [9, 17]);
    // Now: the PR's 51 changed files less the 11 the filter skips (tests, docs, bookkeeping).
    const now = changedReads({ included: FIXTURE.included, omitted: FIXTURE.omitted }, FIXTURE.atHead, ev.read);
    assert.equal(FIXTURE.changed.length, 51);
    assert.equal(now.readable.length, FIXTURE.changed.length - FIXTURE.skipped.length);
    assert.equal(now.readable.length, 40);
    // Every changed file it opened with Read counts: 20, most of them cut for size.
    const byRead = new Set();
    for (const line of FIXTURE.stream.split('\n')) {
      for (const c of JSON.parse(line).message?.content ?? []) if (c.type === 'tool_use' && c.name === 'Read') byRead.add(c.input.file_path.replace('@CHECKOUT@/', ''));
    }
    const changedByRead = now.readable.filter((f) => byRead.has(f));
    assert.equal(changedByRead.length, 20);
    for (const f of changedByRead) assert.ok(now.read.includes(f), `${f} was opened with Read and counts`);
    assert.ok(changedByRead.filter((f) => FIXTURE.omitted.includes(f)).length >= 15, 'most of the files it read were cut for size');
    // And the files its content Greps over folders showed: 32 in all.
    assert.equal(now.read.length, 32);
    assert.ok(now.read.every((f) => now.readable.includes(f)));
    for (const f of FIXTURE.skipped) assert.ok(!now.readable.includes(f), `${f} is skipped, not counted`);
    assert.doesNotMatch(gate(root, now.readable, now.read, FIXTURE.atHead).gate, /^FAIL/);
  } finally {
    done();
  }
});

test('a review that read only the files cut for size passes the read gate', () => {
  const files = ['src/a.js', 'src/big-new-module.js', 'src/other-new-module.js'];
  const { root, done } = checkoutOf(files);
  try {
    const diff = { included: ['src/a.js'], omitted: ['src/big-new-module.js', 'src/other-new-module.js'] };
    const opened = ['src/big-new-module.js'];
    const old = changedReads(diff.included, files, opened);
    assert.match(gate(root, old.readable, old.read, files).gate, /^FAIL \((read none of the 1 changed file|reviewed without reading any file)\)$/);
    const now = changedReads(diff, files, opened);
    assert.deepEqual(now, { readable: files, read: ['src/big-new-module.js'] });
    assert.doesNotMatch(gate(root, now.readable, now.read, files).gate, /^FAIL/);
    const none = changedReads(diff, files, ['README.md']);
    assert.match(gate(root, none.readable, none.read, files).gate, /^FAIL \((read none of the 3 changed files|reviewed without reading any file)\)$/);
  } finally {
    done();
  }
});

test("the count is the PR's changed source files at the head, each once", () => {
  const atHead = ['src/a.js', 'src/b.js', 'docs/x.md'];
  const r = changedReads({ included: ['src/a.js', 'src/gone.js'], omitted: ['src/b.js', 'src/a.js'], skipped: ['docs/x.md'], binary: ['logo.bin'] }, atHead, ['src/b.js', 'docs/x.md']);
  assert.deepEqual(r, { readable: ['src/a.js', 'src/b.js'], read: ['src/b.js'] });
  assert.deepEqual(changedReads(['src/a.js'], atHead, ['src/a.js']), { readable: ['src/a.js'], read: ['src/a.js'] });
  assert.equal(changedReads, shared);
});

test('a new module over the size cap is cut from the diff and its read still counts', () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'read-gate-1380-git-'));
  const g = (...args) => execFileSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=t', ...args], { cwd, encoding: 'utf8' });
  try {
    g('init', '-q');
    fs.mkdirSync(path.join(cwd, 'src'));
    fs.writeFileSync(path.join(cwd, 'src/whole.js'), 'export const a = 1;\n');
    g('add', '.');
    g('commit', '-q', '-m', 'base');
    const base = g('rev-parse', 'HEAD').trim();
    const body = (name) => Array.from({ length: Math.ceil(MAX_DIFF_CHARS / 40) }, (_, i) => `export const ${name}${i} = ${i}; // moved\n`).join('');
    fs.writeFileSync(path.join(cwd, 'src/whole.js'), "export * from './partA';\n");
    fs.writeFileSync(path.join(cwd, 'src/partA.js'), body('a'));
    fs.writeFileSync(path.join(cwd, 'src/partB.js'), body('b'));
    g('add', '.');
    g('commit', '-q', '-m', 'split');
    const head = g('rev-parse', 'HEAD').trim();
    const diff = buildDiff(cwd, base, head, null);
    assert.ok(diff.omitted.length >= 1, 'the cap cut at least one new module');
    const cut = diff.omitted[0];
    const all = listFiles(cwd);
    assert.deepEqual(changedReads(diff.included, all, [cut]).read, [], 'before: the cut module read for nothing');
    const now = changedReads(diff, all, [cut]);
    assert.deepEqual(now.readable.sort(), ['src/partA.js', 'src/partB.js', 'src/whole.js']);
    assert.deepEqual(now.read, [cut]);
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});
