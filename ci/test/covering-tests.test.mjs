// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { treeFiles } from '../../lib/boundary.mjs';
import { productRoot, systemPrefix, systemRoot } from '../../lib/system-root.mjs';
import { proofLines, proveSelection, REPRESENTATIVE } from '../covering-proof.mjs';
import { coveringTests, guardedModules, laneSelection, laneTests, READS_FILES } from '../covering-tests.mjs';
import { READS_FILES as SELECTOR_READS } from '../select-tests.mjs';

const SYSTEM = {
  'lib/test-names.mjs': "import { env } from './env.mjs';\nimport fs from 'node:fs';\nfs.readFileSync('lib/stand-in.mjs');\n",
  'lib/env.mjs': 'export const env = 1;\n',
  'lib/stand-in.mjs': 'export const standIn = 1;\n',
  'lib/add.mjs': 'export const add = (a, b) => a + b;\n',
  'lib/sum.mjs': "import { add } from './add.mjs';\nexport const sum = (xs) => xs.reduce(add, 0);\n",
  'lib/pkg/index.mjs': "export { add } from '../add.mjs';\n",
  'lib/other.mjs': 'export const other = 1;\n',
  'lib/run-cli.mjs': "import { execFileSync } from 'node:child_process';\nexport const run = (cli) => execFileSync('node', [cli]);\n",
  'lib/data.json': '{}\n',
  'eslint.config.mjs': 'export default [];\n',
  'ci/add-cli.mjs': "import { add } from '../lib/add.mjs';\nconsole.log(add(1, 2));\n",
  'ci/run.sh': '#!/bin/sh\nnode ci/add-cli.mjs\n',
  'ci/static/run.mjs': "const tools = ['knip'];\nfor (const t of tools) await import(`./${t}.mjs`);\n",
  'ci/static/knip.mjs': 'export const knip = 1;\n',
  'ci/static/unnamed.mjs': 'export const unnamed = 1;\n',
  'train/notes.mjs': "export const DIR = 'changelog.d';\n",
  'lib/uses-notes.mjs': "export { DIR } from '../train/notes.mjs';\n",
  'changelog.d/1230.md': '**Change:** feature\n\n- A note.\n',
  'changelog.d/README.md': 'The notes.\n',
  'ci/test/add.test.mjs': "import { add } from '../../lib/add.mjs';\n",
  'ci/test/sum.test.mjs': "import {\n  sum,\n} from '../../lib/sum.mjs';\n",
  'ci/test/pkg.test.mjs': "import { add } from '../../lib/pkg';\n",
  'ci/test/reads.test.mjs': "import fs from 'node:fs';\nfs.readFileSync('out.json');\n",
  'ci/test/cli.test.mjs': "import { run } from '../../lib/run-cli.mjs';\nrun('ci/add-cli.mjs');\n",
  'ci/test/script.test.mjs': "import { execFileSync } from 'node:child_process';\nexecFileSync('sh', ['ci/run.sh']);\n",
  'ci/test/comment.test.mjs': "// once ran ci/add-cli.mjs\nimport fs from 'node:fs';\n",
  'ci/test/helpers/spawn.mjs': "import { spawnSync } from 'node:child_process';\nexport const spawn = (f) => spawnSync('node', [f]);\n",
  'ci/test/through-helper.test.mjs': "import { spawn } from './helpers/spawn.mjs';\n",
  'ci/test/helpers/list.mjs': "import fs from 'node:fs';\nexport const all = (dir) => fs.readdirSync(dir);\n",
  'ci/test/lists.test.mjs': "import { all } from './helpers/list.mjs';\nall('lib');\n",
  'ci/test/built.test.mjs': "import fs from 'node:fs';\nconst name = 'add';\nfs.readFileSync(`lib/${name}.mjs`);\n",
  'ci/test/bare.test.mjs': 'export {};\n',
  'ci/test/static.test.mjs': "import '../static/run.mjs';\n",
  'ci/test/notes.test.mjs': "import { DIR } from '../../train/notes.mjs';\n",
  'ci/test/fragments.test.mjs': "import fs from 'node:fs';\nfs.readFileSync('changelog.d/1.md');\n",
  'ci/test/far.test.mjs': "import { DIR } from '../../lib/uses-notes.mjs';\n",
  'ci/test/fixtures/nested.test.mjs': "import { add } from '../../../lib/add.mjs';\n",
  'cloud-reviewer/test/other.test.mjs': "import { other } from '../../lib/other.mjs';\n",
};
const LANE = Object.keys(SYSTEM).filter((f) => /^(?:ci|cloud-reviewer)\/test\/[^/]+\.test\.mjs$/.test(f)).toSorted();
const UNBOUNDED = ['ci/test/built.test.mjs', 'ci/test/lists.test.mjs'];
const tree = (/** @type {Record<string, string>} */ files) => ({ files: Object.keys(files), read: (/** @type {string} */ f) => files[f] ?? null });
const system = (/** @type {string} */ file, extra = {}, files = SYSTEM) => coveringTests({ file, suite: 'system', prefix: '', ...tree(files), ...extra });
const sorted = (/** @type {string[]} */ paths) => paths.toSorted();
const plus = (/** @type {string[]} */ paths) => [...paths, ...UNBOUNDED].toSorted();

