import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { codeFiles, main, outsideHomes, PAGE, renderPage } from '../../lib/settings-page.mjs';
import { PRODUCT_FILE } from '../../lib/settings.mjs';
import { productRoot, systemPrefix, systemRoot } from '../../lib/system-root.mjs';

const PRODUCT_VALUES = [
  'RT_PRODUCT_LABEL=private-deployment-2088',
  'RT_RUNNER_REPOSITORY=private-registry-2088',
  'RT_TIME_ZONE=Pacific/Honolulu',
  'RT_SUPABASE_TOKEN_FILE=private-token-path-2088',
].join('\n') + '\n';

function sandbox(t, { scanSources = false } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-settings-page-2088-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const files = new Set([
    'settings.defaults.conf',
    'train/systemd/rt-train-watchdog.service',
    'train/systemd/rt-train-watchdog.timer',
    'cloud-reviewer/deploy.sh',
    ...fs.readdirSync(path.join(systemRoot(), 'ci')).filter((f) => /\.(?:ya?ml|json)$/.test(f)).map((f) => `ci/${f}`),
    ...(scanSources ? codeFiles(systemRoot()).map((f) => path.relative(systemRoot(), f)) : []),
  ]);
  for (const file of files) {
    const destination = path.join(root, systemPrefix(), file);
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.copyFileSync(path.join(systemRoot(), file), destination);
  }
  fs.mkdirSync(path.join(root, path.dirname(PAGE)), { recursive: true });
  return root;
}

test('[2088-573e8e] rendering is identical with the product file absent, empty, or populated', async (t) => {
  const root = sandbox(t);
  const product = path.join(root, PRODUCT_FILE);
  fs.writeFileSync(product, '');
  const expected = renderPage({ root });
  for (const [state, contents] of [['absent', null], ['empty', ''], ['populated', PRODUCT_VALUES]]) {
    await t.test(state, () => {
      if (contents === null) fs.rmSync(product, { force: true });
      else fs.writeFileSync(product, contents);
      assert.equal(renderPage({ root }), expected, `the ${state} product file must not affect the page`);
    });
  }
});

test('[2088-2cf9ac] distinctive product values never reach the generated page', (t) => {
  const root = sandbox(t);
  fs.writeFileSync(path.join(root, PRODUCT_FILE), PRODUCT_VALUES);
  const page = renderPage({ root });
  for (const value of ['private-deployment-2088', 'private-registry-2088', 'Pacific/Honolulu', 'private-token-path-2088']) {
    assert.ok(!page.includes(value), `the page leaked the fixture product value ${value}`);
  }
  assert.doesNotMatch(page, /\(project\)/);
  assert.match(page, /\| `RT_PRODUCT_LABEL`[^|]*\|[^|]*\| none \|/);
  assert.match(page, /\| `RT_RUNNER_REPOSITORY` \| env, local, project, system \| `rt-tools` \(system\) \|/);
  assert.match(page, /\| `RT_TIME_ZONE` \| env, local, project, system \| `UTC` \(system\) \|/);
});

test('[2088-2cf9ac] the homes list uses system defaults without a product file override', (t) => {
  const root = sandbox(t);
  const product = path.join(root, PRODUCT_FILE);
  fs.writeFileSync(product, '');
  const expected = outsideHomes(root);
  fs.writeFileSync(product, PRODUCT_VALUES);
  assert.deepEqual(outsideHomes(root), expected);
  fs.rmSync(product);
  assert.deepEqual(outsideHomes(root), expected);
});

test('[2088-2cf9ac] the committed settings page carries no project values', () => {
  assert.doesNotMatch(fs.readFileSync(path.join(productRoot(), PAGE), 'utf8'), /\(project\)/);
});

test('[2088-573e8e] --check accepts a generated page in a tree with no product file', (t) => {
  const root = sandbox(t, { scanSources: true });
  const product = path.join(root, PRODUCT_FILE);
  fs.writeFileSync(product, '');
  fs.writeFileSync(path.join(root, PAGE), renderPage({ root }));
  fs.rmSync(product);
  const out = [];
  const err = [];
  const result = main(['--check'], { root, log: (s) => out.push(s), err: (s) => err.push(s) });
  assert.equal(result, 0, err.join('\n'));
  assert.deepEqual(err, []);
  assert.match(out.join('\n'), /is current, and every name the code reads from the environment is accounted for/);
});
