// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { REGISTRY } from '../../lib/settings.mjs';
import { checksOf } from '../../lib/seams/checks.mjs';
import { renderReport, summarise, summaryLines } from '../report.mjs';
import { runRow } from '../../quality/testRuns.mjs';
import { systemRoot } from '../../lib/system-root.mjs';

const CHECKS = path.join(systemRoot(), 'lib/seams/checks.mjs');
const RUN_TESTS = fs.readFileSync(path.join(systemRoot(), 'ci/run-tests.sh'), 'utf8');
const made = [];
after(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});
const tmp = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-460-'));
  made.push(dir);
  return dir;
};
const factOf = (values) => (key) => values[key] ?? null;

const RUFF_CHECK = 'app/models.py:3:8: F401 [*] `os` imported but unused\napp/views.py:10:1: E402 Module level import not at top of file\nFound 2 errors.\n[*] 1 fixable with the `--fix` option.\n';
const RUFF_FORMAT = 'Would reformat: app/models.py\nWould reformat: app/views.py\n2 files would be reformatted, 3 files already formatted\n';
const MYPY = 'app/models.py:12: error: Incompatible return value type (got "int", expected "str")  [return-value]\napp/views.py:4: error: Name "foo" is not defined  [name-defined]\nFound 2 errors in 2 files (checked 5 source files)\n';
const ESLINT = '/app/src/a.js\n  1:1  error  x  no-undef\n\n✖ 3 problems (1 error, 2 warnings)\n';
const PRETTIER = 'Checking formatting...\n[warn] src/Bad.js\n[warn] Code style issues found in the above file. Run Prettier with --write to fix.\n';
const TSC = 'src/a.ts(1,7): error TS2322: Type \'number\' is not assignable to type \'string\'.\n';

const vitest = { numTotalTests: 1, numPassedTests: 1, numFailedTests: 0, numPendingTests: 0, numTodoTests: 0, startTime: 1000, testResults: [{ name: '/app/src/test/a.test.js', status: 'passed', startTime: 1000, endTime: 2000, assertionResults: [{ fullName: 'a', status: 'passed' }] }] };
const env = { LINT_STATUS: '0', FORMAT_STATUS: '0', TYPECHECK_STATUS: '0', REVIEWER_STATUS: 'absent', CI_STATUS: 'absent', SERVICES_STATUS: 'absent', VITEST_STATUS: '0', RUN_SECONDS: '10', RUN_DIR: 'run-1' };
const options = { baselineDir: tmp(), changed: null, release: false, typingContext: null };
function run({ checks, lint = '', format = '', typecheck = '' }, statuses = {}) {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'vitest.json'), JSON.stringify(vitest));
  for (const [name, text] of Object.entries({ lint, format, typecheck })) fs.writeFileSync(path.join(dir, `${name}.txt`), text);
  if (checks) fs.writeFileSync(path.join(dir, 'checks.json'), JSON.stringify(checks));
  const s = summarise(dir, { ...env, ...statuses }, options);
  return { s, head: summaryLines({ ...s, failures: [], brokenFiles: [] }), html: renderReport(s) };
}

// protects: the four keys take a script, cmd:, a declaration file (not the fix) or none, and refuse the rest
test('#460 the settings: RT_LINT, RT_FORMAT_CHECK, RT_FORMAT_FIX and RT_TYPECHECK', () => {
  const valid = (variable, v) => REGISTRY.find((e) => e.variable === variable).valid(v);
  for (const variable of ['RT_LINT', 'RT_FORMAT_CHECK', 'RT_TYPECHECK']) {
    for (const v of ['lint', 'none', 'cmd:ruff check .', 'cmd:mypy --strict app', '.rational/lint.json']) assert.ok(valid(variable, v), `${variable}=${v}`);
    for (const v of ['cmd:', 'ruff check .', 'cmd:a\nb', 'cmd:a~b', '../lint.json']) assert.ok(!valid(variable, v), `${variable}=${JSON.stringify(v)}`);
  }
  assert.ok(valid('RT_FORMAT_FIX', 'cmd:ruff format .'));
  assert.ok(!valid('RT_FORMAT_FIX', '.rational/fix.json'));
});

