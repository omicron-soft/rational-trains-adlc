import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { loadFacts, OLD_PRODUCT_LABEL, productLabel } from '../../lib/product.mjs';
import { ConfigError, ENV_FILE, loadSettings, PRODUCT_FILE } from '../../lib/settings.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { LABEL_BRIDGE, MIGRATIONS } from '../../lib/update-migrations.mjs';
import { labelVerdict } from '../../train/deployment.mjs';
import { migrateSettings } from '../../train/update-migrate.mjs';

const NO_PROBES = { metadata: () => null, gcloud: () => null, gitRemote: () => null };
const BEFORE = '0.7.20';
const MACHINE = ['RT_REPO_OWNER=example-owner', 'RT_REPO_NAME=example-repo', 'RT_GCP_PROJECT=none'];

/** A checkout with its product file (null: none) and rational-trains.env, and a home. @param {{ product?: string | null, local?: string[] }} [o] */
function standIn({ product = 'RT_APP_DIR=.\n', local = [] } = {}) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'product-label-796-')));
  const root = path.join(dir, 'checkout');
  const home = path.join(dir, 'home');
  fs.mkdirSync(path.join(root, '.git'), { recursive: true });
  fs.mkdirSync(home);
  if (product != null) fs.writeFileSync(path.join(root, PRODUCT_FILE), product);
  fs.writeFileSync(path.join(root, ENV_FILE), [...MACHINE, ...local, ''].join('\n'));
  const conf = () => (fs.existsSync(path.join(root, PRODUCT_FILE)) ? fs.readFileSync(path.join(root, PRODUCT_FILE), 'utf8') : null);
  /** @param {Record<string, string>} [env] */
  const settings = (env = {}) => loadSettings({ env, root, repoRoot: root, localDir: null, probes: NO_PROBES });
  /** @param {Record<string, string>} [env] @param {string} [from] @param {string} [to] */
  const update = (env = {}, from = BEFORE, to = LABEL_BRIDGE) => migrateSettings({ root, from, to, env: { HOME: home, ...env } });
  return { dir, root, conf, settings, update };
}

/** @param {{ dir: string }[]} made */
const clean = (...made) => made.forEach((m) => fs.rmSync(m.dir, { recursive: true, force: true }));

// protects: an update across the bridge relabelling a product that ran on the core's fallback
test('#796 the update writes the label read until now where the file leaves it unset, and touches nothing else', () => {
  assert.ok(MIGRATIONS.some((m) => m.version === LABEL_BRIDGE), 'the bridge is a migration');
  const unset = standIn();
  const custom = standIn({ product: 'RT_APP_DIR=.\nRT_PRODUCT_LABEL=shop\n' });
  const none = standIn({ product: null });
  const skipped = standIn();
  try {
    assert.deepEqual(unset.update().files, [PRODUCT_FILE]);
    assert.equal(unset.conf(), `RT_APP_DIR=.\nRT_PRODUCT_LABEL=${OLD_PRODUCT_LABEL}\n`);
    assert.equal(unset.settings().atLevel('productLabel', 'project'), OLD_PRODUCT_LABEL);
    assert.deepEqual(unset.update().files, [], 'a repeat: nothing to change');
    assert.deepEqual(unset.update({}, LABEL_BRIDGE, '0.7.22').files, [], 'an update past the bridge writes nothing');

    assert.deepEqual(custom.update().files, [], 'an explicit label is never touched');
    assert.equal(custom.conf(), 'RT_APP_DIR=.\nRT_PRODUCT_LABEL=shop\n');

    assert.deepEqual(none.update().files, [PRODUCT_FILE], 'no product file: one is written');
    assert.equal(none.conf(), `RT_PRODUCT_LABEL=${OLD_PRODUCT_LABEL}\n`);

    assert.deepEqual(skipped.update({}, '0.7.19', '0.7.23').files, [PRODUCT_FILE], 'a release skipped over still crosses the bridge');
    assert.equal(skipped.settings().get('productLabel'), OLD_PRODUCT_LABEL);
  } finally {
    clean(unset, custom, none, skipped);
  }
});

// protects: a label set only in the environment lost once the override goes
test('#796 a label from the environment is the one written, and outlives the override', () => {
  const s = standIn();
  try {
    s.update({ RT_PRODUCT_LABEL: 'shop' });
    assert.match(String(s.conf()), /^RT_PRODUCT_LABEL=shop$/m);
    assert.equal(productLabel(loadFacts({ env: {}, settings: s.settings() }).get), 'shop', 'the override removed: the same label');
  } finally {
    clean(s);
  }
});

