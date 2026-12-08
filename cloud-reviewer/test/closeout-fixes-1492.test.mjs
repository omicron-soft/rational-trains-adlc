import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { loadSettings } from '../../lib/settings.mjs';

const RUNNERS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function world() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'effort-1492-'));
  const repo = path.join(dir, 'repo');
  const origin = path.join(dir, 'origin.git');
  const bin = path.join(dir, 'bin');
  const home = path.join(dir, 'home');
  const argsLog = path.join(dir, 'claude-args.log');
  for (const d of [repo, origin, bin, home]) fs.mkdirSync(d, { recursive: true });
  const genv = { ...process.env, GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_NOSYSTEM: '1' };
  const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', env: genv }).trim();
  const commit = (msg, ...extra) => git(repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', msg, ...extra);
  git(origin, 'init', '-q', '--bare');
  git(repo, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(repo, 'a.js'), 'export const a = 1;\n');
  git(repo, 'add', '-A');
  commit('one');
  const from = git(repo, 'rev-parse', 'HEAD');
  git(repo, 'checkout', '-q', '-b', 'feat/7-a');
  fs.writeFileSync(path.join(repo, 'a.js'), 'export const a = 2;\n');
  commit('fix: a (#7)', '-a');
  git(repo, 'checkout', '-q', 'main');
  git(repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'merge', '-q', '--no-ff', 'feat/7-a', '-m', 'Merge pull request #7 from o/feat/7-a', '-m', 'fix: a (#7)');
  const to = git(repo, 'rev-parse', 'HEAD');
  git(repo, 'remote', 'add', 'origin', origin);
  git(repo, 'push', '-q', 'origin', 'main');
  fs.writeFileSync(path.join(bin, 'claude'), `#!/bin/sh\necho "$*" >> '${argsLog}'\nexit 0\n`, { mode: 0o755 });
  const env = { PATH: `${bin}:${process.env.PATH}`, HOME: home, XDG_CACHE_HOME: path.join(dir, 'cache'), RT_QUALITY_OFF: '1', GIT_CONFIG_GLOBAL: os.devNull, RT_TEST_REAL_HOME: os.homedir() };
  const run = (script, args, extra = {}) => spawnSync(process.execPath, [path.join(RUNNERS, script), ...args], { cwd: repo, env: { ...env, ...extra }, encoding: 'utf8', timeout: 120_000 });
  const login = () => {
    fs.mkdirSync(path.join(home, '.deepseek'), { recursive: true });
    fs.writeFileSync(path.join(home, '.deepseek', 'auth.json'), JSON.stringify({ DEEPSEEK_API_KEY: 'sk-test-1492' }), { mode: 0o600 });
  };
  const efforts = () => (fs.existsSync(argsLog) ? fs.readFileSync(argsLog, 'utf8') : '').split('\n').map((l) => l.match(/--effort (\S+)/)?.[1]).filter(Boolean);
  return { dir, from, to, run, login, efforts, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('#1492 C8: claude-pr.mjs --reviewer deepseek takes RT_DEEPSEEK_EFFORT when --effort is not given', () => {
  const w = world();
  try {
    const effortOf = (out) => JSON.parse(fs.readFileSync(path.join(out, 'deepseek_agentic-4242', 'pr-4242', 'result.json'), 'utf8')).effort;
    const unset = path.join(w.dir, 'out-unset');
    const r = w.run('claude-pr.mjs', ['--reviewer', 'deepseek', '--pr', '4242', '--out', unset], { RT_DEEPSEEK_EFFORT: 'max' });
    assert.equal(r.status, 1, r.stderr);
    assert.equal(effortOf(unset), 'max', r.stderr);
    const named = path.join(w.dir, 'out-named');
    const n = w.run('claude-pr.mjs', ['--reviewer', 'deepseek', '--pr', '4242', '--out', named, '--effort', 'low'], { RT_DEEPSEEK_EFFORT: 'max' });
    assert.equal(n.status, 1, n.stderr);
    assert.equal(effortOf(named), 'low', n.stderr);
    const bad = w.run('claude-pr.mjs', ['--reviewer', 'deepseek', '--pr', '4242', '--out', unset, '--effort', 'huge'], { RT_DEEPSEEK_EFFORT: 'max' });
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /--effort is one of .*, not "huge"/);
  } finally {
    w.done();
  }
});

test('#1492 C8: deepseek-train.mjs takes RT_DEEPSEEK_EFFORT when --effort is not given', () => {
  const w = world();
  try {
    w.login();
    const args = ['--from', w.from, '--to', w.to, '--train', '1447', '--dry-run', '--parallel', '1'];
    const r = w.run('deepseek-train.mjs', [...args, '--out', path.join(w.dir, 'out-unset')], { RT_DEEPSEEK_EFFORT: 'medium', RT_CLOSEOUT_REVIEWERS: 'codex,deepseek' });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(w.efforts(), ['medium'], r.stderr);
    const n = w.run('deepseek-train.mjs', [...args, '--out', path.join(w.dir, 'out-named'), '--effort', 'xhigh'], { RT_DEEPSEEK_EFFORT: 'medium', RT_CLOSEOUT_REVIEWERS: 'codex,deepseek' });
    assert.equal(n.status, 0, n.stderr);
    assert.deepEqual(w.efforts(), ['medium', 'xhigh'], n.stderr);
  } finally {
    w.done();
  }
});

test('#1492 C3: a later `NAME=` in one local file unsets the earlier value, last wins', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'settings-1492-'));
  const NONE = { metadata: () => null, gcloud: () => null, gitRemote: () => null };
  const read = (text) => {
    fs.writeFileSync(path.join(dir, 'dispatch.env'), text);
    const found = loadSettings({ env: {}, root: null, localDir: dir, probes: NONE }).resolve('RT_DEEPSEEK_EFFORT');
    return [found?.level, found?.value];
  };
  try {
    assert.deepEqual(read('RT_DEEPSEEK_EFFORT=max\nRT_DEEPSEEK_EFFORT=\n'), ['system', 'high']);
    assert.deepEqual(read('RT_DEEPSEEK_EFFORT=max\nRT_DEEPSEEK_EFFORT=low\n'), ['local', 'low']);
    assert.deepEqual(read('RT_DEEPSEEK_EFFORT=\nRT_DEEPSEEK_EFFORT=low\n'), ['local', 'low']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
