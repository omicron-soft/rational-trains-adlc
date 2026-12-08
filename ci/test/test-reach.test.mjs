import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { collect, keep, main, readReach, summary } from '../reach-map.mjs';
import { git, gitCall, gitMakes, globDir, judged, program, promised, shell, where, withOptions } from '../reach-trace.mjs';
import { systemRoot } from '../../lib/system-root.mjs';

const TRACE = path.join(systemRoot(), 'ci/reach-trace.mjs');
const TRACE_URL = pathToFileURL(TRACE).href;

const tmp = (/** @type {string} */ prefix) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
const write = (/** @type {string} */ file, /** @type {string} */ text) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};
const GIT = "const git = (cwd, ...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'init.defaultBranch=main', ...a], { cwd, stdio: 'ignore' });";
const HEAD = `import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport fs from 'node:fs';\nimport os from 'node:os';\nimport path from 'node:path';\nimport { execFileSync, execSync, spawnSync } from 'node:child_process';\nconst root = path.resolve(import.meta.dirname, '../..');\nconst box = fs.mkdtempSync(path.join(os.tmpdir(), 'reach-box-'));\n${GIT}\n`;

/** Stand-in lane tests over a system of their own, under the trace: each one a way a test reaches, or does not reach, a file. */
const LANE = {
  'imports.test.mjs': "import '../../lib/mod.mjs';\ntest('x', () => fs.readFileSync(path.join(root, 'ci/test/fixtures/data.txt')));",
  'own-folder.test.mjs': "test('x', () => { fs.writeFileSync(path.join(box, 'a'), ''); fs.readdirSync(box); fs.readFileSync(path.join(box, 'a')); });",
  'views.test.mjs': "test('x', () => fs.readdirSync(path.join(root, 'quality/views')));",
  'child-env.test.mjs': "test('x', () => assert.equal(spawnSync(process.execPath, [path.join(root, 'lib/child.mjs')], { env: { PATH: process.env.PATH } }).status, 0));",
  'bash.test.mjs': "test('x', () => { spawnSync('bash', [path.join(root, 'ci/x.sh')], { cwd: box }); fs.readFileSync(path.join(root, 'lib/mod.mjs')); });",
  'git-box.test.mjs': "test('x', () => { git(box, 'init', '-q'); fs.writeFileSync(path.join(box, 'f'), 'f'); git(box, 'add', '-A'); git(box, 'commit', '-qm', 'f'); });",
  'git-root.test.mjs': "test('x', () => spawnSync('git', ['ls-files'], { cwd: root }));",
  'git-escape.test.mjs': "test('x', () => spawnSync('git', ['ls-files', '--', '../lib/mod.mjs'], { cwd: path.join(root, 'ci') }));",
  'env-shell.test.mjs': "test('x', () => execSync('cat \"${CONFIG}\"', { cwd: box, env: { PATH: process.env.PATH, CONFIG: path.join(root, 'lib/mod.mjs') } }));",
  'killed.test.mjs': "test('x', () => { fs.readFileSync(path.join(root, 'lib/killed.txt')); process.kill(process.pid, 'SIGKILL'); });",
  'copy.test.mjs': "import { copySystem } from './fixtures/copy.mjs';\ntest('x', async () => { const to = copySystem(path.join(box, 'copy')); await import(path.join(to, 'lib/copied.mjs')); });",
  'clone-alias.test.mjs': `import { alias } from '${TRACE_URL}';\nimport { copySystem } from './fixtures/copy.mjs';\ntest('x', async () => { const from = copySystem(path.join(box, 'copy')); git(from, 'init', '-q'); git(from, 'add', '-A'); git(from, 'commit', '-qm', 'c'); const to = alias(path.join(box, 'clone')); git(box, 'clone', '-q', from, to); await import(path.join(to, 'lib/cloned.mjs')); });`,
  'clone-plain.test.mjs': "import { copySystem } from './fixtures/copy.mjs';\ntest('x', () => { const from = copySystem(path.join(box, 'copy')); git(from, 'init', '-q'); git(from, 'add', '-A'); git(from, 'commit', '-qm', 'c'); git(box, 'clone', '-q', from, path.join(box, 'clone')); });",
  'transitive.test.mjs': "import { copySystem } from './fixtures/copy.mjs';\ntest('x', () => { const one = copySystem(path.join(box, 'one')); fs.cpSync(one, path.join(box, 'two'), { recursive: true }); });",
  'failing.test.mjs': "test('x', () => assert.fail('a failing test'));",
  'promisified.test.mjs': "import { promisify } from 'node:util';\nimport { exec, execFile } from 'node:child_process';\ntest('x', async () => { const run = promisify(execFile)(process.execPath, [path.join(root, 'lib/child.mjs')]); assert.equal(typeof run.child.pid, 'number'); assert.deepEqual(Object.keys(await run), ['stdout', 'stderr']); await promisify(exec)('cat lib/mod.mjs', { cwd: root }); });",
  'symlink.test.mjs': "test('x', () => { fs.symlinkSync(path.join(root, 'lib'), path.join(box, 'link')); fs.readFileSync(path.join(box, 'link/linked.txt')); fs.existsSync(path.join(box, 'link/optional.mjs')); });",
  'own-coverage.test.mjs': "test('x', () => spawnSync(process.execPath, [path.join(root, 'lib/child.mjs')], { env: { ...process.env, NODE_V8_COVERAGE: path.join(box, 'v8') } }));",
};
const COPY = "import fs from 'node:fs';\nimport path from 'node:path';\n" + `import { alias, quiet } from '${TRACE_URL}';\n` + "const root = path.resolve(import.meta.dirname, '../../..');\nexport function copySystem(to) { alias(to); quiet(() => fs.cpSync(root, to, { recursive: true, filter: (s) => !s.includes(`${path.sep}test${path.sep}`) })); return to; }\n";

