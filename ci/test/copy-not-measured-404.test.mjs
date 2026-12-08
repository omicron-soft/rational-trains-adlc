// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { COPY_FILE } from '../../lib/system-root.mjs';
import { NAMES_ENV } from '../../lib/test-names.mjs';
import { PRODUCT_FILE } from '../../lib/settings.mjs';
import { product as theProduct } from '../../lib/product.mjs';
import { read as readJscpd, readsCopy } from '../static/jscpd.mjs';
import { read as readDepcruise } from '../static/depcruise.mjs';
import { targetsOf } from '../static/semgrep.mjs';
import { runFiles, scan as scanGitleaks } from '../static/gitleaks.mjs';
import { dependabot } from '../static/deps.mjs';
import { formatBaseline, raisesOf } from '../static/ratchet.mjs';
import { shape } from '../static/run.mjs';
import { copySystem } from './fixtures/product.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const COPY = 'rational-trains/';
const APP = theProduct().appDir;
const made = [];
const tmp = (prefix) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  made.push(dir);
  return dir;
};
after(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});

/** A product holding the system as a copy (no test folders, as a copy carries none), the record written or not. */
function product({ record = true, conf = '' } = {}) {
  const dir = tmp('rt-404-product-');
  copySystem(path.join(dir, 'rational-trains'), { tests: false });
  fs.mkdirSync(path.join(dir, 'app'));
  fs.writeFileSync(path.join(dir, 'app/package.json'), JSON.stringify({ name: 'site' }));
  fs.writeFileSync(path.join(dir, PRODUCT_FILE), `RT_APP_DIR=app\nRT_QA_DIR=none\nRT_FLAG_REGISTRY=none\nRT_TEST_COMMAND=none\n${conf}`);
  if (record) fs.writeFileSync(path.join(dir, COPY_FILE), 'source example-owner/example-repo\ncommit abc1234\n');
  return dir;
}

/** `probe`, a module's text, run in `dir` as the product's own node, its printed JSON back. */
function inProduct(dir, probe, args = []) {
  fs.writeFileSync(path.join(dir, 'probe.mjs'), probe);
  const r = spawnSync(process.execPath, ['probe.mjs', ...args], { cwd: dir, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: dir, ...NAMES_ENV } });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}

const FOLDERS = `const q = await import('./rational-trains/ci/static/ratchet.mjs');
const { copyPrefix } = await import('./rational-trains/lib/system-root.mjs');
const rel = (d) => d && d.slice(process.cwd().length + 1);
console.log(JSON.stringify({ copy: copyPrefix(), isCopy: q.isCopy(), dir: rel(q.BASELINE_DIR), dirs: q.BASELINE_DIRS.map(rel), tools: q.listTools() }));`;

