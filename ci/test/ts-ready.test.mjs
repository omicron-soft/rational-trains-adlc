import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { compareFile, findEspree } from '../static/comment-only.mjs';
import { SYSTEM_DIR } from '../static/ratchet.mjs';
import { context } from '../static/run.mjs';
import { run as rtMaxLines } from '../static/rt-max-lines.mjs';
import { bodyReaders } from '../../lib/body-readers.mjs';
import { product } from '../../lib/product.mjs';
import { envReads, readProblems } from '../../lib/settings-page.mjs';
import { productRoot, systemPrefix } from '../../lib/system-root.mjs';

const FIXTURES = fileURLToPath(new URL('fixtures/ts-ready/', import.meta.url));
const fixture = (name) => fs.readFileSync(path.join(FIXTURES, name), 'utf8');
const root = productRoot();
const system = (rel) => fs.readFileSync(path.join(root, SYSTEM_DIR, rel), 'utf8');
const APP_MODULES = path.join(root, product().appDir, 'node_modules');
const RT = systemPrefix();

const made = [];
const tmp = (prefix) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  made.push(dir);
  return dir;
};
after(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});
function plant(dir, files) {
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), text);
  }
  return dir;
}
const lines = (n, line) => Array.from({ length: n }, (_, i) => line(i)).join('\n');

let espree = null;
let noEspree = false;
try {
  espree = findEspree(root, product().appDir).espree;
} catch (error) {
  noEspree = String(error.message);
}

test('settings-page: a .ts reads the environment as its .mjs twin, through `!` and a typed constant, at the same lines', () => {
  const ts = envReads(plant(tmp('rt-ts-env-'), { [`${RT}lib/reads.ts`]: fixture('settings.ts') }));
  const js = envReads(plant(tmp('rt-ts-env-'), { [`${RT}lib/reads.mjs`]: fixture('settings.mjs') }));
  assert.deepEqual([...ts].map(([name, where]) => [name, where.replace('.ts:', '.mjs:')]), [...js]);
  const problems = readProblems(ts, { notSettings: [] }).map((p) => p.split(' from the environment')[0]);
  assert.deepEqual(problems, [`${RT}lib/reads.ts:4 reads TS_READY_DOT_KNOB`, `${RT}lib/reads.ts:5 reads TS_READY_QUOTED_KNOB`, `${RT}lib/reads.ts:7 reads TS_READY_CONST_KNOB`]);
  assert.equal(ts.get('RT_SONNET_TIMEOUT_SECONDS'), `${RT}lib/reads.ts:6`, 'a registered read through a typed constant passes');
});

// protects: [1814-0be2b9] a cast on the environment object hides no read from the settings check
test('settings-page: a read through a cast, (process.env as NodeJS.ProcessEnv).NAME, is a read of NAME', () => {
  const dir = plant(tmp('rt-ts-cast-'), { [`${RT}lib/cast.ts`]: "const env = process.env;\nexport const a = (process.env as NodeJS.ProcessEnv).TS_CAST_DOT;\nexport const b = (env as Record<string, string>)['TS_CAST_QUOTED'];\n" });
  assert.deepEqual([...envReads(dir)], [['TS_CAST_DOT', `${RT}lib/cast.ts:2`], ['TS_CAST_QUOTED', `${RT}lib/cast.ts:3`]]);
});

test('body-readers: a .ts that fetches a body and imports a reader is found as its .mjs twin is', () => {
  const dir = plant(tmp('rt-ts-body-'), { [`${RT}train/body.ts`]: fixture('body.ts'), [`${RT}train/twin.mjs`]: fixture('body.mjs') });
  assert.deepEqual([...bodyReaders(dir)], [[`${RT}train/body.ts`, ['fetch', 'reader']], [`${RT}train/twin.mjs`, ['fetch', 'reader']]]);
});

test('comment-only: a .ts fails where its .mjs twin fails, and on the type change the twin cannot make', { skip: noEspree }, () => {
  for (const name of ['comment-only.ts', 'comment-only.mjs']) {
    const base = fixture(name);
    assert.equal(compareFile(name, base, base.replace('// the area of a strip', '// width times scale'), espree), null, name);
    assert.equal(compareFile(name, base, base.replace('= 1', '= 2'), espree), 'line 5: Numeric "1" became Numeric "2"', name);
  }
  const typed = fixture('comment-only.ts');
  assert.equal(compareFile('comment-only.ts', typed, typed.replace('width: number', 'width: string'), espree), 'line 2: Identifier "number" became Identifier "string"');
});