/** The stand-in system, which the trace reads as a copy of its own (an alias from the start). */
function system() {
  const sys = path.join(tmp('rt-reach-'), 'sys');
  for (const [rel, text] of Object.entries({ 'lib/mod.mjs': 'export const x = 1;\n', 'lib/copied.mjs': 'export const x = 2;\n', 'lib/cloned.mjs': 'export const x = 3;\n', 'lib/killed.txt': 'k', 'lib/linked.txt': 'l','lib/child-data.txt': 'c', 'lib/child.mjs': "import fs from 'node:fs';\nfs.readFileSync(new URL('child-data.txt', import.meta.url));\n", 'ci/x.sh': 'cat lib/mod.mjs\n', 'ci/test/fixtures/data.txt': 'd', 'ci/test/fixtures/copy.mjs': COPY, 'quality/views/a.sql': 'select 1', 'ci/test/missing.test.mjs': '' })) write(path.join(sys, rel), text);
  for (const [name, body] of Object.entries(LANE)) write(path.join(sys, 'ci/test', name), `${HEAD}${body}\n`);
  return sys;
}

/** The stand-in lane run under the trace and measured, its coverage handed on to a coverage build's (#1919), and its map. */
function traced() {
  const sys = system();
  const reach = path.join(path.dirname(sys), 'reach-ci');
  const v8 = path.join(path.dirname(sys), 'v8');
  const files = Object.keys(LANE).map((n) => `ci/test/${n}`);
  const env = { ...process.env, NODE_TEST_CONTEXT: undefined, NODE_V8_COVERAGE: v8, RT_TEST_REACH: reach, RT_TEST_REACH_ALIAS: JSON.stringify([{ dir: sys, real: sys, urls: [] }]) };
  spawnSync(process.execPath, ['--test', '--test-concurrency=2', '--import', TRACE, ...files], { cwd: sys, encoding: 'utf8', env });
  if (process.env.NODE_V8_COVERAGE) fs.cpSync(v8, process.env.NODE_V8_COVERAGE, { recursive: true });
  const map = collect({ dirs: [reach], commit: 'abc1234', root: sys, now: new Date('2026-11-24T00:00:00Z') });
  return { sys, v8, map, of: (/** @type {string} */ name) => /** @type {import('../reach-map.mjs').Reach} */ (map.tests.find((t) => t.path === `ci/test/${name}`)) };
}
/** @type {ReturnType<typeof traced> | undefined} */
let lane;
const tracedOnce = () => (lane ??= traced());

