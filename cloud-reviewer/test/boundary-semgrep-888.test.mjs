import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { COPY_FILE } from '../../ci/copy-integrity.mjs';
import { layoutOf, sideOf } from '../../lib/boundary.mjs';
import { SYSTEM_FOLDER } from '../../lib/system-root.mjs';
import { EXIT, sidesReport } from '../../train/touches.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const ROOT_TREE = ['lib/boundary.mjs', 'train/touches.mjs', 'package.json', 'README.md'];
const NESTED_TREE = [`${SYSTEM_FOLDER}/lib/boundary.mjs`, `${SYSTEM_FOLDER}/train/touches.mjs`, 'package.json', 'apps/web/src/x.js'];
const COPY_TREE = [...NESTED_TREE, COPY_FILE];
const ANALYSERS = ['.semgrep.yml', '.semgrepignore'];
const PLAN = [
  '| # | car | depends on | touches | developer effort | status |',
  '|---|---|---|---|---|---|',
  '| 1 | #888: semgrep over the factory | — | `.semgrep.yml`, `.semgrepignore`, `ci/static/system-baseline/semgrep.json` | high | ⏳ |',
].join('\n');

// protects: the owner's ruling on #888, an analyser's config at the root is the system's before the tree holds it
test("in the system's own repository, .semgrep.yml and .semgrepignore are the system's", () => {
  assert.equal(layoutOf(ROOT_TREE), 'root');
  for (const t of ANALYSERS) {
    const placed = sideOf(t, ROOT_TREE);
    assert.equal(placed.side, 'system', t);
    assert.match(placed.why, /rt#888/, t);
  }
  assert.equal(sideOf('osv-scanner.toml', ROOT_TREE).side, 'product');
});

// protects: a product's repository keeps both files on its own side, beside the system or holding its copy
test("in a product's repository, .semgrep.yml and .semgrepignore stay the product's", () => {
  assert.equal(layoutOf(NESTED_TREE), 'nested');
  assert.equal(layoutOf(COPY_TREE), 'copy');
  for (const tree of [NESTED_TREE, COPY_TREE]) for (const t of ANALYSERS) assert.equal(sideOf(t, tree).side, 'product', `${t} in ${layoutOf(tree)}`);
});

// protects: the forming side check lets #888 ride a system train here
test("the side check reads a car creating .semgrep.yml at the root as clear", () => {
  const r = sidesReport({ plan: PLAN, files: ROOT_TREE, labelsOf: () => ['rational-trains'] });
  assert.equal(r.code, EXIT.clear, r.lines.join('\n'));
  assert.ok(!r.lines.some((l) => l.startsWith('!!')), r.lines.join('\n'));
  const nested = sidesReport({ plan: PLAN, files: NESTED_TREE, labelsOf: () => ['rational-trains'] });
  assert.ok(nested.lines.some((l) => l.startsWith('!! #888')), nested.lines.join('\n'));
});

// protects: the command itself, on this repository's tree
test('touches.mjs --sides on this repository prints no !! line for #888', (t) => {
  if (layoutOf(spawnSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' }).stdout.split('\n')) !== 'root') return t.skip('a product copy, not the system repository');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sides-888-'));
  const plan = path.join(dir, 'plan.md');
  fs.writeFileSync(plan, PLAN);
  const run = spawnSync(process.execPath, [path.join(ROOT, 'train/touches.mjs'), '--sides', '--plan', plan], { cwd: ROOT, encoding: 'utf8' });
  fs.rmSync(dir, { recursive: true, force: true });
  assert.equal(run.status, EXIT.clear, run.stdout + run.stderr);
  assert.ok(!/^!!/m.test(run.stdout), run.stdout);
});
