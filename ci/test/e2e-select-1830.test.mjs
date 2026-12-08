// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { branchTag, flowsReached, main, runRecord } from '../e2e-select.mjs';
import { loadProduct } from '../../lib/product.mjs';
import { PRODUCT } from './fixtures/product.mjs';

process.env.GIT_CONFIG_GLOBAL = '/dev/null';
process.env.GIT_CONFIG_NOSYSTEM = '1';

const { appDir, qaDir } = loadProduct({ env: {}, root: PRODUCT });
const { COVERS } = await import(path.join(PRODUCT, qaDir, 'flows/index.mjs'));
const git = (/** @type {string} */ cwd, /** @type {string[]} */ ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const write = (/** @type {string} */ dir, /** @type {Record<string, string>} */ files) => {
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), text);
  }
};
const TREE = {
  'web/src/pages/money/Money.js': 'export const m = 1;\n',
  'web/src/pages/home/Home.js': 'export const h = 1;\n',
  'qa/flows/money.mjs': 'export default {};\n',
  'qa/flows/index.mjs': "export const COVERS = { home: ['src/pages/home/'], money: ['src/pages/money/', 'src/shared/'] };\n",
  'docs/page.md': 'a page\n',
};

/** A car branch cut from main's one commit, and a cache folder. @param {import('node:test').TestContext} t */
function repo(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-1830-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  git(dir, 'init', '-q', '-b', 'main');
  write(dir, TREE);
  git(dir, 'add', '-A');
  git(dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-qm', 'base');
  git(dir, 'checkout', '-q', '-b', 'feat/9-car');
  const cache = path.join(dir, '.cache');
  write(dir, { '.gitignore': '.cache/\n' });
  git(dir, 'add', '-A');
  git(dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-qm', 'ignore');
  return { dir, cache, env: { ...process.env, XDG_CACHE_HOME: cache, RT_APP_DIR: 'web', RT_QA_DIR: 'qa', RT_FLAG_REGISTRY: 'none' } };
}
/** main's exit, stdout and stderr. @param {string[]} argv @param {any} io */
async function run(argv, io) {
  const out = [];
  const err = [];
  const code = await main(argv, { print: (s) => out.push(s), warn: (s) => err.push(s), ...io });
  return { code, out: out.join('\n'), err: err.join('\n') };
}

test('#1830 a change to the dividends page reaches the dividends flow; a docs-only change reaches none', () => {
  const reach = (/** @type {string[]} */ changed) => flowsReached({ changed, covers: COVERS, appDir, qaDir });
  const dividends = reach([`${appDir}/src/pages/holdings/Dividends.js`]);
  assert.ok(dividends.includes('dividends'), dividends.join(','));
  assert.deepEqual(dividends, Object.keys(COVERS).filter((id) => COVERS[id].includes('src/pages/holdings/')));
  assert.deepEqual(reach(['docs/designs/e2e-flows.md', 'rational-trains/instructions/cloud-tests.md']), []);
  assert.deepEqual(reach(['src/pages/holdings/Dividends.js']), [], "a path outside the app's folder is not the app's");
  assert.deepEqual(reach([`${qaDir}/flows/valuables.mjs`]), ['valuables'], "a flow's own file reaches it");
  assert.deepEqual(flowsReached({ changed: ['src/pages/home/x.js'], covers: { home: ['src/pages/home/'] }, appDir: '.', qaDir: 'qa' }), ['home'], 'an app at the root');
  assert.ok(fs.existsSync(path.join(PRODUCT, qaDir, 'flows/dividends.mjs')));
});

test('#1830 the selection against the base, printed for --flows and kept for the report', async (t) => {
  const { dir, cache, env } = repo(t);
  const docs = await run(['--base', 'main'], { cwd: dir, env });
  assert.deepEqual([docs.code, docs.out], [0, '']);
  assert.match(docs.err, /^e2e: none \(the change reaches no flow's folders \(1 file\)\)$/);
  const kept = JSON.parse(fs.readFileSync(path.join(cache, 'rt-cloud-e2e', `${branchTag('feat/9-car')}.selection.json`), 'utf8'));
  assert.deepEqual([kept.branch, kept.commit, kept.flows], ['feat/9-car', git(dir, 'rev-parse', 'HEAD'), []]);

  fs.rmSync(path.join(dir, 'web/src/pages/home/Home.js'));
  write(dir, { 'web/src/shared/new.js': 'export const n = 1;\n' });
  const both = await run(['--base', 'main'], { cwd: dir, env });
  assert.deepEqual([both.code, both.out], [0, 'home,money']);
  const dirty = JSON.parse(fs.readFileSync(path.join(cache, 'rt-cloud-e2e', 'feat-9-car.selection.json'), 'utf8'));
  assert.equal(dirty.commit, `${git(dir, 'rev-parse', 'HEAD')}-dirty`, 'a selection of uncommitted changes is of no commit');

  assert.equal((await run(['--files', 'web/src/pages/money/Money.js'], { cwd: dir, env })).out, 'money');
  const none = await run(['--base', 'main'], { cwd: dir, env: { ...env, RT_QA_DIR: 'none' } });
  assert.deepEqual([none.code, none.out], [0, '']);
  assert.match(none.err, /RT_QA_DIR=none/);
  const lost = await run(['--base', 'no-such-ref'], { cwd: dir, env });
  assert.equal(lost.code, 1);
  assert.match(lost.err, /could not be selected: the base cannot be read/);
});

test('#1830 --record keeps the run under the preview branch it ran on', async (t) => {
  const { dir, cache, env } = repo(t);
  const findings = JSON.stringify({ verdict: 'FAILED', line: '1 of 2 flows passed; P1 1, P2 0, P3 0', flows: [{ id: 'home', status: 'passed' }, { id: 'money', status: 'failed', error: 'no "Total" on screen\n  at step 3' }], findings: [] });
  const meta = ['--record', 'r1', '--branch', 'feat/9-car', '--commit', 'abc1234', '--verdict', 'FAILED', '--report', 'https://x/r1/report.html', '--url', 'https://abc.preview.dev', '--label', 'car-9'];
  assert.equal((await run(meta, { cwd: dir, env, stdin: () => findings })).code, 0);
  const kept = JSON.parse(fs.readFileSync(path.join(cache, 'rt-cloud-e2e', 'feat-9-car.json'), 'utf8'));
  assert.deepEqual(kept.flows, [{ id: 'home', status: 'passed', error: null }, { id: 'money', status: 'failed', error: 'no "Total" on screen' }]);
  assert.deepEqual([kept.run, kept.commit, kept.verdict, kept.report, kept.url, kept.label], ['r1', 'abc1234', 'FAILED', 'https://x/r1/report.html', 'https://abc.preview.dev', 'car-9']);
  assert.deepEqual(runRecord('not json', { run: 'r2', branch: 'b', commit: 'c', verdict: 'NO-REPORT', report: 'https://x/r2/report.html', url: '' }).flows, []);
  assert.equal(runRecord('not json', { run: 'r2', branch: 'b', commit: 'c', verdict: 'NO-REPORT', report: 'https://x/r2/report.html' }).report, null);
  assert.equal((await run(['--record', 'r3'], { cwd: dir, env })).code, 2);
});
