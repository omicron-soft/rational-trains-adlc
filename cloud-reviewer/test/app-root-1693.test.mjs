import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

import { ConfigError } from '../../lib/settings.mjs';
import { appRelative, inApp, loadProduct } from '../../lib/product.mjs';
import { runFiles } from '../../ci/static/gitleaks.mjs';
import { buildContext, filesAt, remedy } from '../../ci/typing.mjs';
import { checkDeployment } from '../../train/deployment.mjs';
import { productRoot, systemPrefix, systemRoot } from '../../lib/system-root.mjs';

const root = productRoot();
const APPS = ['apps/web', '.'];

/** What `script` prints as JSON, run as a module from the root with RT_APP_DIR=`appDir`. @param {string} appDir @param {string} script */
function inChild(appDir, script) {
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], { cwd: root, encoding: 'utf8', env: { ...process.env, RT_APP_DIR: appDir } });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}

test('RT_APP_DIR=. loads; ./x, .., /x, ./ stay refused, and . is the app only', () => {
  assert.equal(loadProduct({ env: { RT_APP_DIR: '.' } }).appDir, '.');
  assert.equal(loadProduct({ env: { RT_APP_DIR: 'apps/web' } }).appDir, 'apps/web');
  for (const bad of ['./x', '..', '/x', './', 'x/.', 'x/../y']) {
    assert.throws(() => loadProduct({ env: { RT_APP_DIR: bad } }).appDir, (e) => e instanceof ConfigError && /RT_APP_DIR/.test(e.message), bad);
  }
  assert.throws(() => loadProduct({ env: { RT_QA_DIR: '.' } }).qaDir, (e) => e instanceof ConfigError && /RT_QA_DIR/.test(e.message));
});

test('inApp and appRelative, for apps/web and for the root', () => {
  assert.equal(inApp('src/a.js', 'apps/web'), 'apps/web/src/a.js');
  assert.equal(inApp('src/a.js', '.'), 'src/a.js');
  assert.equal(appRelative('/app/apps/web/src/test/a.test.js', 'apps/web'), 'src/test/a.test.js');
  assert.equal(appRelative('/app/src/test/a.test.js', '.'), 'src/test/a.test.js');
  assert.equal(appRelative('src/app/a.js', '.'), 'src/app/a.js');
  assert.equal(appRelative('/home/x/src/a.js', '.'), '/home/x/src/a.js');
});

test('the secret scan: the run-written .env of the app, both folders', () => {
  assert.deepEqual(runFiles('apps/web'), ['(^|/)node_modules/', '^apps/web/\\.env$', '^report/', `^${systemPrefix()}ci/gitleaks-commits\\.json$`]);
  const [env] = runFiles('.').slice(1, 2);
  assert.equal(env, '^\\.env$');
  assert.ok(new RegExp(env).test('.env'));
  assert.ok(!new RegExp(env).test('x/.env'));
});

/** A stand-in git over `files` (path → contents): ls-tree with its pathspec, a diff of `changed`. @param {Record<string, string>} files @param {string[]} changed */
function standInGit(files, changed) {
  const shas = Object.keys(files);
  const specs = /** @type {string[]} */ ([]);
  /** @param {string[]} args */
  const git = (args) => {
    if (args[0] === 'ls-tree') {
      const spec = args.at(-1) ?? '';
      specs.push(spec);
      return shas
        .filter((f) => f.startsWith(`${spec}/`))
        .map((f) => `100644 blob ${shas.indexOf(f)}\t${f}\0`)
        .join('');
    }
    if (args[0] === 'diff') return changed.map((f) => `${f}\0`).join('');
    return '';
  };
  /** @param {string[]} ids */
  const catFile = (ids) => ids.map((id) => Buffer.from(files[shas[Number(id)]]));
  return { git, catFile, specs };
}

// protects: the typing ratchet names the app's files `src/…` with the app at the root as in a subfolder
test('the typing ratchet, both folders', () => {
  for (const appDir of APPS) {
    const at = (f) => inApp(f, appDir);
    const files = { [at('src/a.js')]: '// @ts-check\n', [at('src/b.js')]: 'x\n', 'other/src/c.js': '// @ts-check\n' };
    const { git, catFile, specs } = standInGit(files, [at('src/b.js'), 'other/src/c.js']);
    assert.deepEqual(filesAt({ commit: 'c0', appDir, git, catFile }), [
      { file: 'src/a.js', checked: true },
      { file: 'src/b.js', checked: false },
    ]);
    assert.equal(specs[0], at('src'));
    const context = buildContext({ flagContext: { base: { mergeBase: 'c0' } }, appDir, git, catFile });
    assert.deepEqual(context.changed, ['src/b.js'], appDir);
  }
  assert.match(remedy('apps/web'), /name it in apps\/web\/[^/]+ with/);
  assert.match(remedy('.'), /name it in [^/ ]+ with/);
});

