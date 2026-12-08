import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';

import { systemFiles } from '../copy-integrity.mjs';
import { copiedFiles } from '../copy-refresh.mjs';
import { maintainabilityMetrics } from '../static/eslint.mjs';
import { HALSTEAD_ID, HALSTEAD_RULE, maintainability, volumesOf } from '../../lib/maintainability.ts';
import { product } from '../../lib/product.mjs';
import { PRODUCT_FILE } from '../../lib/settings.mjs';
import { NAMES_ENV } from '../../lib/test-names.mjs';
import { productRoot } from '../../lib/system-root.mjs';
import { copySystem } from './fixtures/product.mjs';

const app = path.resolve(productRoot(), product().appDir);
const { Linter, noEslint } = (() => {
  try {
    return createRequire(path.join(app, 'package.json'))('eslint');
  } catch {
    return { noEslint: `eslint is not installed for ${product().appDir} in this checkout` };
  }
})();
const [plugin, name] = HALSTEAD_ID.split('/');

function counts(code, filename = 'f.jsx') {
  const config = { files: ['**/*.{js,jsx}'], languageOptions: { ecmaVersion: 'latest', sourceType: 'module', parserOptions: { ecmaFeatures: { jsx: true } } }, plugins: { [plugin]: { rules: { [name]: HALSTEAD_RULE } } }, rules: { [HALSTEAD_ID]: 'warn' } };
  const messages = new Linter().verify(code, [config], { filename });
  assert.equal(messages.length, 1, JSON.stringify(messages));
  return messages[0].message;
}

const REDUCE = 'const total = (items) => items.reduce((sum, item) => sum + item.price, 0);\n';

test('#2029 the classifier on hand-counted fixtures', { skip: noEslint }, () => {
  // Operators: const, declarator, arrow, call, member, arrow, +, member (6 kinds); operands: total, items ×2, reduce, sum ×2, item ×2, price, 0 (7 kinds).
  assert.equal(counts(REDUCE), 'halstead 8 10 6 7');
  const jsx = [
    'const { a, b = 2 } = obj;',
    "import { x } from 'y';",
    'export function f(n) {',
    '  return n > 1 ? f(n - 1) * n : -1;',
    '}',
    'const el = <div className="x">hi {a}</div>;',
    'const t = `p${b}q`;',
  ].join('\n');
  // Operators by line: const, declarator, {} pattern, = default | import | export, function, block, return, ?:, >, *, call, binary -, unary - |
  // const, declarator, element, attribute, {} container | const, declarator, template: 23, 19 kinds (const and declarator recur).
  // Operands: a, b, 2, obj | x, "y" | f, n, n, 1, f, n, 1, n, 1 | el, div, className, "x", "hi", a | t, "p", b, "q": 25, 17 kinds.
  assert.equal(counts(jsx), 'halstead 23 25 19 17');
  assert.equal(counts("const s = 'a' + \"a\" + `a`;"), 'halstead 5 4 4 2', "'a', \"a\" and `a` are one operand, the template one operator");
});

test('#2029 the same code formatted otherwise counts the same', { skip: noEslint }, () => {
  const reformatted = 'const total = (items) =>\n  items.reduce(\n    (sum, item) => ((sum) + (item.price)),\n    0,\n  )\n';
  assert.equal(counts(reformatted), counts(REDUCE));
});

const halstead = (filePath, text) => ({ filePath, messages: [{ ruleId: HALSTEAD_ID, message: text }] });

test('#2029 the volume from the reports, and a file with none', () => {
  const volumes = volumesOf([
    halstead('/a.js', 'halstead 8 10 6 7'),
    { filePath: '/b.js', messages: [], suppressedMessages: [{ ruleId: HALSTEAD_ID, message: 'halstead 3 1 3 1' }] },
    { filePath: '/bad.js', messages: [{ ruleId: null, fatal: true, message: 'Parsing error' }] },
  ]);
  assert.deepEqual([...volumes.keys()], ['/a.js', '/b.js']);
  assert.equal(volumes.get('/a.js'), 18 * Math.log2(13));
  assert.equal(volumes.get('/b.js'), 8);
  const secret = 'halstead many';
  assert.throws(() => volumesOf([halstead('/c.js', secret)]), (error) => !error.message.includes(secret) && error.message.includes(HALSTEAD_ID));
});

