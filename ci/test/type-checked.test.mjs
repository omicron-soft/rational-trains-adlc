import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkDirective, isTypeChecked, renderReport, summarise, typeCheckedShare, typeCheckedText } from '../report.mjs';

const here = path.dirname(new URL(import.meta.url).pathname);
const SCRIPT = path.join(here, '..', 'report.mjs');

const tree = (files) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'type-checked-'));
  for (const [name, source] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), source);
  }
  return dir;
};

const CHECKED = '// @ts-check\nexport const a = 1;\n';
const PLAIN = 'export const a = 1;\n';

test('a file is checked when tsc reports its errors', () => {
  assert.equal(isTypeChecked('a.js', CHECKED), true);
  assert.equal(isTypeChecked('a.jsx', CHECKED), true);
  assert.equal(isTypeChecked('a.js', PLAIN), false);
  assert.equal(isTypeChecked('a.ts', PLAIN), true);
  assert.equal(isTypeChecked('a.tsx', PLAIN), true);
  assert.equal(isTypeChecked('a.js', '#!/usr/bin/env node\n// A file.\n\n/* eslint-disable */\n/**\n * Notes.\n */\n// @ts-check\nexport {};\n'), true);
  assert.equal(isTypeChecked('a.js', '/// @ts-check\nexport {};\n'), true);
  assert.equal(isTypeChecked('a.js', 'export const a = 1;\n// @ts-check\n'), false);
  assert.equal(isTypeChecked('a.js', '/*\n// @ts-check\n*/\nexport {};\n'), false);
  assert.equal(isTypeChecked('a.js', '/* a */ export const a = 1;\n// @ts-check\n'), false);
  assert.equal(isTypeChecked('a.js', '// @ts-checked\nexport {};\n'), false);
  assert.equal(isTypeChecked('a.ts', '// @ts-nocheck\nexport {};\n'), false);
  assert.equal(isTypeChecked('a.js', '// @ts-check\n// @ts-nocheck\nexport {};\n'), false);
  assert.equal(isTypeChecked('a.js', '// @ts-nocheck\n// @ts-check\nexport {};\n'), true);
  assert.deepEqual([checkDirective(CHECKED), checkDirective('// @ts-nocheck\n'), checkDirective(PLAIN), checkDirective('')], [true, false, null, null]);
});

test('the share is checked files out of the source files, tests left out', () => {
  const dir = tree({
    'pages/checked.js': CHECKED,
    'pages/deep/also.js': CHECKED,
    'pages/plain.js': PLAIN,
    'pages/view.jsx': PLAIN,
    'types/database.ts': PLAIN,
    'index.js': PLAIN,
    'test/a.test.js': CHECKED,
    'test/fixtures/helper.js': CHECKED,
    'pages/beside.test.jsx': CHECKED,
    'pages/beside.spec.js': CHECKED,
    'types/env.d.ts': PLAIN,
    'content/notes.json': '{}',
    'content/release-notes.md': '# x',
    'node_modules/pkg/index.js': CHECKED,
    'pages/test/screen.js': PLAIN,
  });
  // checked.js, also.js and database.ts, of those three and plain.js, view.jsx, index.js and pages/test/screen.js.
  assert.deepEqual(typeCheckedShare(dir), { checked: 3, total: 7, pct: 42.9 });
  assert.equal(typeCheckedText(typeCheckedShare(dir)), '3 of 7 source files type-checked (42.9%)');
});

test('a share that was not counted says so, and is never part of the verdict', () => {
  assert.equal(typeCheckedShare(path.join(os.tmpdir(), 'no-such-folder-694')), null);
  assert.equal(typeCheckedShare(tree({ 'content/notes.json': '{}' })), null);
  assert.equal(typeCheckedText(null), 'type-checked source files: not counted');

  const run = fs.mkdtempSync(path.join(os.tmpdir(), 'report-'));
  fs.writeFileSync(path.join(run, 'vitest.json'), JSON.stringify({ numTotalTests: 1, numPassedTests: 1, numFailedTests: 0, startTime: 1000, testResults: [] }));
  fs.writeFileSync(path.join(run, 'lint.txt'), '');
  const env = { LINT_STATUS: '0', FORMAT_STATUS: '0', TYPECHECK_STATUS: '0', REVIEWER_STATUS: '0', CI_STATUS: '0', SERVICES_STATUS: '0', VITEST_STATUS: '0' };

  const without = summarise(run, env);
  assert.equal(without.typeChecked, null);
  assert.equal(without.verdict, 'PASSED');
  assert.match(renderReport(without), /<div class="v">not counted<\/div><div class="l">source files type-checked<\/div>/);

  const unreadable = summarise(run, { ...env, APP_SRC: path.join(os.tmpdir(), 'no-such-folder-694') });
  assert.deepEqual([unreadable.typeChecked, unreadable.verdict], [null, 'PASSED']);

  const dir = tree({ 'a.js': CHECKED, 'b.js': PLAIN, 'c.js': PLAIN, 'd.js': PLAIN });
  const counted = summarise(run, { ...env, APP_SRC: dir });
  assert.deepEqual(counted.typeChecked, { checked: 1, total: 4, pct: 25 });
  assert.equal(counted.verdict, 'PASSED');
  assert.match(renderReport(counted), /<div class="v">1 \/ 4 · 25%<\/div><div class="l">source files type-checked<\/div>/);
  assert.deepEqual(counted.typecheck, { status: 0, errors: 0 });
});

test('the generator prints the share and writes it to summary.json', () => {
  const dir = tree({ 'a.js': CHECKED, 'b.js': PLAIN });
  assert.equal(execFileSync(process.execPath, [SCRIPT, '--type-checked', dir], { encoding: 'utf8' }), '1 of 2 source files type-checked (50%)\n');
  assert.equal(execFileSync(process.execPath, [SCRIPT, '--type-checked', path.join(dir, 'missing')], { encoding: 'utf8' }), 'type-checked source files: not counted\n');

  const run = fs.mkdtempSync(path.join(os.tmpdir(), 'report-'));
  fs.writeFileSync(path.join(run, 'vitest.json'), JSON.stringify({ numTotalTests: 1, numPassedTests: 1, numFailedTests: 0, startTime: 1000, testResults: [] }));
  const env = { ...process.env, LINT_STATUS: '0', FORMAT_STATUS: '0', TYPECHECK_STATUS: '0', REVIEWER_STATUS: '0', CI_STATUS: '0', SERVICES_STATUS: '0', VITEST_STATUS: '0', APP_SRC: dir };
  execFileSync(process.execPath, [SCRIPT, run], { env, stdio: 'ignore' });
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(run, 'summary.json'), 'utf8')).typeChecked, { checked: 1, total: 2, pct: 50 });
  assert.equal(fs.readFileSync(path.join(run, 'status'), 'utf8').trim(), '0');
});

// protects: the share is counted over RT_APP_DIR's src; which files must stay checked is the product's own test
test('the runner counts the share over the app source the run tests', () => {
  const runner = fs.readFileSync(path.join(here, '..', 'run-tests.sh'), 'utf8');
  assert.match(runner, /^app=\$\(node \$rt\/lib\/product\.mjs appDir\) \|\| exit 1$/m);
  assert.match(runner, /^app_src=\$app\/src$/m);
  assert.match(runner, /node \$rt\/ci\/report\.mjs --type-checked "\$app_src"/);
  assert.match(runner, /APP_SRC=\$app_src /);
});
