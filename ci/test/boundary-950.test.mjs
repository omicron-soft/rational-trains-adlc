import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

import { boundaryProblems, codeOf, HOSTED, PRODUCT_VALUES, SEAMS, TOP, TOOLS, treeFiles, valuePattern, valueProblems } from '../../lib/boundary.mjs';
import { checkoutRoot } from '../../lib/config.mjs';
import { OLD_ANALYTICS_SOURCE } from '../../quality/tile-check.mjs';
import { appRelative, loadProduct, PRODUCT_FILE, PRODUCT_KEYS, REPO_ROOT } from '../../lib/product.mjs';
import { productRoot, SYSTEM_FOLDER, systemPrefix, systemRoot } from '../../lib/system-root.mjs';
import { notHeld, PRODUCT, readProduct } from './fixtures/product.mjs';

const root = productRoot();
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

test('#950 every file of the tree is on its side', { skip: notHeld(...Object.keys(SEAMS)) }, () => {
  const files = treeFiles(root);
  assert.ok(files.length > 1000, 'the walk found the tree');
  assert.deepEqual(boundaryProblems(files, read), []);
  for (const [name, list] of Object.entries({ TOP, TOOLS, HOSTED })) {
    for (const [entry, { side, why }] of Object.entries(list)) {
      assert.match(side, /^(system|product|host)$/, `${name} ${entry}: a side`);
      assert.ok(why.length > 20, `${name} ${entry}: says why`);
    }
  }
  for (const [file, why] of Object.entries(SEAMS)) assert.ok(why.length > 20, `SEAMS ${file}: says why`);
  assert.deepEqual(Object.entries(TOP).filter(([, e]) => e.side === 'system').map(([k]) => k), ['rational-trains/', 'rational-trains.env.example'], 'one folder, and the names template beside the file it is the template of');
});