test("#2029 the index by Microsoft's formula", () => {
  // (171 − 5.2·ln 1000 − 0.23·10 − 16.2·ln 100) × 100 / 171 = (171 − 35.9203 − 2.3 − 74.6038) / 1.71 = 34.0210
  assert.equal(Math.round(maintainability(1000, 10, 100) * 1e4) / 1e4, 34.021);
  assert.equal(maintainability(1, 0, 1), 100);
  assert.equal(maintainability(1e6, 200, 5000), 0);
  assert.equal(maintainability(0, 0, 10), null);
  assert.equal(maintainability(50, 1, 0), null);
});

test('#2029 the metric rows over the measured files only', () => {
  const files = ['/a.js', '/b.js', '/c.js', '/unparsed.js', '/comments.js'];
  const kinds = [100, 1, 5000, 40, 0].map((code) => ({ code, comment: 3, blank: 1, type_comment: 0 }));
  const volumes = new Map([
    ['/a.js', 1000],
    ['/b.js', 1],
    ['/c.js', 1e6],
    ['/comments.js', 50],
  ]);
  const cyclomatic = new Map([
    ['/a.js', [4, 6]],
    ['/c.js', [200]],
    ['/unparsed.js', [3]],
  ]);
  const m = maintainabilityMetrics(files, kinds, { cyclomatic, volumes });
  // MIs 0, 34.021, 100: p10 = 0.2 × 34.021 = 6.80, mean 134.021 / 3 = 44.67.
  assert.deepEqual(m, {
    'mi-min': 0,
    'mi-p10': 6.8,
    'mi-mean': 44.67,
    'files-below-20': 1,
    'files-below-10': 1,
    'halstead-volume-max': 1e6,
    'halstead-volume-mean': 333667,
    'code-lines-mean': 1700.33,
    'files-measured': 3,
  });
  for (const value of Object.values(m)) assert.equal(typeof value, 'number', 'numbers only: no path');
  assert.deepEqual(maintainabilityMetrics(['/unparsed.js'], [kinds[3]], { cyclomatic, volumes }), {}, 'nothing measured: no figure, never a 0');
});

const made = [];
after(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});

// protects: a product's static lane loads the .ts leaf through its copy's ci/static/eslint.mjs, with no flag (#1167)
test('#1167 a product copy carries lib/maintainability.ts, and its ci/static/eslint.mjs runs it with no flag', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-1167-'));
  made.push(dir);
  copySystem(path.join(dir, 'rational-trains'), { tests: false });
  fs.mkdirSync(path.join(dir, 'app'));
  fs.writeFileSync(path.join(dir, 'app/package.json'), '{ "name": "site" }');
  fs.writeFileSync(path.join(dir, PRODUCT_FILE), 'RT_APP_DIR=app\nRT_QA_DIR=none\nRT_FLAG_REGISTRY=none\nRT_TEST_COMMAND=none\nRT_STATIC_BASELINES=none\n');
  assert.ok(copiedFiles(path.join(dir, 'rational-trains')).includes('lib/maintainability.ts'), 'a copy refresh brings it');
  assert.ok(systemFiles(dir).includes('rational-trains/lib/maintainability.ts'), 'copy-integrity records it');
  const probe = "const { maintainabilityMetrics } = await import('./rational-trains/ci/static/eslint.mjs'); console.log(JSON.stringify(maintainabilityMetrics(['/a.js'], [{ code: 100 }], { cyclomatic: new Map([['/a.js', [10]]]), volumes: new Map([['/a.js', 1000]]) })));";
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', probe], { cwd: dir, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: dir, ...NAMES_ENV } });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(JSON.parse(run.stdout)['mi-mean'], 34.02);
});
