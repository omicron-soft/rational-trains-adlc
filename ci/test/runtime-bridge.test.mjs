import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { meets, runtimeVerdict } from '../../lib/runtime.mjs';
import { SYSTEM_FOLDER, systemRoot } from '../../lib/system-root.mjs';
import { runCommand, trialFolder } from '../../train/update-trial.mjs';
import { update } from '../../train/update.mjs';
import { copySystem } from './fixtures/product.mjs';

const BLANK = fileURLToPath(new URL('fixtures/blank-product', import.meta.url));
const REFRESH = path.join(systemRoot(), 'ci/copy-refresh.mjs');
const SOURCE = 'example-owner/example-system';
const PRODUCT_URL = 'https://github.com/example-owner/example-product.git';
const NODE = process.versions.node;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'runtime-bridge-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
for (const k of ['GIT_AUTHOR', 'GIT_COMMITTER']) Object.assign(process.env, { [`${k}_NAME`]: 't', [`${k}_EMAIL`]: 't@t' });

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const NO_AGGREGATE = path.join(dir, 'no-aggregate.mjs');
fs.writeFileSync(NO_AGGREGATE, "import { DatabaseSync } from 'node:sqlite';\ndelete DatabaseSync.prototype.aggregate;\n");
const SHORT_SQLITE = { ...process.env, NODE_OPTIONS: `--import=${pathToFileURL(NO_AGGREGATE).href}` };

const SYSTEM = copySystem(path.join(dir, 'system'), { tests: false });
const pkg = JSON.parse(fs.readFileSync(path.join(SYSTEM, 'package.json'), 'utf8'));
git(SYSTEM, 'init', '-q', '-b', 'main');
const releases = [['0.1.0', pkg.engines.node], ['0.1.1', pkg.engines.node], ['0.2.0', '>=99']];
for (const [i, [version, node]] of releases.entries()) {
  const entries = releases.slice(0, i + 1).reverse().map(([v]) => `## ${v} — 2026-11-04\n\n- **Release ${v}** (#1).\n`);
  fs.writeFileSync(path.join(SYSTEM, 'VERSION'), `${version}\n`);
  fs.writeFileSync(path.join(SYSTEM, 'CHANGELOG.md'), `# Changelog\n\n${entries.join('\n')}`);
  fs.writeFileSync(path.join(SYSTEM, 'package.json'), `${JSON.stringify({ ...pkg, engines: { node } }, null, 2)}\n`);
  git(SYSTEM, 'add', '-A');
  git(SYSTEM, 'commit', '-qm', version);
  git(SYSTEM, 'tag', '-a', `v${version}`, '-m', version);
}

const ORIGIN = path.join(dir, 'origin.git');
const seed = path.join(dir, 'seed');
fs.cpSync(BLANK, seed, { recursive: true });
git(seed, 'init', '-q', '-b', 'main');
const laid = spawnSync(process.execPath, [REFRESH, '--root', seed, '--to', 'v0.1.0', '--source', SOURCE, '--from', SYSTEM], { encoding: 'utf8' });
assert.equal(laid.status, 0, laid.stderr);
git(seed, 'add', '-A');
git(seed, 'commit', '-qm', 'the copy at 0.1.0');
git(dir, 'init', '-q', '--bare', '-b', 'main', ORIGIN);
git(seed, 'push', '-q', ORIGIN, 'main');

let cases = 0;
const product = () => {
  const base = path.join(dir, `case-${++cases}`);
  const [repo, home] = ['product', 'home'].map((n) => path.join(base, n));
  git(dir, 'clone', '-q', ORIGIN, repo);
  git(repo, 'remote', 'set-url', 'origin', PRODUCT_URL);
  git(repo, 'config', `url.${ORIGIN}.insteadOf`, PRODUCT_URL);
  fs.mkdirSync(home);
  const env = { ...process.env, HOME: home };
  for (const k of ['DISPATCH_STATE_DIR', 'RT_DEPLOYMENT']) delete env[k];
  return { base, repo, home, env };
};

const hashes = (root) =>
  Object.fromEntries(
    fs
      .readdirSync(root, { recursive: true, withFileTypes: true })
      .map((e) => [path.relative(root, path.join(e.parentPath, e.name)), e])
      .filter(([rel]) => !rel.split(path.sep).includes('.git'))
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([rel, e]) => [rel, e.isFile() ? crypto.createHash('sha256').update(fs.readFileSync(path.join(root, rel))).digest('hex') : e.isDirectory() ? 'dir' : 'other']),
  );

const tree = (files) => {
  const root = fs.mkdtempSync(path.join(dir, 'tree-'));
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  }
  return root;
};
const engines = (node) => JSON.stringify({ engines: { node } });

