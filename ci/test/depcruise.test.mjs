import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

import { foldersOf, NOT_FOLLOWED, read, ruleNames, run } from '../static/depcruise.mjs';
import { inApp } from '../../lib/product.mjs';
import { productRoot, systemRoot } from '../../lib/system-root.mjs';
import { notHeld } from './fixtures/product.mjs';

const root = productRoot();
const load = createRequire(import.meta.url);

const scratches = [];
after(() => {
  for (const dir of scratches) fs.rmSync(dir, { recursive: true, force: true });
});

/** the first product's rules, in its config's order, as the core named them until #882. */
const FIRST = ['import-cycle', 'cross-page-import', 'component-in-utils-or-metrics', 'shared-imports-pages', 'domain-imports-ui', 'import-from-test'];
const config = (names) => ({ forbidden: names.map((name) => ({ name, severity: 'error', from: {}, to: {} })) });

const [folder] = foldersOf();
const report = (rules = FIRST, dependencies = [{ module: './b', resolved: `${folder}/b.js`, couldNotResolve: false, rules: [] }], violations = []) => ({
  modules: [
    { source: `${folder}/a.js`, dependencies },
    { source: `${folder}/b.js`, dependencies: [] },
  ],
  summary: {
    violations,
    totalCruised: 2,
    optionsUsed: { parser: 'tsc' },
    environment: { transpilersFound: [{ name: 'typescript', available: true }] },
    ruleSetUsed: config(rules),
  },
});
const counts = (result) => result.findings.reduce((n, f) => ({ ...n, [f.rule]: (n[f.rule] ?? 0) + (f.count ?? 1) }), {});

// protects: the first product's config reads as the six rules the core named before #882, in order
test("the first product's config reads as its six rules", () => {
  assert.deepEqual(ruleNames(config(FIRST)), FIRST);
});

test("the first product's real config is still those six (#1332)", { skip: notHeld('pnpm-lock.yaml', inApp('.dependency-cruiser.cjs')) }, () => {
  assert.deepEqual(ruleNames(load(path.join(root, inApp('.dependency-cruiser.cjs')))), FIRST);
});

// protects: the factory's own config holds its scope to cycles and test imports, and the parser the adapter demands
test("the factory's root config: import-cycle and import-from-test, read by TypeScript's parser", { skip: fs.existsSync(path.join(systemRoot(), '.dependency-cruiser.cjs')) ? false : 'no root config here' }, () => {
  const own = load(path.join(systemRoot(), '.dependency-cruiser.cjs'));
  assert.deepEqual(ruleNames(own), ['import-cycle', 'import-from-test']);
  assert.equal(own.options.parser, 'tsc');
});

test('a config with no rule, or a nameless one, is refused', () => {
  for (const bad of [{}, { forbidden: [] }, null]) assert.throws(() => ruleNames(bad, 'x.cjs'), /^Error: x\.cjs names no rule in its forbidden list$/);
  assert.throws(() => ruleNames({ forbidden: [{ name: 'a' }, { severity: 'error' }] }, 'x.cjs'), /rule 2 of the forbidden list in x\.cjs has no name/);
});

test('every applied rule has a row, 0 when it found nothing, and so has import-not-followed', () => {
  const result = read(report(), { rules: FIRST });
  assert.deepEqual(counts(result), Object.fromEntries([...FIRST, NOT_FOLLOWED].map((rule) => [rule, 0])));
  assert.deepEqual(result.metrics, { modules: 2, imports: 1, unresolved: 0 });
});

// protects: a rule added to the config counts with no change to the core
test('a rule the config adds is counted', () => {
  const added = [...FIRST, 'lib-imports-train'];
  const finding = [{ module: './b', resolved: `${folder}/b.js`, couldNotResolve: false, rules: [{ name: 'lib-imports-train', severity: 'warn' }] }];
  const violations = [{ type: 'dependency', rule: { name: 'lib-imports-train' }, from: `${folder}/a.js`, to: `${folder}/b.js` }];
  const result = read(report(added, finding, violations), { rules: added });
  assert.equal(counts(result)['lib-imports-train'], 1);
  assert.deepEqual(result.findings.filter((f) => f.count === undefined).map((f) => [f.rule, f.severity]), [['lib-imports-train', 'warning']]);
});

