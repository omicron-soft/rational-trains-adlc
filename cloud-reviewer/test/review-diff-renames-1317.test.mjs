import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MAX_DIFF_CHARS, buildDiff, listFiles } from '../lib/diff.mjs';
import { changedReads, gateRun } from '../claude-pr.mjs';

// A throwaway repository; `diff.renames` is off in it, so rename detection is
// the code's own and not this machine's git default.
const fixture = () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'diff-1317-'));
  const git = (...args) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { cwd, encoding: 'utf8' }).trim();
  git('init', '-q');
  git('config', 'diff.renames', 'false');
  const write = (rel, text) => {
    fs.mkdirSync(path.dirname(path.join(cwd, rel)), { recursive: true });
    fs.writeFileSync(path.join(cwd, rel), text);
  };
  const commit = () => {
    git('add', '-A');
    git('commit', '-q', '-m', 'x');
    return git('rev-parse', 'HEAD');
  };
  // git mv wants the new folder to exist.
  const move = (from, to) => {
    fs.mkdirSync(path.dirname(path.join(cwd, to)), { recursive: true });
    git('mv', from, to);
  };
  return { cwd, git, write, move, commit, done: () => fs.rmSync(cwd, { recursive: true, force: true }) };
};

// A module big enough that a whole one is a twelfth of the cap.
const module = (name) => Array.from({ length: Math.ceil(MAX_DIFF_CHARS / 12 / 60) }, (_, i) => `export const ${name}${i} = '${String(i).padStart(40, '0')}';`).join('\n') + '\n';

const N = 14;
const moveRepo = () => {
  const r = fixture();
  for (let i = 0; i < N; i++) {
    r.write(`src/pages/holdings/m${i}.js`, module(`m${i}_`));
    r.write(`src/pages/p${i}/index.js`, `import { m${i}_0 } from '../holdings/m${i}.js';\nexport default m${i}_0;\n`);
  }
  const base = r.commit();
  for (let i = 0; i < N; i++) {
    r.move(`src/pages/holdings/m${i}.js`, `src/shared/domain/holdings/m${i}.js`);
    r.write(`src/pages/p${i}/index.js`, `import { m${i}_0 } from '../../shared/domain/holdings/m${i}.js';\nexport default m${i}_0;\n`);
  }
  return { ...r, base, head: r.commit() };
};

test('a move PR of N files fits the cap and lists every moved file as included', () => {
  const r = moveRepo();
  try {
    assert.ok(N * module('m0_').length > MAX_DIFF_CHARS);
    const d = buildDiff(r.cwd, r.base, r.head);
    const moved = Array.from({ length: N }, (_, i) => `src/shared/domain/holdings/m${i}.js`);
    for (const f of moved) assert.ok(d.included.includes(f), f);
    assert.deepEqual(d.omitted, []);
    assert.equal(d.included.length, 2 * N);
    assert.ok(!d.included.some((f) => f.startsWith('src/pages/holdings/')));
    assert.equal((d.diff.match(/^similarity index 100%$/gm) ?? []).length, N);
    assert.match(d.diff, /^rename from src\/pages\/holdings\/m0\.js\nrename to src\/shared\/domain\/holdings\/m0\.js$/m);
    assert.doesNotMatch(d.diff, /^\+export const m0_0 /m);
    assert.ok(d.diff.length < MAX_DIFF_CHARS / 4, `${d.diff.length}`);
  } finally {
    r.done();
  }
});

test('a near-rename shows only its change, under the new path', () => {
  const r = fixture();
  try {
    r.write('src/old/calc.js', module('c_'));
    const base = r.commit();
    r.move('src/old/calc.js', 'src/new/calc.js');
    r.write('src/new/calc.js', module('c_').replace("export const c_3 = '", "export const c_3 = 'changed"));
    const head = r.commit();
    const d = buildDiff(r.cwd, base, head);
    assert.deepEqual(d.included, ['src/new/calc.js']);
    assert.match(d.diff, /^rename from src\/old\/calc\.js$/m);
    assert.match(d.diff, /^\+export const c_3 = 'changed/m);
    assert.equal((d.diff.match(/^\+export/gm) ?? []).length, 1);
    assert.equal((d.diff.match(/^-export/gm) ?? []).length, 1);
  } finally {
    r.done();
  }
});

test('a source file moved to a filtered name is still shown; a fixture moved among fixtures is skipped', () => {
  const r = fixture();
  try {
    r.write('src/auth.js', 'export const guard = (u) => {\n  if (!u) throw new Error("no user");\n  return u;\n};\n'.repeat(4));
    r.write('src/test/fixtures/a.json', '{\n  "user": "a",\n  "role": "admin"\n}\n'.repeat(4));
    const base = r.commit();
    r.move('src/auth.js', 'src/test/fixtures/auth.js');
    r.move('src/test/fixtures/a.json', 'src/test/fixtures/b.json');
    const head = r.commit();
    const d = buildDiff(r.cwd, base, head);
    assert.deepEqual(d.included, ['src/test/fixtures/auth.js']);
    assert.match(d.diff, /^rename from src\/auth\.js$/m);
    assert.deepEqual(d.skipped, ['src/test/fixtures/b.json']);
  } finally {
    r.done();
  }
});

test("the read gate counts a read of a renamed file's new path", () => {
  const r = moveRepo();
  try {
    const { included } = buildDiff(r.cwd, r.base, r.head);
    const { readable, read } = changedReads(included, listFiles(r.cwd), ['src/shared/domain/holdings/m5.js', 'src/pages/holdings/m5.js', 'README.md']);
    assert.equal(readable.length, 2 * N);
    assert.deepEqual(read, ['src/shared/domain/holdings/m5.js']);
    const gate = gateRun({ run: { code: 0 }, ev: { error: null, succeeded: 1 }, answer: 'NO FINDINGS', readable, read, checkout: r.cwd, allFiles: listFiles(r.cwd), baseFiles: [] });
    assert.equal(gate.gate, 'PASS (no findings)');
    const old = changedReads(included, listFiles(r.cwd), ['src/pages/holdings/m5.js']);
    assert.deepEqual(old.read, []);
    assert.match(gateRun({ run: { code: 0 }, ev: { error: null, succeeded: 1 }, answer: 'NO FINDINGS', readable: old.readable, read: old.read, checkout: r.cwd, allFiles: listFiles(r.cwd), baseFiles: [] }).gate, new RegExp(`^FAIL \\(read none of the ${2 * N} changed files\\)$`));
  } finally {
    r.done();
  }
});
