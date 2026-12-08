// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { globTest, lineOf, main, READS_FILES, select, SELECTION_FILE } from '../select-tests.mjs';
import { testTiers } from '../../lib/product.mjs';
import { loadSettings, PRODUCT_FILE } from '../../lib/settings.mjs';
import { systemPrefix } from '../../lib/system-root.mjs';

process.env.GIT_CONFIG_GLOBAL = '/dev/null';
process.env.GIT_CONFIG_NOSYSTEM = '1';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const NO_PROBES = { metadata: () => null, gcloud: () => null, gitRemote: () => null };
const SYSTEM_TRIGGERS = ['package.json', 'pnpm-lock.yaml', 'package-lock.json', 'yarn.lock', 'npm-shrinkwrap.json', '.env*', 'pnpm-workspace.yaml', '.npmrc', '.pnpmfile.cjs', '*.config.*', 'tsconfig*.json', 'jsconfig*.json', 'cloud-test.sh', 'run-tests.sh', 'test-runner.Dockerfile', 'cloudbuild-tests.yaml', 'select-tests.mjs', 'run-scope.mjs', 'covering-tests.mjs'];
const TIERS = { scope: 'affected', reason: 'RT_TEST_SCOPE in the environment', always: ['src/doctrine/**'], triggers: [...SYSTEM_TRIGGERS, 'src/setup/**', '**/__mocks__/**'] };
const TREE = {
  'package.json': '{}\n',
  'web/package.json': '{ "name": "web" }\n',
  'web/vite.config.mjs': "import fs from 'node:fs';\nexport default {};\n",
  'web/src/a.js': 'export const a = 1;\n',
  'web/src/a.test.js': "import { a } from './a';\n",
  'web/src/docs.test.js': "import fs from 'node:fs';\nfs.readFileSync('../../docs/page.md', 'utf8');\n",
  'web/src/content.js': "export const faq = import.meta.glob('./faq/*.md', { query: '?raw' });\n",
  'web/src/faq/one.md': 'one\n',
  'web/src/doctrine/allowlist.js': 'export const allow = [];\n',
  'web/src/doctrine/words.test.js': "import { allow } from './allowlist';\n",
  'web/src/setup/helpers.js': 'export const h = 1;\n',
  'docs/page.md': 'a page\n',
  'support/tool.config.js': "import fs from 'node:fs';\n",
};