// protects: the static adapters name the app's files from the root, as the first product's from its app folder
test('the static adapters, both folders', () => {
  const script = `
    import path from 'node:path';
    import { sourceOf } from './${systemPrefix()}ci/static/knip.mjs';
    const [SOURCE] = sourceOf(() => null).folders;
    import { read as jscpd } from './${systemPrefix()}ci/static/jscpd.mjs';
    import { read as depcruise } from './${systemPrefix()}ci/static/depcruise.mjs';
    import { context } from './${systemPrefix()}ci/static/run.mjs';
    let config = null;
    try { jscpd({ duplicates: [], statistics: { total: { sources: 0, lines: 0, clones: 0, duplicatedLines: 0, percentage: 0 } } }); } catch (e) { config = e.message.split(' in ').at(-1); }
    const report = {
      modules: [{ source: 'src/a.js', dependencies: [{ module: './b', resolved: 'src/b.js', rules: [{ name: 'import-cycle', severity: 'error' }] }] }, { source: 'src/b.js', dependencies: [] }],
      summary: { violations: [], totalCruised: 2, optionsUsed: { parser: 'tsc' }, environment: { transpilersFound: [{ name: 'typescript', available: true }] }, ruleSetUsed: { forbidden: [{ name: 'import-cycle' }] } },
    };
    const files = depcruise(report, { folders: ['src'] }).findings.filter((f) => f.file).map((f) => f.file);
    const ctx = context({ tool: 'x', root: '/r', tmp: '/t' });
    console.log(JSON.stringify({ SOURCE, config, files, bin: ctx.appBin('eslint') }));
  `;
  assert.deepEqual(inChild('apps/web', script), { SOURCE: 'apps/web/src', config: 'apps/web/.jscpd.json', files: ['apps/web/src/a.js'], bin: '/r/apps/web/node_modules/.bin/eslint' });
  assert.deepEqual(inChild('.', script), { SOURCE: 'src', config: '.jscpd.json', files: ['src/a.js'], bin: '/r/node_modules/.bin/eslint' });
});

test('the runner scripts: $app only starts a path, and . resolves at the root', () => {
  for (const script of ['run-tests.sh', 'cloud-test.sh', 'sweep-build.sh']) {
    const text = fs.readFileSync(path.join(systemRoot(), 'ci', script), 'utf8');
    const uses = [...text.matchAll(/(.{0,3})\$app\b(.?)/g)].filter((m) => !/^_/.test(m[2]));
    assert.ok(uses.length > 0, script);
    for (const [all, before, after] of uses) {
      assert.match(before, /["\s=(]$|\.\.\/$/, `${script}: ${all}`);
      assert.match(after, /^["/)\s]?$/, `${script}: ${all}`);
    }
  }
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'app-root-1693-')));
  const r = spawnSync('bash', ['-c', 'app=.; printf x > "$app/.env"; cd "$app" && pwd; cat .env; echo " $app/src"'], { cwd: dir, encoding: 'utf8' });
  assert.equal(r.stdout, `${dir}\nx ./src\n`);
});

test("the deployment check: the product's file with RT_APP_DIR=.", async () => {
  for (const [app, mark] of [
    ['.', '✅'],
    ['./x', '❌'],
  ]) {
    const checkout = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'app-root-1693-')));
    fs.mkdirSync(path.join(checkout, '.git'));
    fs.writeFileSync(path.join(checkout, 'rational-trains.product.conf'), `RT_APP_DIR=${app}\nRT_QA_DIR=qa\nRT_FLAG_REGISTRY=src/flags.js\n`);
    const none = () => {
      throw new Error('not read here');
    };
    const io = { env: { HOME: checkout }, root: checkout, home: checkout, codeRoot: checkout, probes: { metadata: () => null, gcloud: () => null, gitRemote: () => null }, logins: { gh: () => null, gcloud: () => null }, gh: none, run: () => null, query: async () => none(), secret: none, httpStatus: async () => 500 };
    const { lines } = await checkDeployment(/** @type {any} */ (io));
    const line = lines.find((l) => l.includes('RT_APP_DIR'));
    assert.ok(line?.trim().startsWith(mark), `${app}: ${line}\n${lines.join('\n')}`);
  }
});