// protects: a tree with no package.json reads every check absent, never failed, from no manifest
test('#460 checksOf: no manifest is absent, a command runs as declared, none is absent', () => {
  const root = tmp();
  const bare = checksOf({ app: 'app', root, fact: factOf({}) });
  assert.deepEqual(bare.map((c) => [c.name, c.declared, c.run]), [
    ['lint', false, 'absent:no lint script in app/package.json'],
    ['format', false, 'absent:no format:check script in package.json'],
    ['typecheck', false, 'absent:no typecheck script in app/package.json'],
  ]);
  const { s, head } = run({ checks: bare }, { LINT_STATUS: 'absent', FORMAT_STATUS: 'absent', TYPECHECK_STATUS: 'absent' });
  assert.equal(s.verdict, 'PASSED');
  assert.match(head[0], /; lint absent; format not on this branch; types absent; /);

  const ruff = checksOf({ app: 'app', root, fact: factOf({ lint: 'cmd:ruff check .', formatCheck: 'cmd:ruff format --check .', formatFix: 'cmd:ruff format .', typecheck: 'none' }) });
  assert.deepEqual(ruff, [
    { check: 'lint', name: 'lint', declared: true, run: 'cmd:ruff check .' },
    { check: 'format', name: 'format', declared: true, run: 'cmd:ruff format --check .', fix: 'run `ruff format .` and commit the result' },
    { check: 'types', name: 'typecheck', declared: true, run: 'absent:RT_TYPECHECK=none' },
  ]);
  fs.mkdirSync(path.join(root, 'app'));
  fs.writeFileSync(path.join(root, 'app/package.json'), '{"scripts":{"check":"x"}}');
  assert.equal(checksOf({ app: 'app', root, fact: factOf({ lint: 'check' }) })[0].run, 'check');
  assert.equal(checksOf({ app: 'app', root, fact: factOf({ formatCheck: 'cmd:x' }) })[1].fix, 'no fix declared (RT_FORMAT_FIX)');
});

