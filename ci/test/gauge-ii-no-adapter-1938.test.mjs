import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { installNamesOf, installOpen, selection } from '../../lib/seams/product-adapter.mjs';
import { ConfigError, loadSettings, PRODUCT_FILE } from '../../lib/settings.mjs';
import { installVerdict } from '../../train/deployment.mjs';
import { productFiles } from '../../train/setup/bootstrap.mjs';
import { questions, step } from '../../train/setup/steps/40-product.mjs';
import { main as wizard } from '../../train/setup/wizard.mjs';
import { managerOf } from '../runner-tag.mjs';

const SYSTEM = fileURLToPath(new URL('../..', import.meta.url));
const FIXTURE = path.join(SYSTEM, 'ci/test/fixtures/gauge-i/product');
const JS_WORDS = /\b(?:pnpm|npm|npx)\b|pnpm-lock\.yaml|package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|RT_INSTALL_FILTERS/;

function shop(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-gauge-ii-1938-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.cpSync(FIXTURE, dir, { recursive: true });
  fs.rmSync(path.join(dir, PRODUCT_FILE));
  for (const rel of ['VERSION', 'CHANGELOG.md']) fs.writeFileSync(path.join(dir, rel), productFiles(dir).add[rel]);
  assert.equal(fs.existsSync(path.join(dir, 'package.json')), false);
  assert.deepEqual(selection(dir, null), { adapter: null, value: null });
  return dir;
}

function ioFor(root) {
  return {
    root,
    home: root,
    env: {},
    dryRun: false,
    tty: false,
    say: () => {},
    ask: async () => false,
    run: () => ({ status: 0, stdout: '', stderr: '' }),
    gh: () => assert.fail('product setup must not ask GitHub'),
    settings: () => loadSettings({ env: {}, root: null, localDir: null, repoRoot: root }),
  };
}

function asksProductInstall(text) {
  assert.doesNotMatch(text, JS_WORDS);
  assert.match(text, /no product adapter/i);
  assert.match(text, /RT_INSTALL_COMMAND/);
  assert.match(text, /\bnone\b/);
}

test('[1938-ca9a0f] the fresh Python shop quick plan names no JavaScript manager, lockfile or install filters', async (t) => {
  const root = shop(t);
  const said = [];
  const io = { ...ioFor(root), say: (line) => said.push(line) };
  const status = await wizard(['--root', root, '--only', 'product', '--plan', '--json', '--quick'], { io, steps: [step] });
  assert.equal(status, 0, said.join('\n'));
  const plan = JSON.parse(said.join('\n'));
  const product = plan.steps.find((s) => s.id === 'product');
  assert.ok(product, said.join('\n'));
  assert.equal(product.facts.adapter, null);
  const install = product.questions.find((q) => q.name === 'product.RT_INSTALL_COMMAND');
  assert.ok(install, 'the quick plan must ask for the product install command');
  assert.match(install.text, /command that installs your product's dependencies, or none/);
  assert.doesNotMatch(JSON.stringify(product), JS_WORDS);
});

test('[1938-4e418c] the no-adapter install fact and question explain the missing product adapter', (t) => {
  const root = shop(t);
  const facts = step.detect(ioFor(root));
  assert.doesNotMatch(installNamesOf(selection(root, null)), JS_WORDS);
  assert.doesNotMatch(String(facts.installNames), JS_WORDS);
  const install = questions(facts).find((q) => q.id === 'RT_INSTALL_COMMAND');
  assert.ok(install);
  assert.doesNotMatch(install.why, JS_WORDS);
  assert.match(install.why, /no product adapter/i);
});

test('[1938-4e418c] product setup left without an install command explains the missing adapter', (t) => {
  const root = shop(t);
  const io = ioFor(root);
  const result = step.apply(step.detect(io), {}, io);
  assert.equal(result.status, 1, JSON.stringify(result));
  const open = result.lines.find((line) => line.mark === '❌' && /how it installs|RT_INSTALL_COMMAND/.test(line.text));
  assert.ok(open, JSON.stringify(result.lines));
  assert.doesNotMatch(open.text, JS_WORDS);
  assert.match(open.text, /no product adapter/i);
  assert.match(open.text, /command/);
  assert.match(open.text, /\bnone\b/);
});

test('[1938-4e418c] the deployment install note asks for the product command without a JavaScript lockfile', (t) => {
  const root = shop(t);
  const verdict = installVerdict(root, null);
  assert.equal(verdict.ok, false);
  asksProductInstall(verdict.note);
  assert.match(verdict.note, /wizard\.mjs --only product asks it$/);
  assert.deepEqual(installVerdict(root, 'none'), { ok: true, note: 'none: the product installs nothing' });
});

test('[1938-4e418c] the runner refuses an unknown install and asks for the product install command', (t) => {
  const root = shop(t);
  assert.throws(() => managerOf(root, null, null), (error) => {
    assert.ok(error instanceof ConfigError);
    asksProductInstall(error.message);
    assert.equal(error.message, installOpen(selection(root, null)));
    return true;
  });
});

test('[1938-7c9f66] explicit adapter none and a declared JavaScript adapter keep their existing explanations', () => {
  const setInstall = `Set RT_INSTALL_COMMAND in ${PRODUCT_FILE} (or none: the product installs nothing)`;
  assert.equal(installOpen({ adapter: null, value: 'none' }), `RT_PRODUCT_ADAPTER is none: no lockfile installs the product's dependencies. ${setInstall}`);
  const declared = selection(SYSTEM, 'js', () => false);
  assert.equal(installNamesOf(declared), 'pnpm-lock.yaml or package-lock.json');
  assert.equal(installOpen(declared), `the repository's root has neither pnpm-lock.yaml nor package-lock.json: the runner's image installs the product's dependencies by its lockfile. ${setInstall}`);
  assert.throws(() => selection(SYSTEM, 'missing-gauge-ii-adapter.json'), ConfigError);
});
