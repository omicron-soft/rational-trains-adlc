import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

import { COUNTED_RULE, configFile, countedOf, densityMetrics } from '../static/eslint.mjs';
import { loadSettings } from '../../lib/settings.mjs';
import { productRoot, systemPrefix } from '../../lib/system-root.mjs';

const root = productRoot();
const ownRoot = systemPrefix() === '' ? false : 'only where the system is the repository';
const eslintAt = () => createRequire(path.join(root, 'package.json'))('eslint');
const MEASURED = {
  'sonarjs/cognitive-complexity': [1, 15],
  complexity: [1, 20],
  'sonarjs/no-identical-functions': [1, 3],
  'sonarjs/no-duplicated-branches': [1],
  'sonarjs/no-all-duplicated-branches': [1],
  'sonarjs/no-collapsible-if': [1],
  'sonarjs/no-redundant-jump': [1],
  'sonarjs/prefer-immediate-return': [1],
  'sonarjs/no-commented-code': [1],
  'max-params': [1, 4],
  'no-restricted-syntax': [1, 'ClassDeclaration', 'ClassExpression', 'ThisExpression'],
};

/** The rules a config turns on for a file, each as its level and options. @param {string | undefined} config @param {string} file */
async function rulesOn(config, file) {
  const { ESLint } = eslintAt();
  const { rules } = await new ESLint({ cwd: root, overrideConfigFile: config }).calculateConfigForFile(path.join(root, file));
  return Object.fromEntries(Object.entries(rules).filter(([, entry]) => entry[0] !== 0));
}

// protects: unset keeps ESLint's own lookup, so a product that names no config lints as before
test('RT_ESLINT_CONFIG: unset is ESLint\'s own lookup, set is the file under the app', () => {
  assert.equal(configFile('/app', () => null), undefined);
  assert.equal(configFile('/app', (key) => (key === 'eslintConfig' ? 'lint/eslint.mjs' : null)), '/app/lint/eslint.mjs');
  assert.throws(() => loadSettings({ env: { RT_ESLINT_CONFIG: '../x.mjs' }, root: null, localDir: null }).get('eslintConfig'), /RT_ESLINT_CONFIG/);
});

// protects: the factory's lint holds the first product's measured set as warnings, and never leaks into rt-max-lines' count
test('the factory lints by its own file, every rule a warning; eslint.config.mjs stays max-lines alone', { skip: ownRoot }, async () => {
  const config = loadSettings({ env: {}, root: null, localDir: null }).get('eslintConfig');
  assert.equal(config, 'eslint.factory.config.mjs');
  assert.deepEqual(await rulesOn(config, 'lib/product.mjs'), MEASURED);
  assert.deepEqual(Object.keys(await rulesOn(undefined, 'lib/product.mjs')), ['max-lines']);

  const { ESLint } = eslintAt();
  const branches = Array.from({ length: 21 }, (_, i) => `  if (x === ${i}) return ${i};`).join('\n');
  const [typed] = await new ESLint({ cwd: root, overrideConfigFile: config }).lintText(`export function f(x: number): number {\n${branches}\n  return -1;\n}\n`, { filePath: path.join(root, 'types/f.ts') });
  assert.deepEqual(typed.messages.map((m) => [m.ruleId, m.severity]), [['complexity', 1], ['sonarjs/cognitive-complexity', 1]], 'a .ts file is read through its stripped text');
});

// protects: null and let/var are counted by the second pass's own selectors and held by no rule of any config
test('the second pass counts null and let/var, telemetry only', { skip: ownRoot }, async () => {
  const { ESLint } = eslintAt();
  const eslint = new ESLint({ cwd: root, overrideConfigFile: true, overrideConfig: { rules: { 'no-restricted-syntax': COUNTED_RULE } } });
  const results = await eslint.lintText('let a = null;\nvar b = 1;\nconst c = a ?? b ?? "null";\nexport { c };\n', { filePath: path.join(root, 'lib/x.mjs') });
  assert.deepEqual(countedOf(results), { null: 1, 'let-var': 2 });
  assert.deepEqual(densityMetrics([{ code: 400 }, { code: 100 }], countedOf(results)), { 'null-count': 1, 'null-per-kloc': 2, 'let-var-count': 2, 'let-var-per-kloc': 4 });
  assert.equal(densityMetrics([], { null: 3 })['null-per-kloc'], 0);
});

// protects: the EO rules are the factory's alone (#1164): never in the copy a product lints with, never in what its agent reads
test('Elegant Objects stays the factory\'s own rule', { skip: ownRoot }, async () => {
  assert.deepEqual(Object.keys(await rulesOn(undefined, 'lib/product.mjs')), ['max-lines']);
  const shipped = ['skills', 'instructions', 'train/setup', 'prompts'].flatMap((dir) => fs.readdirSync(path.join(root, dir), { recursive: true }).map((file) => path.join(root, dir, String(file))));
  const naming = shipped.filter((file) => fs.statSync(file).isFile() && /elegant.objects/i.test(fs.readFileSync(file, 'utf8')));
  assert.deepEqual(naming, []);
});