test('rt-max-lines: the runtime lines of a .ts count at their own line, its erased types do not, an enum is one eslint/fatal (real ESLint)', async () => {
  const dir = plant(tmp('rt-ts-lines-'), {
    'eslint.config.mjs': system('eslint.config.mjs'),
    'lib/strip-types.mjs': system('lib/strip-types.mjs'),
    'long.ts': `interface Row {\n  id: number;\n}\n${lines(801, (i) => `export const v${i}: Row = { id: ${i} };`)}\n`,
    'long.mjs': `// interface Row {\n//   id: number;\n// }\n${lines(801, (i) => `export const v${i} = { id: ${i} };`)}\n`,
    'types.ts': `export interface Wide {\n${lines(900, (i) => `  f${i}: string;`)}\n}\nexport type Name = string;\nexport const first = (w: Wide): Name => w.f0;\n`,
    'enum.ts': 'export enum Kind { A }\n',
  });
  const ctx = context({ tool: 'rt-max-lines', root, tmp: tmp('rt-ts-lines-out-') });
  const exec = ctx.exec;
  ctx.exec = (cmd, args, options) => exec(cmd, args, { ...options, cwd: dir });
  const got = await rtMaxLines(ctx);
  const named = got.findings.filter((f) => f.file).map((f) => [f.rule, path.basename(f.file), f.line]);
  assert.deepEqual(named.sort(), [['eslint/fatal', 'enum.ts', undefined], ['max-lines', 'long.mjs', 804], ['max-lines', 'long.ts', 804]]);
});

test('a product copy without TypeScript: ESLint and espree from the app read a .ts, the config importing only node: and its helper', () => {
  const imports = (text) => [...text.matchAll(/^\s*import\s[^'"]*['"]([^'"]+)['"]/gm)].map((m) => m[1]);
  assert.deepEqual(imports(system('eslint.config.mjs')), ['./lib/strip-types.mjs']);
  assert.deepEqual(imports(system('lib/strip-types.mjs')).filter((s) => !s.startsWith('node:')), []);

  const dir = tmp('rt-ts-product-');
  const rt = plant(path.join(dir, 'rational-trains'), {
    'eslint.config.mjs': system('eslint.config.mjs'),
    'lib/strip-types.mjs': system('lib/strip-types.mjs'),
    'train/long.ts': `type Id = number;\n${lines(801, (i) => `export const v${i}: Id = ${i};`)}\n`,
  });
  fs.mkdirSync(path.join(dir, 'app/node_modules'), { recursive: true });
  fs.symlinkSync(path.join(APP_MODULES, 'eslint'), path.join(dir, 'app/node_modules/eslint'));
  const lint = spawnSync(process.execPath, [path.join(dir, 'app/node_modules/eslint/bin/eslint.js'), '.', '--no-inline-config', '--format', 'json'], { cwd: rt, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: dir } });
  const results = JSON.parse(lint.stdout || '[]');
  assert.deepEqual(results.flatMap((r) => r.messages.map((m) => [path.relative(rt, r.filePath), m.ruleId, m.line])), [['train/long.ts', 'max-lines', 802]], lint.stderr);

  const found = findEspree(dir, 'app');
  assert.match(found.from, /^espree \S+ from app via eslint$/);
  assert.match(compareFile('a.ts', 'let a: number;\n', 'let a: string;\n', found.espree), /^line 1: Identifier "number" became Identifier "string"$/);
});

test('a .mjs that imports a .ts value, the .ts importing a type, runs under node --test with no flag', () => {
  const run = spawnSync(process.execPath, ['--test', path.join(FIXTURES, 'mixed/mixed.test.mjs')], { encoding: 'utf8', env: { PATH: process.env.PATH } });
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.match(run.stdout, /ℹ pass 1\n/);
});

const TSC = path.join(APP_MODULES, '.bin', 'tsc');

test('verbatimModuleSyntax: a type imported without `type` fails tsc; with it, it passes', { skip: !fs.existsSync(TSC) && 'no tsc in this checkout' }, () => {
  const dir = plant(tmp('rt-ts-tsc-'), {
    'tsconfig.json': system('tsconfig.json'),
    'package.json': system('package.json'),
    'lib/shape.ts': fixture('mixed/shape.ts'),
    'lib/uses.ts': fixture('mixed/uses.ts'),
    'lib/bare.ts': fixture('mixed/uses.ts').replace('type Shape', 'Shape'),
  });
  fs.symlinkSync(path.join(root, 'node_modules'), path.join(dir, 'node_modules'));
  const run = spawnSync(TSC, ['-p', 'tsconfig.json', '--noEmit', '--pretty', 'false'], { cwd: dir, encoding: 'utf8' });
  assert.deepEqual(run.stdout.trim().split('\n').map((l) => l.replace(/^(\S+)\((\d+),\d+\): error (TS\d+):.*$/, '$1:$2 $3')), ['lib/bare.ts:1 TS1484']);
});