const git = (/** @type {string} */ cwd, /** @type {string[]} */ ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const write = (/** @type {string} */ dir, /** @type {Record<string, string>} */ files) => {
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), text);
  }
};
const commitAll = (/** @type {string} */ dir, /** @type {string} */ message) => {
  git(dir, 'add', '-A');
  git(dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-qm', message);
};

/** The made-up product's repository, on a car branch cut from main's one commit. @param {import('node:test').TestContext} t */
function repo(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-1823-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  git(dir, 'init', '-q', '-b', 'main');
  write(dir, TREE);
  commitAll(dir, 'base');
  const base = git(dir, 'rev-parse', 'HEAD');
  git(dir, 'checkout', '-q', '-b', 'car');
  return { dir, base };
}
/** The flag context cloud-test.sh would have written for the car now. @param {string} dir @param {string} base */
const contextOf = (dir, base) => ({ head: git(dir, 'rev-parse', 'HEAD'), base: { ref: 'origin/train/9.9', from: 'PR #1', mergeBase: base } });
const pick = (/** @type {any} */ dir, /** @type {any} */ base, tiers = TIERS) => select({ context: contextOf(dir, base), tiers, appDir: 'web', root: dir });

test('#1823 a doctrine-only change is affected, with the always list; uncommitted and untracked files count', (t) => {
  const { dir, base } = repo(t);
  write(dir, { 'web/src/doctrine/allowlist.js': "export const allow = ['the best month'];\n" });
  commitAll(dir, 'doctrine');
  const only = pick(dir, base);
  assert.equal(only.scope, 'affected');
  assert.deepEqual(only.base, { commit: base, ref: 'origin/train/9.9', from: 'PR #1' });
  assert.deepEqual(only.changed, ['web/src/doctrine/allowlist.js']);
  assert.deepEqual(only.always.toSorted(), ['web/src/content.js', 'web/src/docs.test.js', 'web/src/doctrine/allowlist.js', 'web/src/doctrine/words.test.js']);
  assert.equal(lineOf(only), `tests: affected (1 changed, 4 always) against origin/train/9.9 at ${base.slice(0, 8)}`);

  fs.appendFileSync(path.join(dir, 'web/src/a.js'), 'export const b = 2;\n');
  write(dir, { 'web/src/new.test.js': "import { readdirSync } from 'node:fs';\n", 'docs/new.md': 'new\n' });
  const more = pick(dir, base);
  assert.deepEqual(more.changed.toSorted(), ['docs/new.md', 'web/src/a.js', 'web/src/doctrine/allowlist.js', 'web/src/new.test.js']);
  assert.ok(more.always.includes('web/src/new.test.js'), 'a new test that reads files is found the moment it is written');

  write(dir, { 'web/src/__checks__/rule.js': "import { allow } from '../doctrine/allowlist';\n" });
  const named = pick(dir, base, { ...TIERS, always: ['src/__checks__/**'] });
  assert.ok(named.always.includes('web/src/__checks__/rule.js'), 'a file the always globs name goes over whatever its name: a Vitest include may run it');
});

test('#1823 a test that reads files is selected by the scan, not by a list', (t) => {
  const { dir, base } = repo(t);
  write(dir, {
    'web/src/a.js': 'export const a = 2;\n',
    'support/readCase.js': "import { readFileSync } from 'node:fs';\nexport const readCase = () => readFileSync('support/case.json', 'utf8');\n",
    'support/own.test.js': "import fs from 'node:fs';\n",
  });
  const s = pick(dir, base, { ...TIERS, always: [] });
  assert.deepEqual(s.always.toSorted(), ['support/readCase.js', 'web/src/content.js', 'web/src/docs.test.js'], "a reading helper outside the app is the app's tests' too");
  const reads = [
    "import fs from 'node:fs'",
    "import { readFileSync } from 'fs'",
    "const fs = require('fs')",
    "const { readFile } = await import('node:fs/promises')",
    "import { execFileSync } from 'node:child_process'",
    'const names = readdirSync(dir)',
    'if (existsSync(file)) {}',
    "import.meta.glob('./*.md')",
    "new URL('./x.json', import.meta.url)",
    "import fg from 'fast-glob'",
    "import text from './a.md?raw'",
    "import Logo from './logo.svg?react'",
    'expect(tree).toMatchSnapshot()',
    'export const load = (specifier) => import(specifier)',
    'const page = await import(`./pages/${name}.js`)',
    'const mod = require(name)',
    "const lit = await import('./locale/' + lang)",
  ];
  for (const text of reads) assert.match(text, READS_FILES, text);
  const plain = ["import { a } from './a'", 'const fsx = 1', 'expect(x).toMatchInlineSnapshot()', "screen.getByText('Delete this?')", "lazy(() => import('./pages/a'))", '// each route is lazy(() => import(...))', "require('./a')"];
  for (const text of plain) {
    assert.doesNotMatch(text, READS_FILES, text);
  }
});

test('#1823 a trigger file makes the run full', (t) => {
  const cases = [
    [{ 'web/package.json': '{ "name": "web", "private": true }\n' }, 'web/package.json changed, and package.json makes a run full'],
    [{ 'pnpm-lock.yaml': 'lockfileVersion: 9\n' }, 'pnpm-lock.yaml changed, and pnpm-lock.yaml makes a run full'],
    [{ 'web/src/setup/helpers.js': 'export const h = 2;\n' }, 'web/src/setup/helpers.js changed, and src/setup/** makes a run full'],
    [{ 'web/.env.local': 'X=1\n' }, 'web/.env.local changed, and .env* makes a run full'],
    [{ 'web/src/deep/__mocks__/api.js': 'export {};\n' }, 'web/src/deep/__mocks__/api.js changed, and **/__mocks__/** makes a run full'],
  ];
  for (const [files, reason] of cases) {
    const { dir, base } = repo(t);
    write(dir, /** @type {Record<string, string>} */ (files));
    const s = pick(dir, base);
    assert.deepEqual([s.scope, s.reason], ['full', reason]);
    assert.equal(lineOf(s), `tests: full (${reason})`);
  }
  const { dir, base } = repo(t);
  write(dir, { 'other/src/setup/helpers.js': 'export {};\n' });
  assert.equal(pick(dir, base).scope, 'affected', "a path glob is the app's: src/setup/** outside it is no trigger");

  const committed = { ...testTiers({ settings: loadSettings({ env: {}, root: null, localDir: null, probes: NO_PROBES }) }), scope: 'affected' };
  for (const [file, glob] of [['pnpm-workspace.yaml', 'pnpm-workspace.yaml'], ['.npmrc', '.npmrc'], ['web/postcss.config.cjs', '*.config.*'], ['web/tsconfig.json', 'tsconfig*.json'], [`${systemPrefix()}ci/covering-tests.mjs`, 'covering-tests.mjs']]) {
    const car = repo(t);
    write(car.dir, { [file]: 'x\n' });
    assert.equal(pick(car.dir, car.base, committed).reason, `${file} changed, and ${glob} makes a run full`);
  }
});

test('#1823 an unreadable base, a deletion or no change is full', (t) => {
  const { dir, base } = repo(t);
  write(dir, { 'web/src/a.js': 'export const a = 2;\n' });
  const full = (/** @type {any} */ context) => select({ context, tiers: TIERS, appDir: 'web', root: dir });
  assert.deepEqual(full({ base: { error: 'origin/train/9.9 is not here' } }), { version: 1, scope: 'full', reason: 'the base cannot be read: origin/train/9.9 is not here', base: null, changed: [], always: [] });
  assert.equal(full(null).reason, 'the base cannot be read');
  const missing = full({ base: { mergeBase: 'f'.repeat(40) } });
  assert.equal(missing.scope, 'full');
  assert.match(missing.reason, /^the base cannot be read: .+/);
  commitAll(dir, 'later');
  assert.match(full({ ...contextOf(dir, base), head: base }).reason, new RegExp(`^the flag context is for ${base.slice(0, 8)}, and HEAD is [0-9a-f]{8}$`));

  git(dir, 'rm', '-q', 'web/src/doctrine/allowlist.js');
  assert.equal(pick(dir, base).reason, 'web/src/doctrine/allowlist.js is deleted: vitest related cannot find the tests that imported it');
  git(dir, 'reset', '-q', 'HEAD', '--', 'web/src/doctrine/allowlist.js');
  assert.equal(pick(dir, base).scope, 'full', 'deleted from the working tree alone is deleted too');

  const clean = repo(t);
  assert.equal(pick(clean.dir, clean.base).reason, 'nothing changed against the base');
});

test('#1823 RT_TEST_SCOPE=full, or a product that cannot select, is full', (t) => {
  const { dir, base } = repo(t);
  write(dir, { 'web/src/a.js': 'export const a = 2;\n' });
  const full = testTiers({ settings: loadSettings({ env: { RT_TEST_SCOPE: 'full' }, root: null, repoRoot: path.join(HERE, 'fixtures', 'blank-product'), localDir: null, probes: NO_PROBES }) });
  const shipped = pick(dir, base, full);
  assert.deepEqual([shipped.scope, shipped.changed, shipped.always], ['full', [], []]);
  assert.match(shipped.reason, /^RT_TEST_SCOPE=full in the environment$/);
  const cannot = 'RT_TEST_REPORT=none: the product cannot select its tests';
  assert.equal(pick(dir, base, { ...TIERS, scope: 'full', reason: cannot }).reason, cannot);
});

test("#1823 the triggers of every level add up: the environment's never hides the product's", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-1823-product-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.cpSync(path.join(HERE, 'fixtures', 'blank-product'), dir, { recursive: true });
  fs.appendFileSync(path.join(dir, PRODUCT_FILE), '\nRT_TEST_FULL_TRIGGERS=b.js\n');
  const settings = loadSettings({ env: { RT_TEST_FULL_TRIGGERS: 'a.js package.json' }, root: null, repoRoot: dir, localDir: null, probes: NO_PROBES });
  assert.deepEqual(testTiers({ settings }).triggers, [...SYSTEM_TRIGGERS, 'b.js', 'a.js']);
});