// protects: a module maps to the tests that import, run or read it by name, never to every test that reads some file (#1230)
test('#1230 a module maps to the tests that import it, run it by name or through a script, and the unbounded ones', () => {
  const add = system('lib/add.mjs');
  assert.deepEqual([add.scope, sorted(add.paths)], ['covering', plus(['ci/test/add.test.mjs', 'ci/test/cli.test.mjs', 'ci/test/pkg.test.mjs', 'ci/test/script.test.mjs', 'ci/test/sum.test.mjs'])]);
  assert.ok(add.paths.includes('ci/test/cli.test.mjs'), 'a test that reads nothing itself names the CLI a helper runs');
  for (const left of ['ci/test/reads.test.mjs', 'ci/test/through-helper.test.mjs', 'ci/test/comment.test.mjs', 'ci/test/bare.test.mjs', 'cloud-reviewer/test/other.test.mjs', 'ci/test/fixtures/nested.test.mjs']) {
    assert.ok(!add.paths.includes(left), `${left}: no import, name or listing reaches it`);
  }
  assert.deepEqual(sorted(system('lib/other.mjs').paths), plus(['cloud-reviewer/test/other.test.mjs']));
  assert.deepEqual(sorted(system('ci/static/knip.mjs').paths), plus(['ci/test/static.test.mjs']), 'a computed import loads the module it names by stem');
  assert.deepEqual(sorted(system('ci/static/unnamed.mjs').paths), UNBOUNDED, 'and not one it never names');
  assert.deepEqual(sorted(system('lib/stand-in.mjs').paths), UNBOUNDED, "the setup's own reads are its stand-ins, not every test's");
  assert.equal(system('ci/test/add.test.mjs').paths.includes('ci/test/add.test.mjs'), true, 'a changed test runs itself');
});

// protects: the lanes' shared setup and its imports select every lane test, the one that never imports it too (#1230)
test('#1230 the shared setup is every lane test implicit dependency: full, and full when it cannot be resolved', () => {
  for (const file of ['lib/test-names.mjs', 'lib/env.mjs']) {
    const got = system(file);
    assert.deepEqual([got.scope, got.reason, sorted(got.paths)], ['full', `${file} is in lib/test-names.mjs's imports, which every lane test runs first`, LANE]);
    assert.ok(got.paths.includes('ci/test/bare.test.mjs'), 'a lane test with no import of the setup');
  }
  const unresolved = { ...SYSTEM, 'lib/test-names.mjs': "import { gone } from './gone.mjs';\n" };
  const missing = Object.fromEntries(Object.entries(SYSTEM).filter(([f]) => f !== 'lib/test-names.mjs'));
  for (const files of [unresolved, missing]) {
    const got = system('lib/add.mjs', {}, files);
    assert.deepEqual([got.scope, got.reason], ['full', 'lib/test-names.mjs, which every lane test runs first, or an import of it is not in the tree']);
  }
});