// protects: the floor compares major, minor and patch, and its refusal names both versions and the install line
test('#304 a tree whose engines.node this Node does not meet is refused with the reason and the fix', () => {
  const needs = tree({ 'package.json': engines('>=24.12.1') });
  assert.deepEqual(runtimeVerdict({ tree: needs, node: '24.12.0' }), {
    ok: false,
    line: 'runtime: refused, this release needs Node ≥ 24.12.1; this machine runs 24.12.0',
    reason: 'this release needs Node ≥ 24.12.1; this machine runs 24.12.0',
    fix: 'install Node 24 (nvm install 24; on macOS, brew install node@24)',
  });
  for (const node of ['24.12.1', '24.13.0', '25.0.0', '100.0.0']) assert.equal(runtimeVerdict({ tree: needs, node }).ok, true, node);
  assert.equal(runtimeVerdict({ tree: tree({ 'package.json': engines('>= 24') }), node: '22.19.0' }).reason, 'this release needs Node ≥ 24; this machine runs 22.19.0');
  assert.deepEqual([meets('24.0.0', '24'), meets('23.99.99', '24'), meets('25.0.0-pre', '24.1')], [true, false, true]);
});

// protects: a floor the check cannot read refuses rather than passes; a tree that names none has no floor
test('#304 an engines.node not in the >=N form, or a package.json that does not parse, is refused; none named is no floor', () => {
  const unread = runtimeVerdict({ tree: tree({ 'package.json': engines('^24 || >=26') }) });
  assert.deepEqual([unread.ok, unread.reason, unread.fix], [false, 'its package.json gives no Node floor this check reads: engines.node is "^24 || >=26", not >=N', 'install a newer Node LTS']);
  assert.match(runtimeVerdict({ tree: tree({ 'package.json': '{ "engines": ' }) }).line, /^runtime: refused, its package\.json gives no Node floor this check reads: /);
  assert.deepEqual(runtimeVerdict({ tree: tree({ 'package.json': '{}' }), node: '20.0.0' }), { ok: true, line: 'runtime: ok (Node 20.0.0)', reason: null, fix: null });
  assert.equal(runtimeVerdict({ tree: tree({}), node: '20.0.0' }).ok, true);
});

// protects: the tree's own SQLite check runs in a child of this Node, so a node:sqlite short of a capability is refused in its words
test("#304 the tree's lib/sqlite.mjs check runs in a child: a node:sqlite without DatabaseSync.aggregate is refused, not just a failed import", () => {
  assert.deepEqual(runtimeVerdict({ tree: systemRoot() }), { ok: true, line: `runtime: ok (Node ${NODE} meets ≥ 24; node:sqlite passes lib/sqlite.mjs's check)`, reason: null, fix: null });
  const short = runtimeVerdict({ tree: systemRoot(), run: (cmd, args) => runCommand(cmd, args, { env: SHORT_SQLITE }) });
  assert.deepEqual([short.ok, short.reason], [false, 'the SQLite journal needs Node 24 LTS: its node:sqlite has no DatabaseSync.aggregate()']);
  const silent = runtimeVerdict({ tree: tree({ 'lib/sqlite.mjs': 'process.exit(3);\n' }) });
  assert.equal(silent.reason, 'its SQLite check ended with 3');
});