for (const lost of FIRST) {
  test(`a report whose config lacks ${lost} is refused, not read as 0 of it`, () => {
    assert.throws(
      () => read(report(FIRST.filter((rule) => rule !== lost)), { rules: FIRST }),
      new RegExp(`^Error: depcruise ran without the rule ${lost}: check `),
    );
  });
}

test('a config that lost several rules names them all', () => {
  assert.throws(
    () => read(report(['import-cycle', 'cross-page-import', 'component-in-utils-or-metrics', 'import-from-test']), { rules: FIRST }),
    /depcruise ran without the rules shared-imports-pages, domain-imports-ui: check /,
  );
});

test('a renamed rule is a lost one', () => {
  assert.throws(
    () => read(report(FIRST.map((rule) => (rule === 'domain-imports-ui' ? 'domain-imports-screen' : rule))), { rules: FIRST }),
    /depcruise ran without the rule domain-imports-ui: /,
  );
});

// protects: a rule taken out of the config while the baseline holds it is said, never read as 0 and lowered
test('a rule the baseline holds and the config no longer names is refused', () => {
  const left = FIRST.filter((rule) => rule !== 'cross-page-import');
  assert.throws(
    () => read(report(left), { rules: left, held: ['cross-page-import', 'import-cycle'] }),
    /^Error: depcruise's baseline holds the rule cross-page-import, which \S+ no longer names: /,
  );
  assert.doesNotThrow(() => read(report(left), { rules: left, held: [NOT_FOLLOWED, 'import-cycle'] }), 'import-not-followed is the adapter\'s own');
});

// protects: a baseline holding an allowed list's or a required rule's count is read, not refused as a lost rule (#973 L3)
test("the allowed list's not-in-allowed and a required rule are applied rules, each with its row", () => {
  const withMore = (r) => ({ ...r, summary: { ...r.summary, ruleSetUsed: { ...r.summary.ruleSetUsed, allowed: [{ from: {}, to: {} }], allowedSeverity: 'warn', required: [{ name: 'needs-index', severity: 'error', module: {}, to: {} }] } } });
  const result = read(withMore(report()), { rules: FIRST, held: ['not-in-allowed', 'needs-index'] });
  assert.deepEqual(counts(result), Object.fromEntries([...FIRST, 'needs-index', 'not-in-allowed', NOT_FOLLOWED].map((rule) => [rule, 0])));
  assert.equal(result.findings.find((f) => f.rule === 'not-in-allowed').severity, 'warning');
  assert.throws(() => read(report(), { rules: FIRST, held: ['not-in-allowed'] }), /baseline holds the rule not-in-allowed, which \S+ no longer names/);
});

// protects: a bare import naming another source folder that does not resolve stops the cruise, never counted external (#973 C1)
test('an unresolved bare import of another source folder is refused', () => {
  const two = {
    ...report(),
    modules: [
      { source: 'lib/a.mjs', dependencies: [{ module: 'train/b', resolved: 'train/b', couldNotResolve: true, rules: [] }] },
      { source: 'train/b.mjs', dependencies: [] },
    ],
  };
  assert.throws(() => read(two, { rules: FIRST, folders: ['lib', 'train'] }), /could not follow 1 import of the app's own files \(the first: lib\/a\.mjs imports train\/b\)/);
});

test('run() reads the rules from the config it starts the tool with', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'depcruise-test-'));
  scratches.push(tmp);
  const at = path.join(tmp, inApp('.dependency-cruiser.cjs'));
  fs.mkdirSync(path.dirname(at), { recursive: true });
  fs.writeFileSync(at, `module.exports = ${JSON.stringify(config(FIRST))};\n`);
  const ctx = (rules) => ({
    root: tmp,
    tmp,
    npmVersion: () => '0.0.0',
    appBin: (name) => name,
    exec: async (cmd, args) => {
      fs.writeFileSync(args[args.indexOf('--output-to') + 1], JSON.stringify(report(rules)));
      return { code: 0, signal: null, stdout: '', stderr: '' };
    },
  });
  assert.deepEqual(Object.keys(counts(await run(ctx(FIRST)))), [...FIRST, NOT_FOLLOWED]);
  await assert.rejects(run(ctx(FIRST.filter((rule) => rule !== 'shared-imports-pages'))), /depcruise ran without the rule shared-imports-pages: /);
});