// protects: a car's note keeps the tests of its readers; no reader, or one in the setup, is full (#1230)
test("#1230 a car's note maps to the tests that read its folder or drive a module that does; any doubt is full", () => {
  const note = system('changelog.d/1230.md');
  assert.deepEqual([note.scope, sorted(note.paths)], ['covering', plus(['ci/test/fragments.test.mjs', 'ci/test/notes.test.mjs'])]);
  assert.match(note.reason, /one of the 2 modules that do/, 'train/notes.mjs and the test that reads the folder');
  assert.ok(!note.paths.includes('ci/test/far.test.mjs'), 'a test that reaches a reader only through another module feeds it nothing of its own');
  const unread = Object.fromEntries(Object.entries(SYSTEM).filter(([f]) => !['train/notes.mjs', 'lib/uses-notes.mjs', 'ci/test/fragments.test.mjs', 'ci/test/notes.test.mjs', 'ci/test/far.test.mjs'].includes(f)));
  /** @type {[import('../covering-tests.mjs').Covering, string][]} */
  const cases = [
    [system('changelog.d/1230.md', {}, unread), "changelog.d/1230.md is a car's note, and no module of the system names its folder"],
    [system('changelog.d/1230.md', {}, { ...SYSTEM, 'lib/env.mjs': "export const env = 'changelog.d';\n" }), "changelog.d/1230.md is a car's note, and lib/env.mjs, which every lane test runs first, names its folder"],
    [system('changelog.d/README.md'), 'changelog.d/README.md is not a module: a test reads it, which no import shows'],
  ];
  for (const [got, reason] of cases) assert.deepEqual([got.scope, got.reason], ['full', reason]);
  const app = coveringTests({ ...tree({ 'changelog.d/1230.md': 'x\n', 'web/src/a.js': 'export {};\n' }), file: 'changelog.d/1230.md', suite: 'app', appDir: 'web' });
  assert.equal(app.scope, 'full', "the app's Vitest has no reader rule");
});

test('#750 an uncertain file maps to the whole applicable suite', () => {
  /** @type {[import('../covering-tests.mjs').Covering, string][]} */
  const cases = [
    [system('lib/gone.mjs'), 'lib/gone.mjs is not in the tree'],
    [system('lib/data.json'), 'lib/data.json is not a module: a test reads it, which no import shows'],
    [system('eslint.config.mjs'), 'eslint.config.mjs is a config: a tool reads it, which no import shows'],
    [system('lib/add.mjs', { triggers: ['add.mjs'] }), 'lib/add.mjs changed, and add.mjs makes a run full'],
  ];
  for (const [got, reason] of cases) assert.deepEqual([got.scope, got.reason, sorted(got.paths)], ['full', reason, LANE]);

  const copy = tree({ ...Object.fromEntries(Object.entries(SYSTEM).map(([f, text]) => [`rational-trains/${f}`, text])), 'src/add.mjs': 'export {};\n' });
  const inProduct = (/** @type {string} */ file) => coveringTests({ file, suite: 'system', prefix: 'rational-trains/', ...copy });
  const product = inProduct('src/add.mjs');
  assert.deepEqual([product.scope, product.reason, sorted(product.paths)], ['full', "src/add.mjs is outside the system: its tests read the product's files, which no import shows", LANE.map((f) => `rational-trains/${f}`)]);
  assert.deepEqual(inProduct('rational-trains/lib/add.mjs').paths, system('lib/add.mjs').paths.map((f) => `rational-trains/${f}`), "the system's copy in a product is read the same");
  assert.equal(inProduct('rational-trains/changelog.d/1230.md').scope, 'covering', "and so is its car's note");
});

test("#750 the app's file goes to vitest related with the affected selector's guarded modules beside it", () => {
  const app = tree({
    'web/src/a.js': 'export const a = 1;\n',
    'web/src/a.test.js': "import { a } from './a';\n",
    'web/src/docs.test.js': "import fs from 'node:fs';\n",
    'web/src/doctrine/rule.js': 'export const rule = 1;\n',
    'web/vite.config.mjs': "import fs from 'node:fs';\n",
    'support/readCase.js': "import { readFileSync } from 'node:fs';\n",
    'support/own.test.js': "import fs from 'node:fs';\n",
  });
  const options = { ...app, suite: /** @type {const} */ ('app'), appDir: 'web', always: ['src/doctrine/**'] };
  const a = coveringTests({ ...options, file: 'web/src/a.js' });
  assert.deepEqual([a.scope, a.paths], ['covering', ['web/src/a.js', 'web/src/docs.test.js', 'web/src/doctrine/rule.js', 'support/readCase.js']]);
  assert.deepEqual(a.paths.slice(1), guardedModules({ ...app, appDir: 'web', globs: ['src/doctrine/**'] }), "the selector's rule, read once");
  const config = coveringTests({ ...options, file: 'web/vite.config.mjs' });
  assert.deepEqual([config.scope, config.paths], ['full', []], 'the whole suite: vitest run with no file');
  assert.equal(SELECTOR_READS, READS_FILES, 'the selector and the covering tests read one guard');
});

