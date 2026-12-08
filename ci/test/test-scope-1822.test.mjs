// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { ConfigError, loadSettings, PRODUCT_FILE, REGISTRY, SYSTEM_FILE, testGlobList, TEST_SCOPES } from '../../lib/settings.mjs';
import { testTiers } from '../../lib/product.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BLANK = path.join(HERE, 'fixtures', 'blank-product');
const NO_PROBES = { metadata: () => null, gcloud: () => null, gitRemote: () => null };
const SYSTEM_TRIGGERS = ['package.json', 'pnpm-lock.yaml', 'package-lock.json', 'yarn.lock', 'npm-shrinkwrap.json', '.env*', 'pnpm-workspace.yaml', '.npmrc', '.pnpmfile.cjs', '*.config.*', 'tsconfig*.json', 'jsconfig*.json', 'cloud-test.sh', 'run-tests.sh', 'test-runner.Dockerfile', 'cloudbuild-tests.yaml', 'select-tests.mjs', 'run-scope.mjs', 'covering-tests.mjs'];

/**
 * The blank product (#1926) copied into a scratch folder, `lines` added to its product file, read as a run would.
 * @param {import('node:test').TestContext} t @param {string} [lines] @param {Record<string, string>} [env]
 */
function blank(t, lines = '', env = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-1822-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.cpSync(BLANK, dir, { recursive: true });
  fs.appendFileSync(path.join(dir, PRODUCT_FILE), `\n${lines}\n`);
  return loadSettings({ env, root: null, repoRoot: dir, localDir: null, probes: NO_PROBES });
}

test('#1822 the three keys are registered at their levels, with their words and readers', () => {
  const byVariable = new Map(REGISTRY.map((e) => [e.variable, e]));
  const levels = { RT_TEST_SCOPE: ['local', 'project', 'system'], RT_TEST_ALWAYS: ['project'], RT_TEST_FULL_TRIGGERS: ['project', 'system'] };
  for (const [variable, want] of Object.entries(levels)) {
    const e = byVariable.get(variable);
    assert.ok(e, `${variable} is registered`);
    assert.deepEqual(e.levels, want, `${variable}'s levels`);
    assert.ok(e.what.length > 40, `${variable} says what it is`);
    assert.deepEqual(e.readers, ['rational-trains/lib/product.mjs'], `${variable}'s reader`);
    assert.ok(!e.productFact, `${variable} is not a fact the switch nulls: the scope's rule reads the switch itself`);
  }
  assert.deepEqual(TEST_SCOPES, ['affected', 'full']);
});

test('#1822 an unknown scope or a glob the reader could not match is refused, naming the line', (t) => {
  for (const ok of ['src/test/doctrine/**', 'vite.config.mjs src/test/setup.js', '**/__mocks__/** **/*.generated.*', '.env*', 'a?b/c*d']) {
    assert.deepEqual(testGlobList(ok), ok.split(' '), ok);
  }
  for (const bad of ['', ' ', 'a  b', 'a a', '/abs', 'a/../b', './a', 'a/', 'a**b', 'a b;c', '$HOME', 'a,b{c}', null, 7, Array.from({ length: 65 }, (_, i) => `f${i}`).join(' ')]) {
    assert.equal(testGlobList(bad), null, JSON.stringify(bad));
  }
  const refused = [
    ['RT_TEST_SCOPE=some', /RT_TEST_SCOPE\) is not a scope \(affected, full\)/],
    ['RT_TEST_ALWAYS=../outside/**', /RT_TEST_ALWAYS\) is not globs/],
    ['RT_TEST_FULL_TRIGGERS=/etc/passwd', /RT_TEST_FULL_TRIGGERS\) is not globs/],
  ];
  for (const [line, message] of refused) {
    assert.throws(
      () => blank(t, line).get('testScope'),
      (error) => error instanceof ConfigError && message.test(error.message) && error.message.includes(`${PRODUCT_FILE}, line `),
      line,
    );
  }
  assert.throws(() => testTiers({ settings: blank(t, '', { RT_TEST_SCOPE: 'everything' }) }), /RT_TEST_SCOPE in the environment/);
});