test('#1823 a glob of the test settings', () => {
  const at = (/** @type {string} */ glob, /** @type {string} */ file, fromApp = file) => globTest(glob).test(file, fromApp);
  assert.ok(at('src/test/utils/**', 'src/test/utils/a.js') && at('src/test/utils/**', 'src/test/utils/x/y.js'));
  assert.ok(!at('src/test/utils/**', 'src/test/utilsx/a.js') && !at('src/test/utils/**', 'x/src/test/utils/a.js'));
  assert.ok(at('**/__mocks__/**', '__mocks__/a.js') && at('**/__mocks__/**', 'src/a/__mocks__/b/c.js'));
  assert.ok(at('**/*.generated.*', 'src/u/x.generated.json') && !at('**/*.generated.*', 'src/u/xgenerated.json'));
  assert.ok(at('src/*.js', 'src/a.js') && !at('src/*.js', 'src/a/b.js') && !at('src/*.js', 'src/a.jsx'));
  assert.ok(at('a?c.js', 'x/abc.js') && !at('x.js', 'xajs') && at('.env*', 'deep/.env.local'));
  assert.ok(!at('src/a.js', 'web/src/a.js', null), 'a path glob is not tested outside the app');
});

test('#1823 the command: --dry prints, a run writes the file and one line', async (t) => {
  const { dir } = repo(t);
  write(dir, { 'web/src/a.js': 'export const a = 2;\n' });
  const env = { ...process.env, RT_APP_DIR: 'web', RT_PRODUCT_FACTS: 'on', RT_TEST_COMMAND: 'test', RT_TEST_REPORT: 'vitest-json' };
  const run = async (/** @type {string[]} */ argv, more = {}) => {
    const out = [];
    const err = [];
    const code = await main(argv, { cwd: path.join(dir, 'web'), env: { ...env, ...more }, print: (s) => out.push(s), warn: (s) => err.push(s) });
    return { code, out: out.join('\n'), err: err.join('\n') };
  };
  const file = path.join(dir, SELECTION_FILE);
  const dry = await run(['--dry', '--scope', 'affected', '--always', 'src/doctrine/**', '--base', 'main']);
  assert.equal(dry.code, 0, dry.err);
  const selection = JSON.parse(dry.out);
  assert.deepEqual([selection.scope, selection.base.from, selection.changed], ['affected', '--base', ['web/src/a.js']]);
  assert.ok(selection.always.includes('web/src/doctrine/words.test.js'));
  assert.equal(dry.err, lineOf(selection));
  assert.ok(!fs.existsSync(file), '--dry writes nothing');

  const written = await run(['--scope', 'affected', '--always', 'src/doctrine/**', '--base', 'main']);
  assert.deepEqual([written.code, written.out], [0, lineOf(selection)]);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), selection);

  const noContext = await run(['--dry', '--scope', 'affected', '--flag-context', path.join(dir, 'missing.json')]);
  assert.match(noContext.err, /^tests: full \(the base cannot be read: ENOENT/);
  assert.equal((await run(['--dry', '--base', 'main'], { RT_TEST_SCOPE: 'full' })).err, 'tests: full (RT_TEST_SCOPE=full in the environment)');
  assert.match((await run(['--dry', '--scope', 'some', '--base', 'main'])).err, /^tests: full \(the selection could not be made: .*RT_TEST_SCOPE/);
  for (const bad of [['--bogus'], ['--dry', '--out', 'x.json'], ['--flag-context', 'x.json', '--base', 'main'], ['positional']]) {
    const r = await run(bad);
    assert.equal(r.code, 2, bad.join(' '));
    assert.ok(r.err.includes(`usage: node ${systemPrefix()}ci/select-tests.mjs`), r.err);
  }
});