const entry = (/** @type {string} */ p, extra = {}) => ({ path: p, suite: 'ci', component: null, target: null, files: [p], dirs: [], opaque: [], exit: 0, bounded: true, ...extra });
const MAP = [entry('ci/test/built.test.mjs', { files: ['ci/test/built.test.mjs', 'lib/add.mjs', 'ci/static/knip.mjs', 'train'] }), entry('ci/test/lists.test.mjs', { dirs: ['lib'] })];
/** @returns {import('../covering-tests.mjs').Reach} */
const reachOf = (entries = MAP, differ = /** @type {string[]} */ ([]), added = /** @type {string[]} */ ([])) => ({ commit: 'abcdef0123456789', tests: new Map(entries.map((e) => [e.path, e])), differ, added: new Set(added) });
const mapped = (/** @type {string} */ file, reach = reachOf()) => system(file, { reach });

// protects: a change no measured reach holds skips the unbounded tests the map bounds, and the lanes say how many (#1512)
test('#1512 a change outside both reaches skips both unbounded tests, and the reason counts them', () => {
  const got = mapped('ci/static/unnamed.mjs');
  assert.deepEqual([got.scope, got.paths, got.reach], ['covering', [], { skipped: UNBOUNDED, unbounded: 2 }]);
  assert.match(got.reason, /and every unbounded one the reach map keeps$/);
  const lanes = laneSelection({ changed: ['ci/static/unnamed.mjs'], prefix: '', ...tree(SYSTEM), reach: reachOf() });
  assert.deepEqual(lanes, { scope: 'affected', reason: 'the tests that import, run or read it, and every unbounded one the reach map keeps: ci/static/unnamed.mjs; 2 unbounded tests skipped by the reach map of abcdef01', total: LANE.length, reviewer: [], ci: [], reach: { commit: 'abcdef0123456789', skipped: 2, kept: 0 } });
  assert.deepEqual(mapped('lib/add.mjs').paths, system('lib/add.mjs').paths, 'in both reaches: the graph\'s tests and both unbounded ones');
});

// protects: a test whose measured files or listed folders hold the change runs (#1512)
test('#1512 a change in one test\'s files or under its dirs keeps that one, an added file under a tested folder too', () => {
  assert.deepEqual(sorted(mapped('ci/static/knip.mjs').paths), ['ci/test/built.test.mjs', 'ci/test/static.test.mjs'], 'in built.test.mjs\'s files');
  assert.deepEqual(sorted(mapped('lib/other.mjs').paths), ['ci/test/lists.test.mjs', 'cloud-reviewer/test/other.test.mjs'], 'under lists.test.mjs\'s dirs');
  const notes = { ...SYSTEM, 'train/new.mjs': 'export const n = 1;\n' };
  const kept = system('train/new.mjs', { reach: reachOf(MAP, [], ['train/new.mjs']) }, notes);
  assert.deepEqual(kept.paths, ['ci/test/built.test.mjs'], 'added under train/, a folder built.test.mjs tested');
  assert.deepEqual(system('train/new.mjs', { reach: reachOf() }, notes).paths, [], 'a modified file under a tested folder does not reach it');
});

// protects: a merged change since the map's commit in a test's reach, its own file or its imports keeps it until a newer map (#1512)
test('#1512 a file that differs between the map\'s commit and the head, in a test\'s reach, keeps it', () => {
  /** @type {[string[], string[], string[]][]} */
  const cases = [
    [['ci/static/knip.mjs'], [], ['ci/test/built.test.mjs']],
    [['lib/data.json'], [], ['ci/test/lists.test.mjs']],
    [['ci/test/lists.test.mjs'], [], ['ci/test/lists.test.mjs']],
    [['ci/test/helpers/list.mjs'], [], ['ci/test/lists.test.mjs']],
    [['lib/env.mjs'], [], UNBOUNDED],
    [['train/gone.mjs'], ['train/gone.mjs'], ['ci/test/built.test.mjs']],
    [['train/notes.mjs', 'docs/x.md'], [], []],
  ];
  for (const [differ, added, kept] of cases) assert.deepEqual(sorted(mapped('ci/static/unnamed.mjs', reachOf(MAP, differ, added)).paths), kept, differ.join(', '));
});