test('#1511 the trace records what a lane test loads, reads, lists and runs, and what it cannot follow', () => {
  // protects: a regression riding past #1512 because the map missed a file a test reaches
  const { map, of } = tracedOnce();
  assert.deepEqual([of('imports.test.mjs').files, of('imports.test.mjs').bounded], [['ci/test/fixtures/data.txt', 'ci/test/imports.test.mjs', 'lib/mod.mjs'], true], 'an import and a fixture, both files');
  assert.deepEqual([of('own-folder.test.mjs').files, of('own-folder.test.mjs').dirs], [['ci/test/own-folder.test.mjs'], []], "a test's own temporary folder is nothing of the system's");
  assert.deepEqual(of('views.test.mjs').dirs, ['quality/views']);
  assert.ok(['lib/child.mjs', 'lib/child-data.txt'].every((f) => of('child-env.test.mjs').files.includes(f)), 'a node child given an env of its own is traced');
  assert.deepEqual([of('bash.test.mjs').bounded, of('bash.test.mjs').opaque.length, of('bash.test.mjs').files.includes('lib/mod.mjs')], [false, 1, false], 'bash on a script of the tree is opaque, and ends the trace of its process');
  assert.deepEqual([of('git-box.test.mjs').files, of('git-box.test.mjs').dirs, of('git-box.test.mjs').opaque], [['ci/test/git-box.test.mjs'], [], []], 'git init, add and commit in a temporary folder');
  assert.deepEqual([of('git-root.test.mjs').dirs, of('git-root.test.mjs').bounded], [['.'], true], 'git ls-files in the root lists it');
  assert.deepEqual(of('git-escape.test.mjs').dirs, ['.'], 'a pathspec out of its folder lists the root');
  assert.deepEqual([of('env-shell.test.mjs').opaque.length, of('env-shell.test.mjs').bounded], [1, false], "a shell's expansion of a variable naming the system is opaque");
  assert.deepEqual([of('killed.test.mjs').files.includes('lib/killed.txt'), of('killed.test.mjs').exit, of('killed.test.mjs').bounded], [true, null, false], 'a SIGKILL keeps what was read before it');
  assert.deepEqual([of('copy.test.mjs').files.includes('lib/copied.mjs'), of('copy.test.mjs').dirs, of('copy.test.mjs').bounded], [true, [], true], "the copying is quiet, the copy's module the system's");
  assert.deepEqual([of('clone-alias.test.mjs').files.includes('lib/cloned.mjs'), of('clone-alias.test.mjs').opaque, of('clone-alias.test.mjs').bounded], [true, [], true], "a clone into an alias: its reads are the system's");
  assert.deepEqual([of('clone-plain.test.mjs').opaque, of('clone-plain.test.mjs').bounded], [['git clone'], false], 'a clone of a copy into a folder no alias holds is opaque');
  assert.deepEqual([of('transitive.test.mjs').dirs, of('transitive.test.mjs').bounded], [['.'], true], "a copy of a copy, outside quiet, lists the system's root");
  assert.deepEqual([of('failing.test.mjs').exit, of('failing.test.mjs').bounded], [1, false]);
  assert.deepEqual(of('missing.test.mjs'), { path: 'ci/test/missing.test.mjs', suite: 'ci', component: null, target: null, files: [], dirs: [], opaque: [], exit: null, bounded: false }, 'a lane test with no record');
  assert.deepEqual([map.version, map.commit, map.recorded_at, map.tests.length], [1, 'abc1234', '2026-11-24T00:00:00.000Z', Object.keys(LANE).length + 1]);
  assert.equal(summary(map), 'reach: 19 lane tests traced, 11 bounded, 8 unbounded (5 opaque, 3 failed)');
});

