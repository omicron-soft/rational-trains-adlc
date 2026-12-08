import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildDiff, renamesOf } from '../lib/diff.mjs';
import { changedReads, gateRun, readClaudeEvents } from '../claude-pr.mjs';

const ev = (o) => JSON.stringify(o);
const use = (id, input) => ev({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name: 'Grep', input }] } });
const res = (id, content) => ev({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, is_error: false, content }] } });
const result = ev({ type: 'result', subtype: 'success', is_error: false, result: 'NO FINDINGS', num_turns: 2 });

test('an unnumbered context-only Grep preview reads the files it shows (C5)', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'read-gate-1340-'));
  try {
    const changed = ['rational-trains/cloud-reviewer/claude-pr.mjs', 'src/run-12-e2e.js'];
    for (const rel of [...changed, 'src/run']) {
      fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
      fs.writeFileSync(path.join(root, rel), 'x\n');
    }
    const preview = [
      '<persisted-output>',
      'Output too large (32.1KB). Full output saved to: /tmp/x/tool-results/call_00.txt',
      '',
      'Preview (first 2KB):',
      'rational-trains/cloud-reviewer/claude-pr.mjs-/**',
      'rational-trains/cloud-reviewer/claude-pr.mjs- * A note: with a colon and a - in it.',
      'src/run-12-e2e.js-const a = { b: 1 };',
      'src/nowhere.js-not a file',
    ].join('\n');
    const text = [use('a', { pattern: 'shownBy', path: `${root}`, output_mode: 'content', '-n': false, '-B': 40 }), res('a', [{ type: 'text', text: preview }]), result].join('\n');
    const read = readClaudeEvents(text, root).read;
    assert.deepEqual(read.sort(), ['rational-trains/cloud-reviewer/claude-pr.mjs', 'src/run-12-e2e.js']);
    const { readable, read: changedRead } = changedReads(changed, changed, read);
    const g = gateRun({ run: { code: 0 }, ev: { error: null, succeeded: 1 }, answer: 'NO FINDINGS', readable, read: changedRead, checkout: root, allFiles: changed, baseFiles: [] });
    assert.doesNotMatch(g.gate, /^FAIL/);
    // The same lines with `-n` on are no context lines: `path-text` is not `path-<n>-text`.
    const numbered = [use('b', { pattern: 'shownBy', path: `${root}`, output_mode: 'content', '-B': 40 }), res('b', [{ type: 'text', text: preview }]), result].join('\n');
    assert.ok(!readClaudeEvents(numbered, root).read.includes('rational-trains/cloud-reviewer/claude-pr.mjs'));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// The repository's own config sets the rename limit to 1, as an older git or a machine's config would cap it.
const renameRepo = () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'diff-1340-'));
  const git = (...args) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  git('init', '-q');
  git('config', 'diff.renameLimit', '1');
  const write = (rel, text) => {
    fs.mkdirSync(path.dirname(path.join(cwd, rel)), { recursive: true });
    fs.writeFileSync(path.join(cwd, rel), text);
  };
  const body = (name) => Array.from({ length: 40 }, (_, i) => `export const ${name}${i} = ${i};`).join('\n');
  for (const name of ['a', 'b']) write(`src/pages/${name}/index.js`, `import x from '../x';\n${body(name)}\n`);
  git('add', '-A');
  git('commit', '-q', '-m', 'base');
  const base = git('rev-parse', 'HEAD');
  for (const name of ['a', 'b']) {
    fs.rmSync(path.join(cwd, `src/pages/${name}`), { recursive: true });
    write(`src/shared/${name}/index.js`, `import x from '../../pages/x';\n${body(name)}\n`);
  }
  git('add', '-A');
  git('commit', '-q', '-m', 'move');
  return { cwd, base, head: git('rev-parse', 'HEAD'), done: () => fs.rmSync(cwd, { recursive: true, force: true }) };
};

test('renames are found past git diff.renameLimit (A1)', () => {
  const r = renameRepo();
  try {
    assert.deepEqual(renamesOf(r.cwd, r.base, r.head), { 'src/shared/a/index.js': 'src/pages/a/index.js', 'src/shared/b/index.js': 'src/pages/b/index.js' });
    const d = buildDiff(r.cwd, r.base, r.head);
    assert.deepEqual(d.included.sort(), ['src/shared/a/index.js', 'src/shared/b/index.js']);
    assert.match(d.diff, /^rename from src\/pages\/a\/index\.js$/m);
    assert.doesNotMatch(d.diff, /^deleted file mode/m);
  } finally {
    r.done();
  }
});