// protects: only a measured, passing, bounded entry of the test's own identity stands for it (#1512)
test('#1512 a test the map marks opaque, failed or missing, or an entry of another suite or target, is kept', () => {
  const [built, lists] = MAP;
  /** @type {[string, ReturnType<typeof entry>[]][]} */
  const cases = [
    ['opaque', [built, { ...lists, opaque: ['bash'], bounded: false }]],
    ['failed', [built, { ...lists, exit: 1, bounded: false }]],
    ['bounded with no exit', [built, { ...lists, exit: null }]],
    ['missing', [built]],
    ['another suite', [built, { ...lists, suite: 'reviewer' }]],
    ['a target', [built, { ...lists, target: 'web' }]],
  ];
  for (const [why, entries] of cases) assert.deepEqual(mapped('ci/static/unnamed.mjs', reachOf(entries)).paths, ['ci/test/lists.test.mjs'], why);
});

// protects: the mutator and every caller with no map get exactly what they got before #1512
test('#1512 no reach passed gives today\'s result, byte for byte', () => {
  for (const file of Object.keys(SYSTEM)) {
    const plain = JSON.stringify(system(file));
    assert.equal(plain, JSON.stringify(system(file, { reach: undefined })), file);
    assert.ok(!plain.includes('"reach"') && !plain.includes('reach map'), file);
  }
  const none = laneSelection({ changed: ['lib/other.mjs'], prefix: '', ...tree(SYSTEM) });
  assert.deepEqual(none, { scope: 'affected', reason: 'the tests that import, run or read it, and every unbounded one: lib/other.mjs', total: LANE.length, reviewer: ['cloud-reviewer/test/other.test.mjs'], ci: ['ci/test/lists.test.mjs', 'ci/test/built.test.mjs'] });
  const noMap = laneSelection({ changed: ['lib/other.mjs'], prefix: '', ...tree(SYSTEM), reach: { none: 'no test-reach.json is recorded on this machine' } });
  assert.deepEqual(noMap, { ...none, reason: `${none.reason}; reach: no map (no test-reach.json is recorded on this machine)` });
});

// protects: on this checkout, a one-module change with its note stays under the share #1229 adopts, the setup stays full (#1230)
test('#1230 the proof on the real checkout: each representative module with its note under the fallback share', () => {
  const root = productRoot();
  const prefix = systemPrefix();
  const files = treeFiles(root);
  const read = (/** @type {string} */ f) => (fs.existsSync(path.join(root, f)) ? fs.readFileSync(path.join(root, f), 'utf8') : null);
  const proof = proveSelection({ files, read, share: 0.55, prefix });
  assert.equal(proof.total, laneTests(files, prefix).length, "the denominator is the checkout's own");
  assert.deepEqual(
    proof.rows.filter((r) => !r.below),
    [],
    proofLines(proof).join('\n')
  );
  assert.deepEqual(proof.rows.map((r) => r.module), REPRESENTATIVE.map((m) => `${prefix}${m}`));
  const env = coveringTests({ file: `${prefix}lib/env-names.mjs`, suite: 'system', files, read, prefix });
  assert.deepEqual([env.scope, env.paths.length], ['full', proof.total], 'the setup imports lib/env-names.mjs: full');
  for (const share of [0, 1, Number.NaN]) assert.throws(() => proveSelection({ files: [], read, share }), /strictly between 0 and 1/);
});

// protects: the proof's command asks for its share and prints the threshold and the counts (#1230)
test('#1230 the proof command: the share is required, the threshold and each count printed', () => {
  const cli = path.join(systemRoot(), 'ci/covering-proof.mjs');
  assert.throws(() => execFileSync(process.execPath, [cli], { encoding: 'utf8', stdio: 'pipe' }), /--fallback-share takes a share strictly between 0 and 1, not NaN/);
  const out = execFileSync(process.execPath, [cli, '--fallback-share', '0.55', '--module', 'train/car-result.mjs'], { encoding: 'utf8' });
  assert.match(out, /^threshold: under 0\.55 of (\d+) lane test files, \d+\nbelow: (?:rational-trains\/)?train\/car-result\.mjs with (?:rational-trains\/)?changelog\.d\/0\.md, \d+ of \1 /);
});
