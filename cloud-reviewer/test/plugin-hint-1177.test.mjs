import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { systemRoot } from '../../lib/system-root.mjs';
import { HINT } from '../../hooks/rt-setup-hint.mjs';
import { register } from '../../hooks/trains-status.mjs';

function session(exists, store = new Map(), run = async () => ({ exitCode: 1, stdout: '', stderr: '' })) {
  const hooks = {};
  const logged = [];
  register((event, hook) => {
    hooks[event] = hook;
  });
  const $ = {
    plugin: { root: '/plugin' },
    process: { run },
    clock: { every: () => ({ cancel() {} }) },
    fs: { exists: async (p) => exists(p) },
    store: { get: async (k) => store.get(k), set: async (k, v) => void store.set(k, v) },
    ui: { log: (text) => logged.push(text), status() {} },
  };
  const start = async (e) => {
    const started = await hooks['session.start']($, e, async () => ({ cwd: e.cwd }));
    await new Promise((r) => setImmediate(r));
    return started;
  };
  return { hooks, logged, start, store };
}

const files = (...paths) => (p) => paths.includes(p);

// protects: #1177 a repository with no Rational Trains yet hears the next step once, from any folder in it, and the session starts as before.
test('#1177 the hint names the next step once per repository', async () => {
  assert.match(HINT, /install Rational Trains here/);
  assert.match(HINT, /\/rational-trains:rt-setup/);

  const s = session(files('/work/shop/.git'));
  assert.deepEqual(Object.keys(s.hooks), ['command.run', 'ui.render', 'ui.close', 'session.start']);
  assert.deepEqual(await s.start({ cwd: '/work/shop/src/app', isInteractive: true }), { cwd: '/work/shop/src/app' });
  assert.deepEqual(s.logged, [HINT]);

  const again = session(files('/work/shop/.git'), s.store);
  await again.start({ cwd: '/work/shop', isInteractive: true });
  assert.deepEqual(again.logged, []);

  const other = session(files('/work/blog/.git'), s.store);
  await other.start({ cwd: '/work/blog', isInteractive: true });
  assert.deepEqual(other.logged, [HINT]);
});

// protects: #1177 silence in an installed product, the system's own repository, outside a repository, without a person, and on a failure.
test('#1177 the hint stays silent where it has nothing to say', async () => {
  for (const mark of ['rational-trains', 'rational-trains.env', 'train/setup/wizard.mjs']) {
    const s = session(files('/work/shop/.git', `/work/shop/${mark}`));
    await s.start({ cwd: '/work/shop', isInteractive: true });
    assert.deepEqual(s.logged, [], mark);
  }
  const own = session((p) => fs.existsSync(p));
  await own.start({ cwd: path.join(systemRoot(), 'hooks'), isInteractive: true });
  assert.deepEqual(own.logged, []);

  const loose = session(files());
  await loose.start({ cwd: '/tmp/notes', isInteractive: true });
  assert.deepEqual(loose.logged, []);

  const headless = session(files('/work/shop/.git'));
  await headless.start({ cwd: '/work/shop', isInteractive: false });
  assert.deepEqual(headless.logged, []);

  const broken = session(() => {
    throw new Error('no file system here');
  });
  assert.deepEqual(await broken.start({ cwd: '/work/shop', isInteractive: true }), { cwd: '/work/shop' });
  assert.deepEqual(broken.logged, []);
});

// protects: [1816-f65965] L1: a linked worktree of a repository already told hears the hint no second time
test('[1816-f65965] the hint is once per repository across its worktrees, keyed on the common git dir', async () => {
  const common = async (argv) => ({ exitCode: 0, stdout: argv.includes('--git-common-dir') ? '/work/shop/.git\n' : '', stderr: '' });
  const main = session(files('/work/shop/.git'), new Map(), common);
  await main.start({ cwd: '/work/shop', isInteractive: true });
  assert.deepEqual(main.logged, [HINT]);
  const linked = session(files('/work/shop-wt-7/.git'), main.store, common);
  await linked.start({ cwd: '/work/shop-wt-7/src', isInteractive: true });
  assert.deepEqual(linked.logged, []);
  assert.deepEqual([...main.store.keys()], ['rt-setup-hint:/work/shop/.git']);
});
