import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { changedReads, gateRun, readClaudeEvents } from '../claude-pr.mjs';

// A checkout with three changed files and one that is not, the way the CLI
// sees it: output paths are relative to it.
const fixture = () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'read-gate-1319-'));
  for (const rel of ['src/domain/data.js', 'src/domain/chart-window.js', 'src/domain/links.js', 'src/pages/Holdings.js']) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), "import { x } from './data';\n");
  }
  return { root, done: () => fs.rmSync(root, { recursive: true, force: true }) };
};
const CHANGED = ['src/domain/data.js', 'src/domain/chart-window.js', 'src/domain/links.js'];

const ev = (o) => JSON.stringify(o);
const use = (id, input) => ev({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name: 'Grep', input }] } });
const res = (id, content, isError = false) => ev({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, is_error: isError, content }] } });
const result = ev({ type: 'result', subtype: 'success', is_error: false, result: 'NO FINDINGS', num_turns: 3 });

const SHOWN = [
  "src/domain/data.js:1:import { x } from './data';",
  'src/pages/Holdings.js:12:import { toDisplay } from "../domain/data";',
  "src/domain/chart-window.js-3-  return lastDayOfMonth(key);",
  '--',
].join('\n');

const gate = (root, read) => {
  const { readable, read: changedRead } = changedReads(CHANGED, [...CHANGED, 'src/pages/Holdings.js'], read);
  return { changedRead, ...gateRun({ run: { code: 0 }, ev: { error: null, succeeded: 1 }, answer: 'NO FINDINGS', readable, read: changedRead, checkout: root, allFiles: [...CHANGED, 'src/pages/Holdings.js'], baseFiles: [] }) };
};

test('a content Grep over a folder reads the changed files its output shows, and no others', () => {
  const { root, done } = fixture();
  try {
    const text = [use('a', { pattern: 'from', path: `${root}/src`, output_mode: 'content' }), res('a', SHOWN), result].join('\n');
    const r = readClaudeEvents(text, root);
    assert.deepEqual(r.read.sort(), ['src', 'src/domain/chart-window.js', 'src/domain/data.js', 'src/pages/Holdings.js']);
    const g = gate(root, r.read);
    assert.deepEqual(g.changedRead.sort(), ['src/domain/chart-window.js', 'src/domain/data.js']);
    assert.ok(!g.changedRead.includes('src/domain/links.js'), 'a changed file the output never showed stays unread');
    assert.doesNotMatch(g.gate, /^FAIL/);
  } finally {
    done();
  }
});

test('a files_with_matches or count Grep over the same folder reads none', () => {
  const { root, done } = fixture();
  try {
    const names = `Found 3 files\n${CHANGED.join('\n')}`;
    const counts = CHANGED.map((f) => `${f}:1`).join('\n');
    const text = [
      use('a', { pattern: 'from', path: `${root}/src`, output_mode: 'files_with_matches' }),
      use('b', { pattern: 'from', path: `${root}/src` }),
      use('c', { pattern: 'from', path: `${root}/src`, output_mode: 'count' }),
      res('a', names),
      res('b', names),
      res('c', counts),
      result,
    ].join('\n');
    const r = readClaudeEvents(text, root);
    assert.deepEqual(r.read, []);
    assert.match(gate(root, r.read).gate, /^FAIL/);
  } finally {
    done();
  }
});

test('what a content Grep counts is what its result showed the model', () => {
  const { root, done } = fixture();
  try {
    const persisted = [
      '<persisted-output>',
      'Output too large (25.2KB). Full output saved to: /tmp/x/tool-results/call_00.txt',
      '',
      'Preview (first 2KB):',
      "src/domain/chart-window.js:1:import { x } from './data';",
      'src/domain/lin',
    ].join('\n');
    const text = [
      use('a', { pattern: 'x', path: `${root}/src`, output_mode: 'content' }),
      use('b', { pattern: 'x', path: `${root}/src`, output_mode: 'content' }),
      use('c', { pattern: 'x', path: `${root}/src`, output_mode: 'content' }),
      use('d', { pattern: 'x', path: `${root}/src`, output_mode: 'content', '-n': false }),
      res('a', SHOWN, true),
      res('b', 'No matches found'),
      res('c', [{ type: 'text', text: persisted }]),
      res('d', "src/missing.js:x\n../outside.js:1:x\n/etc/passwd:1:root\nsrc/domain/links.js:import { x } from './data';"),
      result,
    ].join('\n');
    assert.deepEqual(readClaudeEvents(text, root).read.sort(), ['src', 'src/domain/chart-window.js', 'src/domain/links.js']);
  } finally {
    done();
  }
});

test('a hyphenated name is not cut short, and a one-file Grep credits only its file', () => {
  const { root, done } = fixture();
  try {
    for (const rel of ['src/run', 'src/run-12-e2e.js']) fs.writeFileSync(path.join(root, rel), 'x\n');
    const text = [
      use('a', { pattern: 'x', path: `${root}/src`, output_mode: 'content' }),
      use('b', { pattern: 'x', path: `${root}/src`, output_mode: 'content', '-C': 1 }),
      use('c', { pattern: 'x', path: `${root}/src/pages/Holdings.js`, output_mode: 'content', '-n': false }),
      res('a', 'src/run-12-e2e.js:10:x'),
      res('b', 'src/run-12-e2e.js-9-const a = { b: 1 };\nsrc/domain/data.js-2-a-1-b: c'),
      res('c', "src/domain/links.js: the module that moved\nimport { x } from './data';"),
      result,
    ].join('\n');
    assert.deepEqual(readClaudeEvents(text, root).read.sort(), ['src', 'src/domain/data.js', 'src/pages/Holdings.js', 'src/run-12-e2e.js']);
  } finally {
    done();
  }
});
