import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { TEST_REAL_HOME } from '../../lib/settings.mjs';
import { realTool, STUB_TOOLS, STUBS, stubbedPath, stubsInto, unlessReal } from './fixtures/stubs.mjs';

const NAMES = fileURLToPath(new URL('../../lib/test-names.mjs', import.meta.url));
const tmp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
const under = (dir, parent) => !path.relative(parent, dir).startsWith('..');
const sh = (script, env = {}) => spawnSync('/bin/sh', ['-c', script], { encoding: 'utf8', env: { ...process.env, RT_TEST_REAL_TOOLS: '', ...env } });

/** A "real" tool in a folder of its own, which says its name and argv. @param {string} dir @param {string} tool */
function realOne(dir, tool) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, tool), `#!/bin/sh\necho "real ${tool} $*"\n`, { mode: 0o755 });
  return dir;
}

// protects: a tool that reaches an account is a stub in every test and child, and answers no account's facts
test('every tool that reaches an account resolves to the stubs, which fail and say so', () => {
  assert.equal(process.env.PATH?.split(path.delimiter)[0], STUBS, 'first on PATH');
  for (const tool of STUB_TOOLS) {
    assert.equal(sh(`command -v ${tool}`).stdout.trim(), path.join(STUBS, tool), tool);
    const run = sh(`${tool} config get-value project`);
    assert.equal(run.status, 1, tool);
    assert.equal(run.stdout, '', `${tool} answers nothing`);
    assert.match(run.stderr, new RegExp(`^${tool}: a test stub .*RT_TEST_REAL_TOOLS=${tool}`), tool);
  }
});

test('a stub records its argv and answers from a fixture', () => {
  const dir = tmp('stubs-2159-');
  try {
    const log = path.join(dir, 'calls');
    fs.writeFileSync(path.join(dir, 'gh.out'), '{"state":"OPEN"}\n');
    fs.writeFileSync(path.join(dir, 'gcloud.out'), '');
    fs.writeFileSync(path.join(dir, 'gcloud.status'), '3\n');
    const env = { RT_STUB_LOG: log, RT_STUB_ANSWERS: dir };
    const gh = sh("gh pr view 7 --json state --repo 'a b'", env);
    assert.deepEqual([gh.status, gh.stdout], [0, '{"state":"OPEN"}\n']);
    assert.equal(sh('gcloud auth list', env).status, 3);
    assert.equal(sh('pnpm --version', env).status, 1, 'no answer for pnpm: the stub fails');
    assert.deepEqual(fs.readFileSync(log, 'utf8').split('\n'), ['gh pr view 7 --json state --repo a b', 'gcloud auth list', 'pnpm --version', '']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('RT_TEST_REAL_TOOLS runs the real tool, the next on PATH that is no stub', () => {
  const dir = tmp('stubs-2159-real-');
  try {
    const copy = stubsInto(path.join(dir, 'copy', 'bin'));
    const real = realOne(path.join(dir, 'real'), 'gh');
    const PATH = [STUBS, copy, real].join(path.delimiter);
    assert.equal(sh('gh auth status', { PATH, RT_TEST_REAL_TOOLS: 'gcloud,gh' }).stdout, 'real gh auth status\n');
    assert.equal(sh('gh auth status', { PATH, RT_TEST_REAL_TOOLS: 'all' }).stdout, 'real gh auth status\n');
    assert.equal(sh('gh auth status', { PATH, RT_TEST_REAL_TOOLS: 'gcloud' }).status, 1, 'another tool named: still the stub');
    const none = sh('gh auth status', { PATH: [copy, STUBS].join(path.delimiter), RT_TEST_REAL_TOOLS: 'gh' });
    assert.equal(none.status, 127, 'no loop between two copies of the stubs');
    assert.match(none.stderr, /no real gh is on PATH/);
    assert.equal(stubbedPath('/usr/bin:/bin'), `${STUBS}:/usr/bin:/bin`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a test of a real tool runs only where it is opted in', () => {
  assert.equal(realTool('pnpm', {}), false);
  assert.equal(realTool('pnpm', { RT_TEST_REAL_TOOLS: 'gh,pnpm' }), true);
  assert.equal(realTool('pnpm', { RT_TEST_REAL_TOOLS: 'all' }), true);
  assert.equal(realTool('pnpm', { RT_TEST_REAL_TOOLS: 'pnpmx' }), false);
  assert.equal(unlessReal('claude') === false, realTool('claude'));
});

// protects: a run writes nothing into the person's HOME, and its own HOME goes when the test file's process ends
test("a test file's HOME is its own under os.tmpdir(), inherited by its children and removed at exit", () => {
  const person = os.userInfo().homedir;
  assert.notEqual(process.env.HOME, person);
  assert.equal(process.env[TEST_REAL_HOME], process.env.HOME, 'the settings loader reads no config in it');
  assert.equal(os.homedir(), process.env.HOME);
  assert.ok(under(process.env.HOME, os.tmpdir()), `${process.env.HOME} is under ${os.tmpdir()}`);
  for (const name of ['XDG_CONFIG_HOME', 'XDG_CACHE_HOME', 'CLOUDSDK_CONFIG', 'GH_CONFIG_DIR', 'CODEX_HOME', 'CLAUDE_CONFIG_DIR']) assert.equal(process.env[name], undefined, name);
  assert.equal(sh('echo "$HOME"').stdout.trim(), process.env.HOME, 'a child inherits it');

  const env = { ...process.env, HOME: person, XDG_CACHE_HOME: path.join(person, '.cache') };
  delete env[TEST_REAL_HOME];
  const code = `const fs = await import('node:fs'); if (process.env.HOME !== ${JSON.stringify(person)}) fs.mkdirSync(process.env.HOME + '/.gstack'); console.log(JSON.stringify([process.env.HOME, process.env.XDG_CACHE_HOME ?? null]));`;
  const run = spawnSync(process.execPath, ['--import', NAMES, '--input-type=module', '-e', code], { encoding: 'utf8', env });
  assert.equal(run.status, 0, run.stderr);
  const [home, cache] = JSON.parse(run.stdout);
  assert.ok(under(home, os.tmpdir()) && home !== person, home);
  assert.equal(cache, null);
  assert.ok(!fs.existsSync(home), 'removed at exit');
});