test('#1835 the system level says affected, and the default triggers', (t) => {
  const defaults = fs.readFileSync(SYSTEM_FILE, 'utf8');
  assert.match(defaults, /^RT_TEST_SCOPE=affected$/m);
  assert.doesNotMatch(defaults, /^RT_TEST_ALWAYS=/m, 'the always-run tests are the product’s alone');
  const committed = blank(t);
  assert.deepEqual([committed.resolve('testScope')?.level, committed.get('testScope')], ['system', 'affected']);
  const tiers = testTiers({ settings: committed });
  assert.equal(tiers.scope, 'affected');
  assert.match(tiers.reason, /RT_TEST_SCOPE in .*settings\.defaults\.conf/);
  assert.deepEqual(tiers.triggers.slice(0, SYSTEM_TRIGGERS.length), SYSTEM_TRIGGERS);
});

test('#1822 a product that cannot select resolves to full, whatever the setting says', (t) => {
  const affected = { RT_TEST_SCOPE: 'affected' };
  const none = testTiers({ settings: blank(t, 'RT_TEST_REPORT=none', affected) });
  assert.deepEqual([none.scope, none.reason], ['full', 'RT_TEST_REPORT=none: the product cannot select its tests']);
  assert.equal(testTiers({ settings: blank(t, 'RT_TEST_SCOPE=affected\nRT_TEST_REPORT=none') }).scope, 'full', 'its own file says affected');
  assert.equal(testTiers({ settings: blank(t, 'RT_TEST_COMMAND=none\nRT_TEST_REPORT=vitest-json', affected) }).scope, 'full');
  const off = testTiers({ settings: blank(t, 'RT_TEST_REPORT=vitest-json', { ...affected, RT_PRODUCT_FACTS: 'off' }) });
  assert.deepEqual([off.scope, off.reason], ['full', 'RT_PRODUCT_FACTS=off: the product cannot select its tests']);
  const vitest = testTiers({ settings: blank(t, 'RT_TEST_REPORT=vitest-json', affected) });
  assert.deepEqual([vitest.scope, vitest.reason], ['affected', 'RT_TEST_SCOPE in the environment']);
  const unset = testTiers({ settings: blank(t, 'RT_TEST_SCOPE=affected') });
  assert.equal(unset.scope, 'affected', 'RT_TEST_REPORT unset reads Vitest’s report (#1547), so it can select');
});

// protects: a cmd: suite the setup wizard wrote with RT_TEST_REPORT=none run full, though run-scope.mjs hands it the selection (#1291, #458)
test('[1824-0cbcc3] L12: a cmd: suite with RT_TEST_REPORT=none takes the affected scope; a script with it and RT_TEST_COMMAND=none stay full', (t) => {
  const affected = { RT_TEST_SCOPE: 'affected' };
  const own = testTiers({ settings: blank(t, 'RT_TEST_COMMAND=cmd:pytest -q\nRT_TEST_REPORT=none', affected) });
  assert.deepEqual([own.scope, own.reason], ['affected', 'RT_TEST_SCOPE in the environment']);
  assert.equal(testTiers({ settings: blank(t, 'RT_TEST_COMMAND=test\nRT_TEST_REPORT=none', affected) }).scope, 'full');
  assert.equal(testTiers({ settings: blank(t, 'RT_TEST_COMMAND=none\nRT_TEST_REPORT=none', affected) }).scope, 'full');
  assert.match(REGISTRY.find((e) => e.variable === 'RT_TEST_SCOPE')?.what ?? '', /\(RT_TEST_COMMAND none, RT_TEST_REPORT none but for a cmd: suite, or RT_PRODUCT_FACTS=off\)$/);
});

test("#1822 the product's triggers add to the system's, and its always-run tests are its own", (t) => {
  const bare = testTiers({ settings: blank(t) });
  assert.deepEqual([bare.always, bare.triggers], [[], SYSTEM_TRIGGERS]);
  const given = testTiers({ settings: blank(t, 'RT_TEST_ALWAYS=src/test/doctrine/**\nRT_TEST_FULL_TRIGGERS=vite.config.mjs package.json **/__mocks__/**') });
  assert.deepEqual(given.always, ['src/test/doctrine/**']);
  assert.deepEqual(given.triggers, [...SYSTEM_TRIGGERS, 'vite.config.mjs', '**/__mocks__/**'], 'each once, the system’s first');
});