test("[1919-e2b3c4] the traced lane runs measured, as in a coverage build: a child in its parent's coverage traced, one with its own opaque, the tracer's own functions measured", () => {
  // protects: a coverage build that reads the tracer as uncovered (crapper over its baseline), or a traced lane failing under one
  const { v8, of } = tracedOnce();
  assert.deepEqual([of('child-env.test.mjs').bounded, of('promisified.test.mjs').opaque], [true, ['cat lib/mod.mjs']], "a child in its parent's coverage folder is traced");
  assert.deepEqual([of('own-coverage.test.mjs').opaque.length, of('own-coverage.test.mjs').bounded], [1, false], 'a child measuring a coverage of its own is opaque');
  assert.match(of('own-coverage.test.mjs').opaque[0], /^a child measuring its coverage, which the trace would join: /);
  const scripts = fs.readdirSync(v8).flatMap((n) => JSON.parse(fs.readFileSync(path.join(v8, n), 'utf8')).result);
  const ran = new Set(scripts.filter((/** @type {any} */ s) => s.url === TRACE_URL).flatMap((/** @type {any} */ s) => s.functions.filter((/** @type {any} */ f) => f.ranges[0].count > 0).map((/** @type {any} */ f) => f.functionName)));
  assert.deepEqual(['note', 'patchFs', 'child', 'hide', 'start'].filter((n) => !ran.has(n)), [], `the tracer's functions in the lane's coverage: ${[...ran].sort().join(', ')}`);
});

test('#1670 a promisified exec or execFile is judged as the plain one, and a read through a symlink into the system is recorded', () => {
  // protects: C15 and C16, a test skipped by #1512 because its spawn or its read through a link escaped the trace
  const { of } = tracedOnce();
  const promisified = of('promisified.test.mjs');
  assert.deepEqual([['lib/child.mjs', 'lib/child-data.txt'].every((f) => promisified.files.includes(f)), promisified.opaque, promisified.exit], [true, ['cat lib/mod.mjs'], 0], "promisify(execFile)'s node child traced, promisify(exec)'s shell judged");
  assert.deepEqual([of('symlink.test.mjs').files, of('symlink.test.mjs').bounded], [['ci/test/symlink.test.mjs', 'lib/linked.txt', 'lib/optional.mjs'], true], 'a file read, and one tested before it is there');
});

const ROOT = systemRoot();
const BIN = path.join(ROOT, 'ci/test/fixtures/bin');
const ENV = { PATH: [BIN, process.env.PATH].join(path.delimiter) };

test('#1670 the trace judges git in-process: its folder, the repositories it names, a listing, its metadata, what it makes', () => {
  // protects: a git spawn judged wrong where coverage never saw the judging, inside traced children only
  const box = tmp('rt-reach-git-');
  assert.deepEqual(gitCall(['-C', 'sub', '-c', 'a=b', '--git-dir', 'g', '--work-tree=w', '--bare', 'log', '-1'], '/d', { GIT_DIR: 'e' }), { dir: '/d/sub', at: ['/d/e', '/d/sub/g', '/d/sub/w'], values: ['a=b'], sub: 'log', rest: ['-1'] });
  assert.deepEqual(gitCall([], '/d', {}), { dir: '/d', at: [], values: [], sub: '', rest: [] });
  const made = [
    ['clone', ['https://h/o/repo.git/'], '/d/repo'],
    ['clone', ['a', 'b'], '/d/b'],
    ['clone', [], null],
    ['worktree', ['add', 'w'], '/d/w'],
    ['worktree', ['list'], null],
    ['push', ['/r'], '/r'],
    ['push', ['origin'], null],
    ['push', [], null],
    ['commit', [], '/d'],
  ];
  assert.deepEqual(made.map(([sub, words]) => gitMakes(/** @type {string} */ (sub), /** @type {string[]} */ (words), '/d')), made.map((m) => m[2]));
  const ci = path.join(ROOT, 'ci');
  assert.deepEqual(
    [git(['ls-files'], ROOT, {}), git(['ls-tree', 'HEAD'], ci, {}), git(['grep', 'x', '--', '../lib'], ci, {}), git(['status'], box, { GIT_DIR: path.join(ROOT, '.git') }), git(['--git-dir=' + path.join(ROOT, '.git'), 'log'], box, {})],
    [[['d', ROOT]], [['d', ci]], [['d', ROOT]], [['d', ROOT]], [['d', ROOT]]],
    'a listing: its own folder, or the root once it may leave it',
  );
  assert.deepEqual([git(['log'], box, {}), git(['rev-parse', 'HEAD'], ROOT, {})], [[], []], 'nothing of the system, and its metadata');
  assert.deepEqual(
    [git(['-c', `core.hooksPath=${ROOT}/x`, 'commit'], box, {}), git(['clone', '-q', ROOT, path.join(box, 'c')], box, {}), git(['worktree', 'list'], ROOT, {})],
    [[['o', 'git commit']], [['o', 'git clone']], [['o', 'git worktree']]],
  );
});