// protects: a SQLite newer than the one CI reads the views on passing as ok, and a tree from before #664 refused for not naming it
test('#664 a SQLite newer than TESTED_SQLITE makes the runtime line untested, never refused; a tree without untestedSqlite stays ok', () => {
  const real = pathToFileURL(path.join(systemRoot(), 'lib/sqlite.mjs')).href;
  const fake = (version, word = true) =>
    `export const loadSqlite = () => ({ DatabaseSync: class { prepare() { return { get: () => ({ v: '${version}' }) }; } close() {} } });\n${word ? `export { untestedSqlite } from '${real}';\n` : ''}`;
  assert.deepEqual(runtimeVerdict({ tree: tree({ 'lib/sqlite.mjs': fake('3.99.0') }), node: '26.99.0' }), {
    ok: true,
    line: "runtime: untested (Node 26.99.0; node:sqlite passes lib/sqlite.mjs's check; SQLite 3.99.0 is newer than 3.54, the newest the journal's views are tested on)",
    reason: null,
    fix: null,
    warn: true,
  });
  for (const [version, word] of [['3.54.9', true], ['3.99.0', false]]) assert.match(runtimeVerdict({ tree: tree({ 'lib/sqlite.mjs': fake(version, word) }) }).line, /^runtime: ok \(/, version);
});

const refresh = (root, tag, env = process.env) => spawnSync(process.execPath, [REFRESH, '--root', root, '--from', SYSTEM, '--to', tag], { encoding: 'utf8', env });

// protects: the bridge itself: copy-refresh checks the release's runtime after the fetch, before it removes or copies a file
test('#304 copy-refresh refuses a release whose Node floor or SQLite this machine misses, every destination file byte for byte unchanged', () => {
  const { repo } = product();
  const before = hashes(repo);
  const floor = refresh(repo, 'v0.2.0');
  assert.deepEqual([floor.status, floor.stderr], [2, `copy-refresh: this release needs Node ≥ 99; this machine runs ${NODE}: install Node 99 (nvm install 99; on macOS, brew install node@99), then refresh again; nothing is copied\n`]);
  assert.deepEqual(hashes(repo), before);

  const sqlite = refresh(repo, 'v0.1.1', SHORT_SQLITE);
  assert.equal(sqlite.status, 2, sqlite.stdout);
  assert.match(sqlite.stderr, /^copy-refresh: the SQLite journal needs Node 24 LTS: its node:sqlite has no DatabaseSync\.aggregate\(\): install Node 24 \(nvm install 24; on macOS, brew install node@24\), then refresh again; nothing is copied$/m);
  assert.deepEqual(hashes(repo), before);

  const fine = refresh(repo, 'v0.1.1');
  assert.equal(fine.status, 0, fine.stderr);
  assert.equal(fs.readFileSync(path.join(repo, SYSTEM_FOLDER, 'VERSION'), 'utf8'), '0.1.1\n');
});

const gh = (calls) => (args) => {
  calls.push(args.join(' '));
  const url = args.find((a) => a.startsWith('repos/'));
  if (url === `repos/${SOURCE}/git/matching-refs/tags/v`) return git(SYSTEM, 'tag', '-l', 'v*').split('\n').map((t) => `refs/tags/${t}`).join('\n');
  const at = url && /contents\/CHANGELOG\.md\?ref=(v[\d.]+)$/.exec(url)?.[1];
  if (at) return git(SYSTEM, 'show', `${at}:CHANGELOG.md`);
  throw new Error(`gh: unexpected ${args.join(' ')}`);
};
const run = (cmd, args, options) => {
  if (args[0]?.endsWith('train/deployment.mjs')) return { status: 0, stdout: '  ✅ gh logged in\n', stderr: '' };
  if (args[0]?.endsWith('ci/system-smoke.mjs')) return { status: 0, stdout: 'system smoke: ok, 7 checks\n', stderr: '' };
  return runCommand(cmd, args, options);
};
const go = async (p, over) => {
  const [out, calls] = [[], []];
  const code = await update({ root: p.repo, gh: gh(calls), run, env: p.env, home: p.home, deployment: null, from: SYSTEM, log: (l) => out.push(l), ...over });
  return { code, out, calls, text: out.join('\n') };
};
const stateOf = (p) => [hashes(p.repo), git(p.repo, 'branch', '-a'), git(p.repo, 'worktree', 'list'), git(ORIGIN, 'branch', '--list'), fs.existsSync(path.join(p.base, trialFolder(p.repo)))];

// protects: update.mjs refuses before it makes a trial worktree or a PR, and says what to do
test('#304 update and update --check refuse a release this machine cannot run: no trial, no branch, no PR, the checkout unchanged', async () => {
  for (const over of [{ check: true }, { yes: true }]) {
    const p = product();
    const before = stateOf(p);
    const r = await go(p, over);
    assert.equal(r.code, 2, r.text);
    assert.ok(r.text.endsWith(`  runtime: refused, this release needs Node ≥ 99; this machine runs ${NODE}\nWhat is left for you:\n  install Node 99 (nvm install 99; on macOS, brew install node@99), then: node ${SYSTEM_FOLDER}/train/update.mjs`), r.text);
    assert.deepEqual(stateOf(p), before);
    assert.deepEqual(r.calls.filter((c) => c.startsWith('pr ')), []);
  }
});

// protects: --machine refuses before it moves the dispatcher's worktree or installs the watchdog of a release this machine cannot run
test('#304 update --machine refuses a release this machine cannot run before it changes anything on the machine', async () => {
  const p = product();
  const wt = path.join(p.base, 'dispatcher');
  fs.writeFileSync(path.join(p.repo, 'rational-trains.env'), '# this machine runs this deployment\n');
  git(p.repo, 'worktree', 'add', '-q', '--detach', wt, 'origin/main');
  const r = await go(p, { machine: true, env: { ...p.env, DISPATCH_CHECKOUT: p.repo, DISPATCH_WORKTREE: wt } });
  assert.equal(r.code, 2, r.text);
  assert.ok(r.text.endsWith(`  install Node 99 (nvm install 99; on macOS, brew install node@99), then: cd ${p.repo} && node ${SYSTEM_FOLDER}/train/update.mjs --machine`), r.text);
  assert.deepEqual(fs.readdirSync(p.home), []);
});

// protects: --check prints the runtime verdict for a release this machine runs, and the trial goes on
test('#304 update --check on a release this machine runs prints runtime: ok, then tries it', async () => {
  const p = product();
  const r = await go(p, { check: true, to: 'v0.1.1' });
  assert.equal(r.code, 0, r.text);
  assert.ok(r.out.includes(`  runtime: ok (Node ${NODE} meets ≥ 24; node:sqlite passes lib/sqlite.mjs's check)`), r.text);
  assert.match(r.text, /the trial: passed, then discarded \(--check\): nothing was changed/);
});
