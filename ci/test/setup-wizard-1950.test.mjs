import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { loadSettings, PRODUCT_FILE } from '../../lib/settings.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { main as guard } from '../../train/push-guard.mjs';
import { onMain } from '../../train/setup/steps/60-machine-install.mjs';
import { main as wizard } from '../../train/setup/wizard.mjs';

const PRODUCT = 'RT_APP_DIR=app\nRT_QA_DIR=qa\nRT_FLAG_REGISTRY=app/flags.js\nRT_VERSION_LINE=1.0\n';
const FIRST = 'RT_CAR_REVIEWERS=sonnet\n';
const SECOND = 'RT_CLOSEOUT_REVIEWERS=claude\n';
const STUB = { id: 'deployment', title: 'stand-in', detect: () => ({}), questions: () => [], apply: () => ({ lines: [], status: 0 }) };

function product(t) {
  const box = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rt-1950-')));
  t.after(() => fs.rmSync(box, { recursive: true, force: true }));
  const root = path.join(box, 'checkout');
  const bare = path.join(box, 'origin.git');
  const home = path.join(box, 'home');
  fs.mkdirSync(home);
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')));
  Object.assign(env, {
    HOME: home, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: path.join(box, 'no-config'),
    GIT_AUTHOR_NAME: 'test', GIT_AUTHOR_EMAIL: 'test@example.invalid',
    GIT_COMMITTER_NAME: 'test', GIT_COMMITTER_EMAIL: 'test@example.invalid',
  });
  const run = (file, args) => {
    const r = spawnSync(file, args, { env, encoding: 'utf8' });
    return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
  };
  const gitAt = (cwd, ...args) => {
    const r = run('git', ['-C', cwd, ...args]);
    assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
    return r.stdout.trim();
  };
  const git = (...args) => gitAt(root, ...args);
  gitAt(box, 'init', '-q', '--bare', '-b', 'main', bare);
  gitAt(box, 'init', '-q', '-b', 'main', root);
  fs.writeFileSync(path.join(root, '.gitignore'), 'rational-trains.env\nrational-trains\n');
  fs.writeFileSync(path.join(root, 'rational-trains.env'), 'RT_DEPLOYMENT=example\nRT_REPO_OWNER=example-owner\nRT_REPO_NAME=example-repo\nRT_GCP_PROJECT=none\n');
  fs.writeFileSync(path.join(root, PRODUCT_FILE), PRODUCT);
  git('add', '-A');
  git('commit', '-qm', 'base');
  const remote = 'https://github.com/example-owner/example-repo.git';
  git('config', `url.${bare}.insteadOf`, remote);
  git('remote', 'add', 'origin', remote);
  git('push', '-qu', 'origin', 'main');
  fs.symlinkSync(systemRoot(), path.join(root, 'rational-trains'));
  assert.equal(guard(['--install', '--root', root], { cwd: box, out: () => {}, err: () => {} }), 0);
  const said = [];
  const io = {
    root, home, env: { HOME: home }, dryRun: false, tty: false, run,
    gh: () => '[]', say: (line) => said.push(line), ask: async () => false, prompt: async () => null,
    settings: () => loadSettings({ env: {}, root, localDir: null, repoRoot: root }),
  };
  const execute = (command) => {
    const r = run(command.argv[0], command.argv.slice(1));
    assert.equal(r.status, 0, `${command.id}: ${r.stderr}`);
  };
  const executeGit = (commands) => commands.filter((c) => c.argv[0] !== 'gh').forEach(execute);
  const append = (text) => fs.appendFileSync(path.join(root, PRODUCT_FILE), text);
  return { root, git, io, said, execute, executeGit, append };
}

async function mergeAndReturn(p, method) {
  const head = p.git('rev-parse', 'HEAD');
  let merged = p.git('rev-parse', 'origin/main');
  const commits = method === 'squash' ? [head] : p.git('rev-list', '--reverse', 'origin/main..HEAD').split('\n');
  for (const commit of commits) merged = p.git('commit-tree', `${commit}^{tree}`, '-p', merged, '-m', `${method} of ${commit}`);
  p.git('push', '-q', '--no-verify', 'origin', `${merged}:refs/heads/main`);
  const io = { ...p.io, gh: () => JSON.stringify([{ number: 1, headRefOid: head }]) };
  assert.equal(await wizard(['--yes', 'preflight.checkout,preflight.pull'], { io, steps: [STUB] }), 0, p.said.join('\n'));
  assert.equal(p.git('symbolic-ref', '--short', 'HEAD'), 'main');
  assert.equal(p.git('rev-parse', 'HEAD'), merged, `${method} merge must reach main by fast-forward`);
  assert.equal(fs.readFileSync(path.join(p.root, PRODUCT_FILE), 'utf8'), PRODUCT + FIRST + SECOND);
}

test('[1950-fe2667] a wizard commit and a new edit of the same file offer the main reset and fast-forward after a squash merge', async (t) => {
  const p = product(t);
  const base = p.git('rev-parse', 'origin/main');
  p.append(FIRST);
  p.git('commit', '-qm', 'wizard settings', '--', PRODUCT_FILE);
  const committed = p.git('rev-parse', 'HEAD');
  p.append(SECOND);
  const { commands } = onMain(p.io);
  const reset = commands.findIndex((c) => c.id === 'product-main');
  assert.ok(reset > commands.findIndex((c) => c.id === 'product-commit'), 'the mixed file must still offer product-main after its commit');
  assert.ok(reset < commands.findIndex((c) => c.id === 'product-push'), 'reset main before pushing the facts branch');
  p.executeGit(commands);
  assert.equal(p.git('rev-parse', 'main'), base);
  p.git('merge-base', '--is-ancestor', committed, 'HEAD');
  await mergeAndReturn(p, 'squash');
});