test('#1670 the trace judges a program and a shell line in-process: node, a stub, git, env, a tool by its arguments, folder or environment', () => {
  // protects: a spawn of the system's files left unjudged, or a harmless one made opaque, by judging coverage never saw
  const box = tmp('rt-reach-program-');
  write(path.join(box, 'node-tool'), '#!/usr/bin/env node\n');
  write(path.join(box, 'sh-tool'), '#!/bin/sh\n');
  const cat = path.join(ROOT, 'lib/x');
  assert.deepEqual([program(process.execPath, ['x'], ROOT, ENV), program('node', [], ROOT, ENV), program(path.join(box, 'node-tool'), [], ROOT, ENV), program(path.join(box, 'sh-tool'), [], ROOT, ENV)], [[], [], [], [['o', 'sh-tool']]], 'node, by its name or its first line');
  assert.deepEqual(program('gh', ['pr', 'view'], box, ENV), [['f', path.join(BIN, 'gh')], ['f', path.join(ROOT, 'ci/test/fixtures/stub.sh')]], 'a stub reads itself and stub.sh');
  assert.deepEqual(program('gh', ['pr', 'view'], box, { ...ENV, RT_TEST_REAL_TOOLS: 'pnpm,gh' }), [['o', 'gh pr view']], 'a stub run as the real tool');
  assert.deepEqual([program('git', ['ls-files'], ROOT, ENV), program('env', ['-i', 'A=1', 'git', 'ls-files'], ROOT, ENV), program('env', ['A=1'], box, ENV)], [[['d', ROOT]], [['d', ROOT]], []]);
  assert.deepEqual(
    [program('cat', [cat], box, ENV), program('sleep', ['1'], ROOT, ENV), program('ls', [], ROOT, ENV), program('ls', [], box, { ...ENV, CONFIG: path.join(ROOT, 'lib') }), program('ls', [], box, { ...ENV, npm_config_x: ROOT }), program('ls', [], box, ENV)],
    [[['o', `cat ${cat}`]], [], [['o', 'ls']], [['o', 'ls']], [], []],
    'an argument, the folder or the environment naming the system; a tool blind to its folder',
  );
  assert.deepEqual([shell('echo $(cat x)', ROOT, ENV), shell('echo $(date)', box, ENV)], [[['o', 'sh -c echo $(cat x)']], []]);
  assert.deepEqual(shell(`A=1 git -C "${ROOT}" ls-files && sleep 1; cat "${cat}" | wc -l; `, box, ENV), [['d', ROOT], ['o', `cat ${cat}`]], 'each simple command, its assignments left out');
  assert.deepEqual(
    [
      judged('execSync', ['git ls-files'], { argv: [], options: {}, cwd: ROOT, env: ENV }),
      judged('fork', ['/x.mjs'], { argv: [], options: {}, cwd: ROOT, env: ENV }),
      judged('spawn', ['git', ['ls-files']], { argv: ['ls-files'], options: { shell: true }, cwd: ROOT, env: ENV }),
      judged('spawnSync', ['git', ['ls-files']], { argv: ['ls-files'], options: {}, cwd: ROOT, env: ENV }),
    ],
    [[['d', ROOT]], [['f', '/x.mjs']], [['d', ROOT]], [['d', ROOT]]],
  );
});