// protects: a product's baselines never include the copy's counts, its system-baseline/ or the copy's old folder
test('in a copy the baseline folders are the product own alone: unset, none, the old place and a folder in the copy read none', () => {
  const dir = product();
  const read = (conf) => {
    fs.writeFileSync(path.join(dir, PRODUCT_FILE), `RT_APP_DIR=app\nRT_QA_DIR=none\nRT_FLAG_REGISTRY=none\nRT_TEST_COMMAND=none\n${conf}`);
    return inProduct(dir, FOLDERS);
  };
  const none = { copy: COPY, isCopy: true, dir: null, dirs: [], tools: [] };
  assert.deepEqual(read(''), none, 'unset reads as none, never rational-trains/ci/static/baseline/');
  assert.deepEqual(read('RT_STATIC_BASELINES=none\n'), none);
  assert.deepEqual(read('RT_STATIC_BASELINES=rational-trains/ci/static/baseline\n'), none, 'a folder inside the copy is never the product own');
  fs.mkdirSync(path.join(dir, '.rational/baseline'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.rational/baseline/eslint.json'), formatBaseline({ tool: 'eslint', mode: 'report', note: null, rules: {}, reportOnly: {} }));
  assert.deepEqual(read('RT_STATIC_BASELINES=.rational/baseline\n'), { ...none, dir: '.rational/baseline', dirs: ['.rational/baseline'], tools: ['eslint'] });

  const archive = inProduct(product({ record: false }), FOLDERS);
  assert.deepEqual([archive.copy, archive.dirs, archive.tools], [null, [], []], "no record, no copy: the old place holds none, and system-baseline/ is the system's own repository's alone (#878)");
});

const STAGE = `const fs = await import('node:fs');
const r = await import('./rational-trains/ci/static/run.mjs');
const q = await import('./rational-trains/ci/static/ratchet.mjs');
const [staticDir, cases] = [process.argv[2], JSON.parse(process.argv[3])];
const out = {};
for (const [name, findings] of Object.entries(cases)) {
  fs.writeFileSync(staticDir + '/standin.behaviour.json', JSON.stringify({ version: '1', findings }));
  const reportDir = staticDir + '/../report-' + name;
  const [result] = await r.runStage({ staticDir, reportDir, log: () => {} });
  const v = q.verdict({ reportDir });
  out[name] = { total: result.total, places: result.rules.x?.places ?? [], reason: result.reason, verdict: v.verdict, tools: v.tools.map((t) => t.tool) };
}
console.log(JSON.stringify(out));`;

// protects: a finding planted in the copy never moves a product's count or verdict; one planted outside it does
test('the stage in a product with a copy: the same numbers with and without a finding inside rational-trains/', () => {
  const dir = product({ conf: 'RT_STATIC_BASELINES=.rational/baseline\n' });
  fs.mkdirSync(path.join(dir, '.rational/baseline'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.rational/baseline/standin.json'), formatBaseline({ tool: 'standin', mode: 'enforce', note: null, rules: { x: 1 }, reportOnly: {} }));
  const staticDir = path.join(dir, 'adapters');
  fs.mkdirSync(staticDir);
  fs.copyFileSync(path.join(HERE, 'fixtures/static-standin.mjs'), path.join(staticDir, 'standin.mjs'));
  const own = { rule: 'x', file: 'app/src/a.js', line: 1 };
  const got = inProduct(dir, STAGE, [staticDir, JSON.stringify({
    clean: [own],
    planted: [own, { rule: 'x', file: 'rational-trains/lib/b.mjs', line: 2 }, { rule: 'x', file: path.join(dir, 'rational-trains/ci/c.mjs'), line: 3 }, { rule: 'x', file: 'app/../rational-trains/train/d.mjs' }],
    outside: [own, { rule: 'x', file: 'app/src/e.js', line: 5 }],
  })]);
  assert.deepEqual(got.clean, { total: 1, places: ['app/src/a.js:1'], reason: null, verdict: 'PASSED', tools: ['standin'] });
  assert.deepEqual({ ...got.planted, reason: null }, got.clean);
  assert.equal(got.planted.reason, "3 findings in rational-trains/, the system's copy, left out: it is measured in its own repository");
  assert.deepEqual([got.outside.total, got.outside.verdict], [2, 'FAILED'], 'a finding outside the copy is counted');
});

test('shape() leaves the copy out only where the system is a copy, and keeps a finding with no file', () => {
  const findings = [{ rule: 'a', file: 'src/a.js' }, { rule: 'a', file: 'rational-trains/lib/b.mjs' }, { rule: 'b', count: 2 }];
  assert.deepEqual(Object.fromEntries(Object.entries(shape({ findings }, { root: '/p', copy: COPY }).rules).map(([r, v]) => [r, v.count])), { a: 1, b: 2 });
  assert.equal(shape({ findings }, { root: '/p', copy: null }).total, 4, 'the system at its root measures all of itself');
  assert.equal(shape({ findings, reason: 'half of it' }, { root: '/p', copy: COPY }).reason, "half of it; 1 finding in rational-trains/, the system's copy, left out: it is measured in its own repository");
});

const jscpdReport = (clones) => ({
  duplicates: clones.map(([a, b]) => ({ lines: 6, tokens: 60, firstFile: { name: a, start: 1 }, secondFile: { name: b, start: 10 } })),
  statistics: { total: { sources: 3, lines: 300, clones: clones.length, duplicatedLines: 6 * clones.length, duplicatedTokens: 60 * clones.length, percentage: 2 } },
});

// protects: jscpd's clone pairs and share cannot be filtered afterwards, so a scan that read the copy never counts
test('jscpd: a report that names a copy file, in either clone order, did not run; the product own is counted', () => {
  for (const pair of [['src/a.js', 'rational-trains/lib/b.mjs'], ['rational-trains/lib/b.mjs', 'src/a.js']]) {
    assert.throws(() => readJscpd(jscpdReport([pair]), { copy: COPY, config: 'app/.jscpd.json' }), /^Error: jscpd scanned rational-trains\/lib\/b\.mjs, in rational-trains\/, the system's copy, which a product never measures: add "rational-trains\/\*\*" to "ignore" in app\/\.jscpd\.json$/);
  }
  const own = readJscpd(jscpdReport([['src/a.js', 'src/c.js']]), { copy: COPY });
  assert.equal(own.findings.find((f) => f.rule === 'duplicated-lines' && f.count).count, 6);
  assert.doesNotThrow(() => readJscpd(jscpdReport([['src/a.js', 'rational-trains/lib/b.mjs']]), { copy: null }), 'rt-jscpd, at the system root, reads its own files');
});

// protects: a config scanning the root counts the copy's clone-free lines in its share, which no report names
test("jscpd: a config whose path holds the copy with no ignore naming it reads it; ACME's src and an ignore do not", () => {
  assert.equal(readsCopy({ path: ['.'], ignore: ['**/test/**'] }, '.', COPY), true);
  assert.equal(readsCopy({ ignore: [] }, '.', COPY), true, 'no path is the app folder');
  assert.equal(readsCopy({ path: ['../..'] }, 'apps/web', COPY), true);
  assert.equal(readsCopy({ path: ['.'], ignore: ['rational-trains/**'] }, '.', COPY), false);
  assert.equal(readsCopy({ path: ['src'], ignore: ['**/src/test/**'] }, 'apps/web', COPY), false);
  assert.equal(readsCopy({ path: ['.'] }, '.', null), false, 'the system at its root');
});

const cruise = (modules, violations = []) => ({
  modules,
  summary: {
    violations,
    totalCruised: modules.length,
    optionsUsed: { parser: 'tsc' },
    environment: { transpilersFound: [{ name: 'typescript', available: true }] },
    ruleSetUsed: { forbidden: ['import-cycle', 'cross-page-import', 'component-in-utils-or-metrics', 'shared-imports-pages', 'domain-imports-ui', 'import-from-test'].map((name) => ({ name, severity: 'error', from: {}, to: {} })) },
  },
});

// protects: the first product's flag tests import the copy's flag-context.mjs, whose modules never land in its import metrics
test("depcruise: imports and unresolved are the app's own modules', with and without a module followed into the copy", () => {
  const followed = path.posix.relative(APP, 'rational-trains/ci/flag-context.mjs');
  const system = path.posix.relative(APP, 'rational-trains/lib/system-root.mjs');
  const src = [
    { source: 'src/a.js', dependencies: [{ module: './b', resolved: 'src/b.js', couldNotResolve: false, rules: [] }, { module: followed, resolved: followed, couldNotResolve: false, rules: [] }, { module: 'gone-pkg', resolved: 'gone-pkg', couldNotResolve: true, rules: [] }] },
    { source: 'src/b.js', dependencies: [] },
  ];
  const copied = {
    source: followed,
    dependencies: [
      { module: '../lib/system-root.mjs', resolved: system, couldNotResolve: false, rules: [{ name: 'import-cycle', severity: 'error' }] },
      { module: './missing.mjs', resolved: './missing.mjs', couldNotResolve: true, rules: [] },
    ],
  };
  const without = readDepcruise(cruise(src), { copy: COPY, folders: ['src'] });
  const withCopy = readDepcruise(cruise([...src, copied], [{ type: 'dependency', rule: { name: 'import-cycle' }, from: followed, to: system }]), { copy: COPY, folders: ['src'] });
  assert.deepEqual(without.metrics, { modules: 2, imports: 3, unresolved: 1 });
  assert.deepEqual(withCopy.metrics, without.metrics);
  assert.deepEqual([shape(withCopy, { root: '/p', copy: COPY }).total, shape(without, { root: '/p', copy: COPY }).total], [0, 0], "the copy's own finding is left out");
  assert.throws(() => readDepcruise(cruise([...src, copied]), { copy: null, folders: ['src'] }), /could not follow 1 import of the app's own files/, 'outside a copy such a module is read as before');
});

// protects: a target .semgrep.yml names inside the copy is never scanned, and a target holding it excludes it
test('semgrep: a target inside the copy is dropped, one that holds it excludes it, none left is said', () => {
  assert.deepEqual(targetsOf(['apps/web/src', 'rational-trains/train', 'rational-trains/lib'], COPY), { targets: ['apps/web/src'], exclude: [] });
  assert.deepEqual(targetsOf(['vendor', 'src'], 'vendor/rational-trains/'), { targets: ['vendor', 'src'], exclude: ['--exclude', 'rational-trains'] });
  assert.deepEqual(targetsOf(['rational-trains/train', 'src'], null), { targets: ['rational-trains/train', 'src'], exclude: [] });
  assert.throws(() => targetsOf(['rational-trains/train'], COPY), /every folder \.semgrep\.yml names to scan is in rational-trains\/, the system's copy/);
});

// protects: a secret-shaped sample in the copy, in the tree or in a refresh's commit, never fails the product's scan
test('gitleaks: the tree scan lets the copy go, and a commit finding in the copy is not counted', async () => {
  assert.deepEqual(runFiles('app', COPY).at(-1), '^rational-trains/');
  assert.equal(runFiles('app', null).length, 4);
  const root = tmp('rt-404-gitleaks-');
  fs.writeFileSync(path.join(root, '.gitleaks.toml'), '[extend]\nuseDefault = true\n');
  const sha = 'b'.repeat(40);
  const leak = (file) => ({ RuleID: 'generic-api-key', File: file, StartLine: 1, Secret: 'REDACTED' });
  const run = async (tree, commits) => {
    const ctx = {
      root,
      tmp: tmp('rt-404-gitleaks-tmp-'),
      rel: (f) => f,
      exec: async (cmd, args, { cwd = '.' } = {}) => {
        if (args[0] === 'version') return { code: 0, signal: null, stdout: '8.30.1\n', stderr: '' };
        fs.writeFileSync(args[args.indexOf('--report-path') + 1], JSON.stringify(cwd === '.' ? tree : commits));
        if (cwd === '.') assert.match(fs.readFileSync(args[args.indexOf('--config') + 1], 'utf8'), /'''\^rational-trains\/''',/);
        return { code: 0, signal: null, stdout: '', stderr: '' };
      },
    };
    const files = [{ path: 'src/a.js', lines: [[1, 'x']] }, { path: 'rational-trains/CHANGELOG.md', lines: [[1, 'x']] }];
    return shape(await scanGitleaks(ctx, { commits: [{ sha, files }], cut: 0, error: null }, { copy: COPY }), { root, copy: COPY });
  };
  const clean = await run([leak('src/a.js')], []);
  const planted = await run([leak('src/a.js'), leak('rational-trains/CHANGELOG.md')], [leak(`${sha}/rational-trains/CHANGELOG.md`)]);
  assert.deepEqual([planted.total, planted.rules], [clean.total, clean.rules]);
  assert.equal((await run([leak('src/a.js')], [leak(`${sha}/src/a.js`)])).total, 2, 'a commit finding outside the copy is counted');
});

// protects: Dependabot's alerts on the copy's own lockfile are never a product's count
test("deps: an alert on the copy's manifest is skipped, one on the product's counted", async () => {
  const alert = (manifest) => ({ security_advisory: { severity: 'high' }, dependency: { package: { name: 'pkg' }, manifest_path: manifest } });
  const fetch = (list) => async () => ({ status: 200, ok: true, json: async () => list, headers: { get: () => null } });
  const high = async (list) => (await dependabot({}, { env: { RT_GITHUB_ALERTS_TOKEN: 'made-up' }, fetch: fetch(list), repo: 'o/r', copy: COPY })).findings.filter((f) => f.rule === 'dependabot-high' && f.count === undefined).length;
  assert.equal(await high([alert('pnpm-lock.yaml')]), 1);
  assert.equal(await high([alert('pnpm-lock.yaml'), alert('rational-trains/package-lock.json')]), 1);
  assert.equal(await high([alert('pnpm-lock.yaml'), alert('apps/web/package.json')]), 2);
});

const gitIn = (repo) => (args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const writeBaseline = (repo, dir, tool, rules) => {
  fs.mkdirSync(path.join(repo, dir), { recursive: true });
  fs.writeFileSync(path.join(repo, dir, `${tool}.json`), formatBaseline({ tool, mode: 'enforce', note: null, rules, reportOnly: {} }));
};
/** The commit, then `change` committed on top: the merge base and the files the branch changed. */
function refreshed(repo, change) {
  const git = gitIn(repo);
  git(['init', '-q', '-b', 'main']);
  git(['add', '-A']);
  git(['commit', '-q', '-m', 'base']);
  const base = git(['rev-parse', 'HEAD']).trim();
  change();
  git(['add', '-A']);
  git(['commit', '-q', '-m', 'the copy refreshed']);
  return { git, base, files: git(['diff', '--name-only', base]).trim().split('\n') };
}

// protects: a refresh that moves the copy's system-baseline/ is never a product's raise, which needs the CEO's approval
test("the raise check reads no baseline folder of the copy's, and still holds the product's own", () => {
  const repo = tmp('rt-404-raise-');
  writeBaseline(repo, '.rational/baseline', 'eslint', { complexity: 5 });
  writeBaseline(repo, 'rational-trains/ci/static/system-baseline', 'rt-jscpd', { 'duplicated-lines': 357 });
  fs.writeFileSync(path.join(repo, COPY_FILE), 'source o/r\ncommit abc1234\n');
  const { git, base, files } = refreshed(repo, () => {
    writeBaseline(repo, 'rational-trains/ci/static/system-baseline', 'rt-jscpd', { 'duplicated-lines': 430 });
    writeBaseline(repo, '.rational/baseline', 'eslint', { complexity: 6 });
  });
  const dirs = [path.join(repo, '.rational/baseline'), path.join(repo, 'rational-trains/ci/static/system-baseline')];
  const raises = (copy) => raisesOf({ mergeBase: base, git, files, root: repo, baselineDirs: dirs, copy }).map((r) => [r.file, r.before, r.after]);
  assert.deepEqual(raises(COPY), [['.rational/baseline/eslint.json', 5, 6]]);
  assert.deepEqual(raises(null), [['.rational/baseline/eslint.json', 5, 6], ['rational-trains/ci/static/system-baseline/rt-jscpd.json', 357, 430]], 'the system at its root holds its own');
});

// protects: a product with RT_STATIC_BASELINES unset once read the copy's old folder: a refresh that drops a file there is no deletion
test('in a product with a copy and RT_STATIC_BASELINES unset, a refresh of the copy raises nothing', () => {
  const dir = product();
  writeBaseline(dir, 'rational-trains/ci/static/baseline', 'eslint', { complexity: 99 });
  const { base } = refreshed(dir, () => {
    writeBaseline(dir, 'rational-trains/ci/static/system-baseline', 'rt-jscpd', { 'duplicated-lines': 9999 });
    fs.rmSync(path.join(dir, 'rational-trains/ci/static/baseline'), { recursive: true });
  });
  const probe = `const { execFileSync } = await import('node:child_process');
const q = await import('./rational-trains/ci/static/ratchet.mjs');
const git = (args) => execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const c = q.buildContext({ flagContext: { base: { ref: 'main', mergeBase: process.argv[2] } }, git });
console.log(JSON.stringify({ files: c.files.length, raises: c.raises, error: c.error ?? null }));`;
  const got = inProduct(dir, probe, [base]);
  assert.equal(got.error, null);
  assert.ok(got.files > 1, 'the refresh changed files of the copy');
  assert.deepEqual(got.raises, []);
});