// protects: a declaration file held to checks.schema.json, its check its own and its pattern a pattern
test('#460 a declaration file: its command, fix, files and count; a broken one refused with its problems', () => {
  const root = tmp();
  const write = (doc) => fs.writeFileSync(path.join(root, 'types.json'), JSON.stringify(doc));
  write({ check: 'types', command: 'mypy app', count: '^\\S+:\\d+: error: ' });
  assert.deepEqual(checksOf({ app: '.', root, fact: factOf({ typecheck: 'types.json' }) })[2], { check: 'types', count: '^\\S+:\\d+: error: ', name: 'typecheck', declared: true, run: 'cmd:mypy app' });
  for (const [doc, words] of [
    [{ check: 'lint', command: 'mypy' }, /\$\.check: "lint", where RT_TYPECHECK declares types/],
    [{ check: 'types', command: 'mypy', count: '(' }, /\$\.count: not a pattern/],
    [{ check: 'types', files: 'all' }, /\$\.command: missing/],
  ]) {
    write(doc);
    assert.throws(() => checksOf({ app: '.', root, fact: factOf({ typecheck: 'types.json' }) }), words);
  }
  const cli = spawnSync(process.execPath, [CHECKS, '--app', '.', '--out', path.join(root, 'checks.json')], { cwd: root, encoding: 'utf8', env: { ...process.env, RT_LINT: 'cmd:ruff check .', RT_TYPECHECK: 'types.json' } });
  assert.equal(cli.status, 1);
  assert.match(cli.stderr, /^checks: .*types\.json \(RT_TYPECHECK\) breaks the checks seam's table/);
});

// protects: run-tests.sh runs a cmd: check by the shell in its folder, a script by the package manager, absent as absent
test('#460 run_check: cmd:, a script and absent, each its status', () => {
  const lines = RUN_TESTS.split('\n');
  const from = lines.indexOf('run_check() { # run_check <name> <folder> <script, cmd:<command> or absent:<why>>');
  const fn = lines.slice(from, lines.indexOf('}', from) + 1).join('\n');
  const dir = tmp();
  fs.mkdirSync(path.join(dir, 'report'));
  fs.mkdirSync(path.join(dir, 'app'));
  const body = [fn, `src=${JSON.stringify(dir)}`, 'pm=echo', 'run_check lint app "cmd:pwd; exit 3"', 'run_check typecheck app "typecheck"', 'run_check format . "absent:no format:check script in package.json"'].join('\n');
  assert.equal(spawnSync('bash', ['-c', body], { cwd: dir }).status, 0);
  const read = (f) => fs.readFileSync(path.join(dir, 'report', f), 'utf8').trim();
  assert.deepEqual([read('lint.status'), read('typecheck.status'), read('format.status')], ['3', '0', 'absent']);
  assert.equal(read('lint.txt'), fs.realpathSync(path.join(dir, 'app')));
  assert.equal(read('typecheck.txt'), 'run typecheck');
  assert.equal(read('format.txt'), 'no format:check script in package.json');
});

// protects: ruff and mypy read by their exit, errors counted only by a declared pattern on the lines as printed, the fix verbatim
test('#460 ruff check, ruff format --check and mypy read as declared', () => {
  const declared = (name, more = {}) => ({ check: name, name, declared: true, run: 'cmd:x', ...more });
  const uncounted = run({ checks: [declared('lint'), declared('format', { fix: 'run `ruff format .` and commit the result' }), declared('typecheck')], lint: RUFF_CHECK, format: RUFF_FORMAT, typecheck: MYPY }, { LINT_STATUS: '1', FORMAT_STATUS: '1', TYPECHECK_STATUS: '1' });
  assert.equal(uncounted.s.verdict, 'FAILED');
  assert.deepEqual(uncounted.s.failedGates, ['lint', 'format', 'typecheck']);
  assert.match(uncounted.head[0], /; lint failed \(exit 1\), errors not counted; format failed, its files unknown \(see format\.txt\); types failed \(exit 1\), errors not counted; /);
  assert.ok(uncounted.head.includes('   FORMAT to fix: run `ruff format .` and commit the result'), uncounted.head.join('\n'));
  assert.doesNotMatch(uncounted.html, /prettierignore|pnpm run format/);

  const counted = run({ checks: [declared('lint', { count: '^\\S+:\\d+:\\d+: [A-Z]+\\d+ ' }), declared('format', { files: 'lines' }), declared('typecheck', { count: '^\\S+:\\d+: error: ' })], lint: RUFF_CHECK, format: 'app/models.py\napp/views.py\n', typecheck: MYPY }, { LINT_STATUS: '1', FORMAT_STATUS: '1', TYPECHECK_STATUS: '1' });
  assert.match(counted.head[0], /; lint failed \(exit 1\), 2 errors; format 2 files not formatted; types failed \(exit 1\), 2 errors; /);
  assert.ok(counted.head.includes('   FORMAT app/views.py'), counted.head.join('\n'));
  assert.equal(run({ checks: [declared('lint')], lint: 'All checks passed!\n' }).s.lint.errors, null);
  const indented = run({ checks: [declared('lint', { count: '^\\s+[A-Z]\\d+ ' })], lint: 'app/a.py:\n  E501 line too long\n  F401 unused import\nFound 2 errors.\n' }, { LINT_STATUS: '1' });
  assert.equal(indented.s.lint.errors, 2, 'a pattern that matches indentation reads the line as printed (#1304)');
});

// protects: [1818-a840d6] a failed declared check whose pattern matched nothing read and journaled as 0 errors
test('[1818-a840d6] a declared check that fails with a count pattern matching nothing has its errors not counted, and typecheck_errors NULL', () => {
  const declared = (name, count) => ({ check: name, name, declared: true, run: 'cmd:x', count });
  const checks = [declared('lint', '^\\S+:\\d+:\\d+: [A-Z]+\\d+ '), declared('typecheck', '^\\S+:\\d+: error: ')];
  const crashed = run({ checks, lint: 'error: ruff.toml: unknown field\n', typecheck: 'mypy: error: cannot read mypy.ini\n' }, { LINT_STATUS: '2', TYPECHECK_STATUS: '2' });
  assert.match(crashed.head[0], /; lint failed \(exit 2\), errors not counted; format clean; types failed \(exit 2\), errors not counted; /);
  assert.deepEqual([crashed.s.typecheck.errors, runRow(crashed.s, {}).typecheck_errors, runRow(crashed.s, {}).lint_errors], [null, null, null]);
  const clean = run({ checks, lint: 'All checks passed!\n', typecheck: 'Success: no issues found in 5 source files\n' });
  assert.match(clean.head[0], /; lint passed, 0 errors; format clean; types passed, 0 errors; /);
  assert.equal(runRow(clean.s, {}).typecheck_errors, 0, 'a passing check counted nothing: 0');
});

// protects: today's ESLint, Prettier and tsc output parse as before, a checks.json that declares nothing changing nothing
test('#460 the old path: ESLint, Prettier and tsc read as before', () => {
  const old = (name) => ({ check: name, name, declared: false, run: name });
  for (const checks of [undefined, [old('lint'), old('format'), old('typecheck')]]) {
    const { s, head } = run({ checks, lint: ESLINT, format: PRETTIER, typecheck: TSC }, { LINT_STATUS: '1', FORMAT_STATUS: '1', TYPECHECK_STATUS: '2' });
    assert.match(head[0], /; lint 1 errors, 2 warnings; format 1 file not formatted; types 1 error; /);
    assert.deepEqual(s.format.files, ['src/Bad.js']);
    assert.ok(head.includes('   FORMAT to fix: run `pnpm run format` at the repository root and commit the result'), head.join('\n'));
  }
});