test("#1670 the trace's own pieces in-process: a child's options, a glob's folder, a path through a symlink, the promisified form", async () => {
  // protects: the trace handing a child no options, a glob's folder lost, a read through a link lost, a promisified spawn's result changed
  const set = (/** @type {object} */ o) => ({ ...o, env: 1 });
  const cb = () => {};
  assert.deepEqual(
    [withOptions(['f', ['a'], { cwd: '/' }], 2, set), withOptions(['f', ['a']], 2, set), withOptions(['f', ['a'], undefined, cb], 2, set), withOptions(['c', cb], 1, set)],
    [['f', ['a'], { cwd: '/', env: 1 }], ['f', ['a'], { env: 1 }], ['f', ['a'], { env: 1 }, cb], ['c', { env: 1 }, cb]],
  );
  assert.deepEqual([globDir('lib/*.mjs', { cwd: '/r' }), globDir(['a/b/c.txt', 'x'], { cwd: '/r' }), globDir('**/x', { cwd: '/r' }), globDir('*.mjs'), globDir([1])], ['/r/lib', '/r/a/b', '/r', process.cwd(), null]);
  const box = tmp('rt-reach-where-');
  fs.symlinkSync(path.join(ROOT, 'ci'), path.join(box, 'ci-link'));
  assert.deepEqual(
    [
      where(path.join(box, 'ci-link/reach-map.mjs')),
      where(path.join(box, 'ci-link/none/new.mjs')),
      where(path.join(box, 'ci-link/reach-trace.mjs')),
      where(path.join(box, 'none/new.mjs')),
      where(ROOT),
      where(Buffer.from(path.join(ROOT, 'lib'))),
      where(pathToFileURL(path.join(ROOT, 'node_modules/x'))),
      where(42),
    ],
    ['ci/reach-map.mjs', 'ci/none/new.mjs', null, null, '.', 'lib', null, null],
    'through a link into the root, never the tracer itself or node_modules',
  );
  /** @type {unknown[][]} */
  const calls = [];
  const run = (/** @type {unknown[]} */ ...args) => {
    calls.push(args);
    const done = /** @type {(e: Error | null, o: string, e2: string) => void} */ (args.at(-1));
    setImmediate(() => (args[0] === 'fail' ? done(new Error('no'), 'o', 'e') : done(null, 'o', 'e')));
    return 'the child';
  };
  const ok = promised(run)('go', ['x']);
  assert.deepEqual([ok.child, await ok, calls[0].slice(0, 2)], ['the child', { stdout: 'o', stderr: 'e' }, ['go', ['x']]]);
  await assert.rejects(promised(run)('fail'), { message: 'no', stdout: 'o', stderr: 'e' });
  assert.throws(() => promised(() => { throw new TypeError('bad'); })(), TypeError, 'a call the spawn refuses throws, as Node\'s own does');
});

test('#1670 reach-map.mjs main: collect, summary, keep and its usage, in-process', () => {
  // protects: the map's command line, whose exits run-tests.sh reads, left untested in-process
  const dir = tmp('rt-reach-main-');
  write(path.join(dir, 'reach-ci/a.ndjson'), ['{"owner":"ci/test/a.test.mjs","pid":1,"root":true}', '{"f":"lib/a.mjs"}', '{"exit":0}', ''].join('\n'));
  /** @type {string[]} */
  const said = [];
  const io = { print: (/** @type {string} */ s) => said.push(s), warn: (/** @type {string} */ s) => said.push(`! ${s}`) };
  const [out, bare, into] = [path.join(dir, 'map.json'), path.join(dir, 'bare.json'), path.join(dir, 'state/test-reach.json')];
  const line = 'reach: 1 lane tests traced, 1 bounded, 0 unbounded (0 opaque, 0 failed)';
  assert.deepEqual(
    [main(['--collect', path.join(dir, 'reach-ci'), '--commit', 'abc1234', '--out', out, '--root', dir], io), main(['--collect', path.join(dir, 'reach-ci'), '--out', bare, '--root', dir], io), main(['--summary', out], io), main(['--summary', path.join(dir, 'none.json')], io), main(['--keep', out, '--into', into], io), main(['--collect', path.join(dir, 'reach-ci')], io), main([], io)],
    [0, 0, 0, 1, 0, 64, 64],
  );
  assert.deepEqual(said.slice(0, 5), [line, line, line, `reach: no map in ${path.join(dir, 'none.json')}`, `== reach map kept: ${into} is abc1234's`]);
  assert.match(said[5], /^! usage: reach-map\.mjs --collect/);
  assert.deepEqual([JSON.parse(fs.readFileSync(bare, 'utf8')).commit, JSON.parse(fs.readFileSync(into, 'utf8')).commit], ['unknown', 'abc1234']);
});