for (const interruptedAfter of ['product-branch', 'product-commit']) {
  for (const method of ['squash', 'rebase']) {
    test(`[1950-fe2667] resume after ${interruptedAfter} preserves main's wizard commits and fast-forwards after ${method}`, async (t) => {
      const p = product(t);
      const base = p.git('rev-parse', 'origin/main');
      p.append(FIRST);
      p.git('commit', '-qm', 'wizard settings', '--', PRODUCT_FILE);
      const committed = p.git('rev-parse', 'HEAD');
      p.append(SECOND);
      const first = onMain(p.io).commands;
      const stop = first.findIndex((c) => c.id === interruptedAfter);
      assert.ok(stop >= 0, `handoff must offer ${interruptedAfter}`);
      first.slice(0, stop + 1).forEach(p.execute);
      const resumed = onMain(p.io).commands;
      const reset = resumed.findIndex((c) => c.id === 'product-main');
      assert.ok(reset >= 0, 'a facts branch must resume the pending product-main reset');
      assert.ok(reset < resumed.findIndex((c) => c.id === 'product-push'));
      if (interruptedAfter === 'product-branch') assert.ok(reset > resumed.findIndex((c) => c.id === 'product-commit'));
      p.executeGit(resumed);
      assert.equal(p.git('rev-parse', 'main'), base);
      p.git('merge-base', '--is-ancestor', committed, 'HEAD');
      await mergeAndReturn(p, method);
    });
  }
}

test('[1950-cd492e] preflight leaves an empty facts branch for the setup steps instead of calling it merged', async (t) => {
  const p = product(t);
  p.append(FIRST);
  p.execute(onMain(p.io).commands.find((c) => c.id === 'product-branch'));
  const branch = p.git('symbolic-ref', '--short', 'HEAD');
  assert.equal(p.git('rev-parse', 'HEAD'), p.git('rev-parse', 'main'));
  assert.equal(await wizard(['--plan', '--quick', '--json'], { io: p.io, steps: [STUB] }), 0, p.said.join('\n'));
  const report = JSON.parse(p.said.at(-1));
  assert.equal(report.preflight, undefined, 'an empty facts branch has never carried a merged change');
  assert.equal(report.steps[0].id, 'deployment');
  assert.equal(p.git('symbolic-ref', '--short', 'HEAD'), branch);
});

for (const committed of [false, true]) {
  test(`[1950-cd492e] retry from main with an existing empty facts branch preserves ${committed ? 'committed' : 'uncommitted'} settings`, (t) => {
    const p = product(t);
    const base = p.git('rev-parse', 'origin/main');
    p.append(FIRST);
    const original = onMain(p.io).commands.find((c) => c.id === 'product-branch');
    p.execute(original);
    const empty = p.git('symbolic-ref', '--short', 'HEAD');
    p.git('switch', '-q', 'main');
    if (committed) p.git('commit', '-qm', 'settings after interrupted setup', '--', PRODUCT_FILE);
    const previous = p.git('rev-parse', 'HEAD');
    const retry = onMain(p.io).commands;
    p.executeGit(retry);
    assert.match(p.git('symbolic-ref', '--short', 'HEAD'), /^rational-trains\/facts-/);
    p.git('merge-base', '--is-ancestor', previous, 'HEAD');
    assert.equal(p.git('rev-parse', 'main'), base);
    assert.equal(fs.readFileSync(path.join(p.root, PRODUCT_FILE), 'utf8'), PRODUCT + FIRST);
    if (committed) {
      assert.notEqual(p.git('symbolic-ref', '--short', 'HEAD'), empty, 'an existing branch whose tip differs from HEAD must stay untouched');
      assert.equal(p.git('rev-parse', empty), base);
    }
  });
}

test('[1950-fe2667] a resumed handoff refuses to reset main when its pending commits include personal work', (t) => {
  const p = product(t);
  p.append(FIRST);
  p.git('commit', '-qm', 'wizard settings', '--', PRODUCT_FILE);
  const first = onMain(p.io).commands;
  p.execute(first.find((c) => c.id === 'product-branch'));
  const facts = p.git('symbolic-ref', '--short', 'HEAD');
  p.git('switch', '-q', 'main');
  fs.writeFileSync(path.join(p.root, 'personal.txt'), 'work outside the wizard\n');
  p.git('add', 'personal.txt');
  p.git('commit', '-qm', 'personal work');
  const main = p.git('rev-parse', 'main');
  p.git('switch', '-q', facts);
  p.append(SECOND);
  const resumed = onMain(p.io);
  assert.ok(!resumed.commands.some((c) => c.id === 'product-main'), 'personal work cannot be displaced from main');
  p.executeGit(resumed.commands);
  assert.equal(p.git('rev-parse', 'main'), main);
  const explanation = resumed.lines.map((l) => l.text).join('\n');
  assert.match(explanation, /main/i);
  assert.match(explanation, /personal|commits|wizard|reach/i);
});