test('#950 the check: what lands on no side', () => {
  const tree = {
    'rational-trains/train/a.mjs': "import x from '../lib/config.mjs';",
    'apps/web/src/a.js': '// rational-trains/train/a.mjs is only named here',
    'apps/web/src/b.js': "import { y } from '../../../rational-trains/train/a.mjs';",
    'tools/qa/a.mjs': '',
    'tools/train/old.mjs': '',
    'tools/loose.mjs': '',
    'ci/cloud-test.sh': '',
    'newdir/x.md': '',
    '.github/ISSUE_TEMPLATE/new.md': '',
  };
  const problems = boundaryProblems(Object.keys(tree), (f) => tree[f]);
  const about = (needle) => problems.filter((p) => p.startsWith(needle));
  assert.equal(about('apps/web/src/a.js').length, 0, 'a comment names a path; it calls nothing');
  assert.match(about('apps/web/src/b.js')[0], /not in SEAMS/);
  assert.match(about('tools/train/')[0], /new folder of tools\//);
  assert.match(about('tools/loose.mjs')[0], /top of tools\//);
  assert.match(about('ci/:')[0], /new top-level entry/);
  assert.match(about('newdir/:')[0], /new top-level entry/);
  assert.match(about('.github/ISSUE_TEMPLATE/new.md')[0], /not in HOSTED/);
  assert.ok(about('supabase/:')[0].includes('not in the tree'), 'a stale entry is said, too');
  assert.equal(codeOf('a\n  // b\n# c\n * d\nconst e = 1;'), 'a\nconst e = 1;');
  assert.deepEqual(boundaryProblems(['apps/web/src/x.generated.json', ...Object.keys(tree)], (f) => tree[f] ?? '"rational-trains/README.md"').filter((p) => p.includes('generated')), [], 'a generated file is data');
});

// protects: a product's boundary check failing on the factory's own form and policy, which no copy carries
test("#1048 the factory's own form and policy are not files a product's tree must hold", () => {
  const factoryOnly = ['.github/ISSUE_TEMPLATE/bug-report.md', '.github/SECURITY.md'];
  for (const file of factoryOnly) assert.equal(HOSTED[file]?.side, 'system', file);
  const problems = boundaryProblems(['.github/ISSUE_TEMPLATE/autopilot-train.md', '.github/ISSUE_TEMPLATE/holdings.md'], () => '');
  assert.deepEqual(problems.filter((p) => factoryOnly.some((f) => p.startsWith(f))), []);
  assert.ok(problems.some((p) => p.startsWith('.github/ISSUE_TEMPLATE/train-close-out.md: in HOSTED but not in the tree')), 'a placed file of every tree is still required');
});

test('#950 the old paths are gone', () => {
  for (const old of ['tools/train', 'tools/quality', 'tools/cloud-reviewer', 'tools/lib', 'tools/package.json', 'ci'].filter((o) => path.join(root, o) !== path.join(systemRoot(), o))) {
    assert.equal(fs.existsSync(path.join(root, old)), false, `${old} is moved, not shimmed`);
  }
  for (const dir of ['train', 'quality', 'cloud-reviewer', 'lib', 'ci']) assert.ok(fs.statSync(path.join(systemRoot(), dir)).isDirectory(), dir);
  const scripts = JSON.parse(readProduct('package.json')).scripts;
  assert.equal(scripts['test:cloud'], 'rational-trains/ci/cloud-test.sh');
  assert.equal(scripts['test:cloud:coverage'], 'rational-trains/ci/cloud-test.sh --coverage');
});

test("#950 the code finds the repository from its new place", () => {
  assert.equal(REPO_ROOT, root);
  assert.equal(checkoutRoot(path.join(systemRoot(), 'lib')), checkoutRoot(root), 'config.mjs finds the checkout above the folder');
  const tick = read(`${systemPrefix()}train/dispatch.sh`);
  assert.match(tick, /^ {2}wt=\$\(git -C "\$here" rev-parse --show-toplevel 2>\/dev\/null\) \|\| wt=\$\(cd "\$here\/\.\.\/\.\." && pwd -P\)$/m, 'git names the checkout; two folders up from rational-trains/train/ only outside git');
  // Run, not exec'd: a tick that cannot load still leaves its FAILED line.
  assert.match(tick, /^ {2}sys=\$\(dirname "\$\{here#"\$wt"\/\}"\)$/m, 'the system\'s folder from its own place: rational-trains in a product, . at its root');
  assert.match(tick, /^ {2}node "\$wt\/\$sys\/train\/dispatch\.mjs" --tick /m);
  assert.doesNotMatch(tick, /tools\/train/);
  const unit = read(`${systemPrefix()}train/systemd/rt-train-watchdog.service`);
  assert.match(unit, /install -D -m 755 rational-trains\/train\/watchdog\.sh ~\/\.local\/lib\/rt-train\/watchdog\.sh/);
  assert.match(unit, /cp rational-trains\/train\/systemd\/rt-train-watchdog\.\* ~\/\.config\/systemd\/user\//);
});

test("#950 the product's configuration is handed in", () => {
  const p = loadProduct({ env: {}, root: PRODUCT });
  assert.deepEqual(Object.keys(PRODUCT_KEYS), ['appDir', 'qaDir', 'flagRegistry']);
  for (const key of Object.keys(PRODUCT_KEYS)) {
    assert.ok(fs.existsSync(path.join(PRODUCT, p[key])), `${key}: ${p[key]} exists`);
    assert.match(p.sourceOf(key), new RegExp(`in ${path.join(PRODUCT, PRODUCT_FILE).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`));
  }
  assert.equal(loadProduct({ env: { RT_APP_DIR: 'apps/other' } }).appDir, 'apps/other', 'the environment wins');
  assert.throws(() => loadProduct({ env: { RT_QA_DIR: '../outside' } }).qaDir, /not a plain path inside the repository/);
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'product-none-'));
  try {
    assert.throws(() => loadProduct({ env: {}, root: empty }).appDir, (e) => e.message.includes(`there is no ${path.join(empty, PRODUCT_FILE)}`) && /nothing is assumed/.test(e.message));
  } finally {
    fs.rmSync(empty, { recursive: true, force: true });
  }
  const cli = spawnSync(process.execPath, [path.join(systemRoot(), 'lib/product.mjs'), 'qaDir'], { cwd: os.tmpdir(), encoding: 'utf8', env: { PATH: process.env.PATH } });
  assert.equal(cli.status, 0, cli.stderr);
  assert.equal(cli.stdout, `${loadProduct({ env: {} }).qaDir}\n`, 'found from its own place, wherever it is started');
  assert.equal(spawnSync(process.execPath, [path.join(systemRoot(), 'lib/product.mjs'), 'toString'], { encoding: 'utf8' }).status, 64, 'a name is one of its own keys, never an inherited one');
  assert.equal(appRelative('/app/apps/web/src/test/a.test.js', 'apps/web'), 'src/test/a.test.js');
  assert.equal(appRelative('/w/apps/other/src/a.js', 'apps/other'), 'src/a.js');
  assert.equal(appRelative('elsewhere/a.js', 'apps/web'), 'elsewhere/a.js');

  const ci = `${systemPrefix()}ci/`;
  const code = treeFiles(root).filter((f) => f.startsWith(ci) && !f.startsWith(`${ci}test/`) && !f.startsWith(`${ci}static/baseline/`) && /\.(sh|mjs|m?ts|yaml|json)$|Dockerfile$/.test(f));
  assert.ok(code.length > 20, 'the walk found the runner');
  // The escaped form too: a regex literal writes a folder with \/.
  const folders = new RegExp([path.dirname(OLD_ANALYTICS_SOURCE), 'tools/qa'].map((d) => d.replace('/', '\\\\?\\/')).join('|'));
  for (const f of code) assert.doesNotMatch(codeOf(read(f)), folders, `${f} names the product's folder itself`);
  assert.match(read(`${systemPrefix()}ci/run-tests.sh`), /^app=\$\(node \$rt\/lib\/product\.mjs appDir\) \|\| exit 1$/m);
});

test('#1925 every first-product value still in the system code is filed with the issue that moves it', () => {
  // PRODUCT_VALUES places name the system's files from inside a product, as a product holds them.
  const inFolder = (f) => (systemPrefix() ? f : `${SYSTEM_FOLDER}/${f}`);
  const readAs = (f) => read(systemPrefix() ? f : f.slice(SYSTEM_FOLDER.length + 1));
  assert.deepEqual(valueProblems(treeFiles(root).map(inFolder), readAs), []);
  for (const e of PRODUCT_VALUES) {
    assert.ok(e.values.length && e.places.length, `${e.values}: values and places`);
    assert.ok(e.decision === 'filed' && Number.isInteger(e.issue), `${e.values}: filed with its issue (#448: no kept entry)`);
  }
});

test("#1925 what cloud-test.sh adds to the upload is outside the tree the checks walk", () => {
  const added = [...new Set([...read(`${systemPrefix()}ci/cloud-test.sh`).matchAll(/"\$tmp\/extra\/\$rt\/([^"]+\.json)"/g)].map((m) => `${systemPrefix()}${m[1]}`))];
  assert.ok(added.includes(`${systemPrefix()}ci/gitleaks-commits.json`), `the wrapper's added files were read: ${added}`);
  const upload = fs.mkdtempSync(path.join(os.tmpdir(), 'upload-tree-'));
  try {
    fs.copyFileSync(path.join(root, '.gitignore'), path.join(upload, '.gitignore'));
    for (const f of added) {
      fs.mkdirSync(path.dirname(path.join(upload, f)), { recursive: true });
      fs.writeFileSync(path.join(upload, f), '{}\n');
    }
    assert.deepEqual(treeFiles(upload), ['.gitignore'], "the checkout's .gitignore leaves out every file the upload adds");
  } finally {
    fs.rmSync(upload, { recursive: true, force: true });
  }
});

test('#1925 the value check: tokens, comments, tests, stale places; where a value is written is the taboo scan\'s (#448)', () => {
  const tree = {
    'rational-trains/a.mjs': "const tz = 'Europe/Berlin';\n",
    'rational-trains/b.mjs': "// Europe/Berlin, said in a comment\nconst url = 'https://x.acme-app-9sa.pages.dev';\n",
    'rational-trains/v.sql': "-- DATE(t, 'Europe/Berlin')\nSELECT r'(^|/)CHANGELOG\\.md$'\n",
    'rational-trains/test/c.mjs': "const tz = 'Europe/Berlin';\n",
    'rational-trains/d.mjs': "const tz = /** @type {string} */ ('Europe/Berlin');\n/** @type {string} */ ('Europe/Berlin');\n",
    'rational-trains/notes.md': 'Europe/Berlin\n',
    'apps/web/x.js': "const tz = 'Europe/Berlin';\n",
  };
  const files = Object.keys(tree);
  const fake = (f) => tree[f];
  const entry = (values, places, more = {}) => ({ values, places, decision: 'filed', issue: 1, why: 'a reason long enough to count', ...more });
  // d.mjs writes it after a JSDoc cast, which a line's opening comment must not hide.
  assert.deepEqual(valueProblems(files, fake, [entry(['Berlin'], ['rational-trains/a.mjs', 'rational-trains/d.mjs']),entry(['CHANGELOG.md'], ['rational-trains/v.sql']), entry(['acme-app'], [])]), []);
  assert.ok(valuePattern('ACME_').test('ACME_QUALITY_OFF') && !valuePattern('ACME').test('ACME_QUALITY_OFF'), 'a prefix ends in _ or -; a name stops at one');
  const problems = valueProblems(files, fake, [entry(['Berlin'], ['rational-trains/b.mjs']), entry(['CHANGELOG.md'], ['rational-trains/v.sql'], { issue: undefined, why: '' })]);
  assert.deepEqual(problems, [
    'rational-trains/b.mjs: placed for Berlin, which it no longer writes: take it off the list',
    'CHANGELOG.md: says no why',
    'CHANGELOG.md: filed, but names no issue',
  ]);
});