test('#1511 the trace unset changes nothing: the same output with and without its import', () => {
  // protects: a lane's verdict moved by a tracer that should be off
  const sys = system();
  const run = (/** @type {string[]} */ pre) => spawnSync(process.execPath, [...pre, '--test', '--test-reporter=tap', 'ci/test/imports.test.mjs', 'ci/test/child-env.test.mjs'], { cwd: sys, encoding: 'utf8', env: { ...process.env, NODE_TEST_CONTEXT: undefined, RT_TEST_REACH: '' } });
  const plain = (/** @type {string} */ s) => s.replace(/duration_ms:? [\d.]+/g, 'duration_ms');
  const [off, without] = [run(['--import', TRACE]), run([])];
  assert.equal(plain(off.stdout), plain(without.stdout));
  assert.deepEqual([off.status, off.stderr], [without.status, without.stderr]);
});

test('#1511 the machine keeps the newest map: a newer commit replaces it, an older or the same one does not', () => {
  // protects: a release into a train branch rolling the map back past main's
  const dir = tmp('rt-reach-keep-');
  const map = (/** @type {string} */ commit, at = '2026-11-24T00:00:00Z') => {
    const file = path.join(dir, `${commit}.json`);
    fs.writeFileSync(file, JSON.stringify({ version: 1, commit, recorded_at: at, tests: [] }));
    return file;
  };
  const into = path.join(dir, 'state', 'test-reach.json');
  const time = (/** @type {string} */ c) => ({ old: 100, new: 200 })[/** @type {'old' | 'new'} */ (c)] ?? null;
  assert.match(keep({ map: map('old'), into, time }), /^kept/);
  assert.match(keep({ map: map('new'), into, time }), /^kept/);
  assert.match(keep({ map: map('old'), into, time }), /^not kept/);
  assert.match(keep({ map: map('new'), into, time }), /^not kept/);
  assert.match(keep({ map: path.join(dir, 'none.json'), into, time }), /^not kept: .* holds no map/);
  assert.equal(JSON.parse(fs.readFileSync(into, 'utf8')).commit, 'new');
  assert.match(keep({ map: map('elsewhere', '2026-11-25T00:00:00Z'), into, time }), /^kept/, 'a commit this checkout does not know: by its recorded time');
  assert.match(keep({ map: map('old', '2026-11-23T00:00:00Z'), into, time }), /^not kept/, 'a known commit over an unknown one recorded later: by the recorded time too');
});

// protects: [1818-cbfa7c] a dirty tree's map replacing the machine's clean one, which readReach then refuses
test("[1818-cbfa7c] keep refuses a dirty tree's map and leaves the saved clean map in place; readReach still refuses a dirty commit", () => {
  const dir = tmp('rt-reach-dirty-');
  const map = (/** @type {string} */ commit) => {
    const file = path.join(dir, `${commit}.json`);
    fs.writeFileSync(file, JSON.stringify({ version: 1, commit, recorded_at: '2026-11-24T00:00:00Z', tests: [] }));
    return file;
  };
  const into = path.join(dir, 'state', 'test-reach.json');
  const time = (/** @type {string} */ c) => ({ abc1234: 100, 'def5678-dirty': 200 })[/** @type {'abc1234'} */ (c)] ?? null;
  assert.match(keep({ map: map('abc1234'), into, time }), /^kept/);
  assert.equal(keep({ map: map('def5678-dirty'), into, time }), `not kept: a dirty tree's map (def5678-dirty), so ${into} stays as it was`);
  assert.equal(JSON.parse(fs.readFileSync(into, 'utf8')).commit, 'abc1234');
  assert.deepEqual(readReach({ file: map('def5678-dirty'), git: () => '' }), { none: 'its commit def5678-dirt is not in the checkout' });
});

// protects: [1818-195ecc] a lane's .test.ts with no record missing from the map instead of unbounded
test("[1818-195ecc] collect lists a lane's *.test.ts beside its *.test.mjs, each with no record unbounded", () => {
  const dir = tmp('rt-reach-ts-');
  for (const rel of ['ci/test/a.test.mjs', 'ci/test/b.test.ts', 'ci/test/helper.mjs', 'cloud-reviewer/test/c.test.ts']) write(path.join(dir, rel), '');
  const map = collect({ dirs: [path.join(dir, 'reach-ci'), path.join(dir, 'reach-reviewer')], commit: 'abc1234', root: dir });
  assert.deepEqual(map.tests.map((t) => [t.path, t.suite, t.bounded]), [['ci/test/a.test.mjs', 'ci', false], ['ci/test/b.test.ts', 'ci', false], ['cloud-reviewer/test/c.test.ts', 'reviewer', false]]);
});

