// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { formatLane, formatText, renderReport, summarise, summaryLines } from '../report.mjs';
import { productRoot, systemRoot } from '../../lib/system-root.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = productRoot();

const FAILING = [
  'Checking formatting...',
  '[warn] apps/web/src/pages/Bad.js',
  '[warn] apps/web/src/<b>x</b>.js',
  '[error] apps/web/src/broken.js: SyntaxError: Unexpected token (1:7)',
  '[error] > 1 | const = ;',
  '[error]     |       ^',
  '[error]   2 |',
  '[warn] Code style issues found in 2 files. Run Prettier with --write to fix.',
  'Error occurred when checking code style in the above file.',
].join('\n');
const CLEAN = 'Checking formatting...\nAll matched files use Prettier code style!\n';

const vitest = { numTotalTests: 1, numPassedTests: 1, numFailedTests: 0, numPendingTests: 0, numTodoTests: 0, startTime: 1000, testResults: [{ name: '/app/apps/web/src/test/a.test.js', status: 'passed', startTime: 1000, endTime: 2000, assertionResults: [{ fullName: 'a', status: 'passed' }] }] };
const green = { LINT_STATUS: '0', FORMAT_STATUS: '0', TYPECHECK_STATUS: '0', REVIEWER_STATUS: 'absent', CI_STATUS: 'absent', SERVICES_STATUS: 'absent', VITEST_STATUS: '0', RUN_SECONDS: '100', RUN_DIR: 'run-1' };
const runDir = (formatOutput) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'format-'));
  fs.writeFileSync(path.join(dir, 'vitest.json'), JSON.stringify(vitest));
  fs.writeFileSync(path.join(dir, 'lint.txt'), '');
  fs.writeFileSync(path.join(dir, 'typecheck.txt'), '');
  if (formatOutput !== null) fs.writeFileSync(path.join(dir, 'format.txt'), formatOutput);
  return dir;
};
const options = { baselineDir: fs.mkdtempSync(path.join(os.tmpdir(), 'format-baseline-')), changed: null, release: false, typingContext: null };

test("the lane reads the files Prettier names, and only those", () => {
  const f = formatLane(FAILING, '1\n');
  assert.deepEqual(f, { present: true, status: 1, files: ['apps/web/src/pages/Bad.js', 'apps/web/src/<b>x</b>.js'], unparsed: ['apps/web/src/broken.js'] });
  assert.equal(formatText(f), "2 files not formatted, 1 file Prettier cannot parse");
  assert.equal(formatText(formatLane(CLEAN, '0')), 'clean');
  assert.equal(formatText(formatLane('', 'absent')), 'not on this branch');
  assert.equal(formatText(formatLane('', '')), 'no status (see format.txt)');
  assert.equal(formatText(formatLane('sh: prettier: not found', '127')), 'failed with no file named (see format.txt)');
  assert.equal(formatText(undefined), 'not checked');
});

test('the format lane is in the verdict like lint', () => {
  assert.equal(summarise(runDir(CLEAN), green, options).verdict, 'PASSED');
  assert.equal(summarise(runDir(FAILING), { ...green, FORMAT_STATUS: '1' }, options).verdict, 'FAILED');
  assert.equal(summarise(runDir(FAILING), { ...green, FORMAT_STATUS: '2' }, options).verdict, 'FAILED');
  assert.equal(summarise(runDir(null), { ...green, FORMAT_STATUS: undefined }, options).verdict, 'FAILED');
  assert.equal(summarise(runDir(null), { ...green, FORMAT_STATUS: '0x' }, options).verdict, 'FAILED');
  const absent = summarise(runDir('no format:check script on this branch'), { ...green, FORMAT_STATUS: 'absent' }, options);
  assert.equal(absent.verdict, 'PASSED');
  assert.match(renderReport(absent), /not on this branch<\/div><div class="l">format/);
});

test('the report and the run lines name the files and the fix', () => {
  const s = summarise(runDir(FAILING), { ...green, FORMAT_STATUS: '1' }, options);
  const html = renderReport(s);
  assert.match(html, /<div class="tile bad"><div class="v">2 files not formatted, 1 file Prettier cannot parse<\/div><div class="l">format<\/div>/);
  assert.match(html, /<h2>Format<\/h2>/);
  assert.match(html, /apps\/web\/src\/pages\/Bad\.js/);
  assert.match(html, /apps\/web\/src\/&lt;b&gt;x&lt;\/b&gt;\.js/);
  assert.doesNotMatch(html, /<b>x<\/b>/);
  assert.match(html, /pnpm run format/);
  assert.match(html, /run-1\/format\.txt/);
  const clean = renderReport(summarise(runDir(CLEAN), green, options));
  assert.doesNotMatch(clean, /<h2>Format<\/h2>/);
  assert.match(clean, /<div class="tile"><div class="v">clean<\/div><div class="l">format<\/div>/);

  const lines = summaryLines({ ...s, failures: [], brokenFiles: [] });
  assert.match(lines[0], /; format 2 files not formatted, 1 file Prettier cannot parse; /);
  assert.ok(lines.includes('   FORMAT apps/web/src/pages/Bad.js'), lines.join('\n'));
  assert.ok(lines.includes('   FORMAT apps/web/src/broken.js (Prettier cannot parse it)'), lines.join('\n'));
  assert.ok(lines.some((l) => /^ {3}FORMAT to fix: run `pnpm run format`/.test(l)), lines.join('\n'));
  const { format: _gone, ...older } = s;
  assert.match(summaryLines({ ...older, failures: [], brokenFiles: [] })[0], /; format not checked; /);
});

test('summary.json keeps the first files and the count, and --print names them', () => {
  const many = ['Checking formatting...', ...Array.from({ length: 60 }, (_, i) => `[warn] src/f${i}.js`), '[warn] Code style issues found in 60 files. Run Prettier with --write to fix.'].join('\n');
  const dir = runDir(many);
  const script = path.join(here, '..', 'report.mjs');
  execFileSync(process.execPath, [script, dir], { env: { ...process.env, ...green, FORMAT_STATUS: '1' }, stdio: 'ignore' });
  const short = JSON.parse(fs.readFileSync(path.join(dir, 'summary.json'), 'utf8'));
  assert.equal(short.verdict, 'FAILED');
  assert.equal(short.format.count, 60);
  assert.equal(short.format.files.length, 50);
  assert.equal(short.format.tail, undefined);
  const printed = execFileSync(process.execPath, [script, '--print'], { input: JSON.stringify(short), encoding: 'utf8' });
  assert.match(printed, /^ {3}FORMAT src\/f0\.js$/m);
  assert.match(printed, /^ {3}FORMAT … and 10 more \(format\.txt has them all\)$/m);
  fs.writeFileSync(path.join(dir, 'format.status'), '1\n');
  assert.equal(execFileSync(process.execPath, [script, '--format', dir], { encoding: 'utf8' }).trim(), '60 files not formatted');
});

test('run-tests.sh runs the lane beside lint and hands its status to the report', () => {
  const script = fs.readFileSync(path.join(systemRoot(), 'ci/run-tests.sh'), 'utf8');
  assert.match(script, /^run_check format \. "\$check_format" &\nformat=\$!$/m);
  assert.match(script, /^wait "\$format"$/m);
  assert.match(script, /FORMAT_STATUS=\$\(cat "\$src\/report\/format\.status"\)/);
  assert.match(script, /^ {2}run_check lint "\$app" "\$check_lint"$/m);
});