// protects: an update moving a deployment to another label because RT_PRODUCT_FACTS=off hid the one it had set
test('#796 a set label RT_PRODUCT_FACTS=off hid: the update is refused before anything is written, naming both', () => {
  for (const [how, local, env] of [
    ['the environment', [], { RT_PRODUCT_FACTS: 'off' }],
    [ENV_FILE, ['RT_PRODUCT_FACTS=off'], {}],
  ]) {
    const s = standIn({ product: 'RT_APP_DIR=.\nRT_PRODUCT_LABEL=shop\n', local });
    try {
      assert.throws(
        () => s.update(env),
        (e) => e instanceof ConfigError && e.variable === 'RT_PRODUCT_LABEL' && e.message.includes(`from ${OLD_PRODUCT_LABEL} (RT_PRODUCT_FACTS=off in `) && e.message.includes(`to shop (RT_PRODUCT_LABEL in ${PRODUCT_FILE}, line 2)`) && /Make them agree/.test(e.message),
        how,
      );
      assert.equal(s.conf(), 'RT_APP_DIR=.\nRT_PRODUCT_LABEL=shop\n', `${how}: untouched`);
      assert.deepEqual(s.update({ ...env, RT_PRODUCT_FACTS: 'on' }).files, [], `${how}: the switch on, the same label either side`);
      assert.deepEqual(s.update(env, LABEL_BRIDGE, '0.7.22').files, [], `${how}: a copy past the bridge already read it`);
      assert.deepEqual(s.update(env, '0.7.19', BEFORE).files, [], `${how}: an update short of the bridge still hides it either side`);
    } finally {
      clean(s);
    }
  }
  const env = standIn({ product: 'RT_APP_DIR=.\n' });
  const unset = standIn({ local: ['RT_PRODUCT_FACTS=off'] });
  try {
    assert.throws(() => env.update({ RT_PRODUCT_FACTS: 'off', RT_PRODUCT_LABEL: 'shop' }), /would change from .* to shop \(RT_PRODUCT_LABEL in the environment\)/);
    assert.deepEqual(unset.update().files, [PRODUCT_FILE], 'off and unset: the fallback it read is written');
    assert.equal(unset.settings().atLevel('productLabel', 'project'), OLD_PRODUCT_LABEL);
    assert.throws(() => env.update({ RT_PRODUCT_LABEL: 'P1' }), /RT_PRODUCT_LABEL="P1", from RT_PRODUCT_LABEL in the environment, is no side label/);
  } finally {
    clean(env, unset);
  }
});

// protects: the refusal lost on its way out of the update's child
test("#796 the child's JSON line carries the refusal", () => {
  const s = standIn({ product: 'RT_APP_DIR=.\nRT_PRODUCT_LABEL=shop\n', local: ['RT_PRODUCT_FACTS=off'] });
  try {
    const r = spawnSync(process.execPath, [path.join(systemRoot(), 'train/update-migrate.mjs'), '--settings', '--root', s.root, '--from', BEFORE, '--to', LABEL_BRIDGE], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: path.join(s.dir, 'home') } });
    assert.equal(r.status, 1, r.stderr);
    const out = JSON.parse(r.stdout.trim().split('\n').at(-1) ?? '');
    assert.equal(out.ok, false);
    assert.match(out.why, /the product's label would change from .* to shop/);
  } finally {
    clean(s);
  }
});

// protects: RT_PRODUCT_FACTS=off moving every train to the fallback label
test('#796 the label reads the same under RT_PRODUCT_FACTS=off; the other facts still go', () => {
  const s = standIn({ product: 'RT_APP_DIR=.\nRT_PRODUCT_LABEL=shop\nRT_TEST_COMMAND=test\n' });
  try {
    for (const env of [{}, { RT_PRODUCT_FACTS: 'off' }]) {
      const facts = loadFacts({ env, settings: s.settings(env) });
      assert.equal(productLabel(facts.get), 'shop', JSON.stringify(env));
      assert.equal(facts.get('testCommand'), facts.on ? 'test' : null);
    }
  } finally {
    clean(s);
  }
});

// protects: a deployment reaching 0.8.0 with no label written, its issues then unfound
test('#796 the deployment check warns of an unset label with the exact line to add, the value now in effect', () => {
  const unset = standIn();
  const set = standIn({ product: 'RT_APP_DIR=.\nRT_PRODUCT_LABEL=shop\n' });
  try {
    const verdict = (s, env = {}) => labelVerdict(s.settings(env), productLabel(loadFacts({ env, settings: s.settings(env) }).get));
    const fallback = verdict(unset);
    assert.equal(fallback.warn, true);
    assert.match(String(fallback.note), new RegExp(`^not in ${PRODUCT_FILE}: ${OLD_PRODUCT_LABEL} is read from the core's fallback, .*#545\\); add the line RT_PRODUCT_LABEL=${OLD_PRODUCT_LABEL}$`));
    assert.match(String(verdict(unset, { RT_PRODUCT_LABEL: 'blog' }).note), /blog is read from RT_PRODUCT_LABEL in the environment, .*add the line RT_PRODUCT_LABEL=blog$/);
    assert.deepEqual(verdict(set), { ok: true, note: 'shop' });
  } finally {
    clean(unset, set);
  }
});