test('#1511 run-tests.sh traces the release into main and collects the map; any other full run, a narrowed lane, a coverage build or a tree without the tracer is not traced', () => {
  // protects: the lanes slowed by the trace outside the one run the map comes from, V8 coverage mixed with it, and records left in the uploaded report
  const script = fs.readFileSync(path.join(systemRoot(), 'ci/run-tests.sh'), 'utf8').split('\n');
  const block = (/** @type {string} */ open, /** @type {string} */ close) => {
    const from = script.indexOf(open);
    return script.slice(from, script.findIndex((l, i) => i > from && l === close) + 1).join('\n');
  };
  const lane = block('system_lane() { # system_lane <name> <test dir>', '}')
    .replace('node --test --import ./$rt/lib/test-names.mjs', `sh -c 'echo "\${RT_TEST_REACH:-untraced} \${NODE_OPTIONS:-}"' sh`)
    .replace('node ./$rt/ci/v8-lcov.mjs', 'true');
  const reachBlock = block('reach_dirs=("$src"/report/reach-*)', 'fi').replace('node $rt/ci/reach-map.mjs', `node ${JSON.stringify(path.join(systemRoot(), 'ci/reach-map.mjs'))} --root "$src"`);
  const run = (/** @type {string} */ coverage, /** @type {boolean} */ narrowed, tracer = true, release = true) => {
    const dir = tmp('rt-reach-sh-');
    fs.mkdirSync(path.join(dir, 'report'));
    fs.mkdirSync(path.join(dir, 'picks'));
    fs.mkdirSync(path.join(dir, 'ci/test'), { recursive: true });
    if (tracer) fs.writeFileSync(path.join(dir, 'ci/reach-trace.mjs'), '');
    fs.writeFileSync(path.join(dir, 'ci/static-context.json'), `${JSON.stringify({ version: 1, release }, null, 2)}\n`);
    if (narrowed) fs.writeFileSync(path.join(dir, 'picks/ci'), 'ci/test/a.test.mjs\0');
    const body = `set -uo pipefail\nsrc=${JSON.stringify(dir)}\nrt=.\npicks=${JSON.stringify(path.join(dir, 'picks'))}\n${lane}\nsystem_lane ci ci/test\nmkdir -p "$src/report/reach-ci"\nprintf '%s\\n' '{"owner":"ci/test/a.test.mjs","pid":1,"root":true}' '{"f":"lib/a.mjs"}' '{"exit":0}' > "$src/report/reach-ci/a.ndjson"\n${reachBlock}\n`;
    const out = spawnSync('bash', ['-c', body], { cwd: dir, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: dir, VITEST_COVERAGE: coverage, RUN_COMMIT: 'abc1234', RT_TEST_REACH: '' } });
    return { said: fs.readFileSync(path.join(dir, 'report/ci.txt'), 'utf8').trim(), out: out.stdout, map: JSON.parse(fs.readFileSync(path.join(dir, 'report/test-reach.json'), 'utf8')), left: fs.readdirSync(path.join(dir, 'report')).sort(), dir };
  };
  const full = run('0', false);
  const [folder, ...options] = full.said.split(' ');
  assert.deepEqual([folder, options.at(-1)], [`${full.dir}/report/reach-ci`, `--import=${full.dir}/./ci/reach-trace.mjs`], 'the trace imported after any NODE_OPTIONS of its own');
  assert.deepEqual([run('1', false).said.split(' ')[0], run('0', true).said.split(' ')[0], run('0', false, false).said.split(' ')[0], run('0', false, true, false).said.split(' ')[0]], ['untraced', 'untraced', 'untraced', 'untraced'], 'a coverage build, a narrowed lane, a tree without the tracer, a run that is not the release');
  assert.deepEqual([full.map.commit, full.map.tests.map((/** @type {any} */ t) => [t.path, t.files, t.bounded])], ['abc1234', [['ci/test/a.test.mjs', ['lib/a.mjs'], true]]]);
  assert.match(full.out, /^== reach: 1 lane tests traced, 1 bounded, 0 unbounded \(0 opaque, 0 failed\)$/m);
  assert.deepEqual(full.left, ['ci.status', 'ci.txt', 'test-reach.json', 'test-reach.txt'], 'the records removed once the map is written');
});
