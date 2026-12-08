import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { diffPaths, fromDiff, fromFlagContext, parseDiff, unquote } from '../changed-lines.mjs';
import { changedCoverage } from '../coverage.mjs';
import { changedSection, renderReport, summarise } from '../report.mjs';
import { changedColumns, runRow } from '../../quality/testRuns.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

// Two files changed, one added, one renamed with an edit, one with lines only removed, and an added line whose text
// starts with "++ " (so the diff reads "+++ "), which is content, never a file header.
const DIFF = `diff --git a/apps/web/src/a.js b/apps/web/src/a.js
index 1a2b3c4..5d6e7f8 100644
--- a/apps/web/src/a.js
+++ b/apps/web/src/a.js
@@ -3 +3 @@ export function a(x) {
-  return x;
+  return x + 1;
@@ -9,0 +10,3 @@ export function a(x) {
+  if (x > 1) {
+++ y;
+  }
diff --git a/apps/web/src/new.js b/apps/web/src/new.js
new file mode 100644
--- /dev/null
+++ b/apps/web/src/new.js
@@ -0,0 +1,2 @@
+export const n = 1;
+export const m = 2;
diff --git a/apps/web/src/old.js b/apps/web/src/moved.js
similarity index 90%
rename from apps/web/src/old.js
rename to apps/web/src/moved.js
--- a/apps/web/src/old.js
+++ b/apps/web/src/moved.js
@@ -5,2 +5,2 @@
-a
-b
+c
+d
diff --git a/apps/web/src/gone.js b/apps/web/src/gone.js
--- a/apps/web/src/gone.js
+++ b/apps/web/src/gone.js
@@ -4,2 +3,0 @@
-x
-y
diff --git a/apps/web/src/deleted.js b/apps/web/src/deleted.js
deleted file mode 100644
--- a/apps/web/src/deleted.js
+++ /dev/null
@@ -1,2 +0,0 @@
-p
-q
diff --git a/apps/web/src/was.js b/apps/web/src/is.js
similarity index 100%
rename from apps/web/src/was.js
rename to apps/web/src/is.js
`;

test('#1755 a unified=0 diff becomes each file\'s changed line ranges in the new file', () => {
  assert.deepEqual(parseDiff(DIFF), {
    'apps/web/src/a.js': [[3, 3], [10, 12]],
    'apps/web/src/new.js': [[1, 2]],
    'apps/web/src/moved.js': [[5, 6]],
  });
  assert.deepEqual(parseDiff(''), {});
});

// protects: mutator's files, which a deletion-only edit or a pure rename would drop if read from the line ranges
test('#744 the changed paths: a file that only lost lines and a rename\'s destination are in, a deleted file is not', () => {
  assert.deepEqual(diffPaths(DIFF), ['apps/web/src/a.js', 'apps/web/src/gone.js', 'apps/web/src/is.js', 'apps/web/src/moved.js', 'apps/web/src/new.js']);
  assert.deepEqual(fromDiff(DIFF, { base: 'c'.repeat(40), from: 'x' }).paths, diffPaths(DIFF));
  assert.deepEqual(diffPaths(''), []);
});

// a.js: statements on lines 1-4 and 10-12, two of them on line 11 (one ran); a branch with two arms on lines 10 and
// 12, and one on line 20 that is not changed. A test file changed too, and the coverage does not measure it.
const ROOT = '/app';
const FINAL = {
  '/app/apps/web/src/a.js': {
    statementMap: Object.fromEntries([1, 2, 3, 4, 10, 11, 11, 12, 20].map((line, i) => [String(i), { start: { line, column: 0 }, end: { line, column: 9 } }])),
    s: { 0: 1, 1: 1, 2: 0, 3: 1, 4: 2, 5: 0, 6: 3, 7: 0, 8: 1 },
    branchMap: {
      0: { line: 10, locations: [{ start: { line: 10, column: 2 } }, { start: { line: 12, column: 2 } }] },
      1: { line: 20, locations: [{ start: { line: 20, column: 2 } }, { start: { line: 20, column: 9 } }] },
    },
    b: { 0: [4, 0], 1: [0, 0] },
  },
  '/app/apps/web/src/untouched.js': { statementMap: { 0: { start: { line: 3 } } }, s: { 0: 0 }, branchMap: {}, b: {} },
};
const CONTEXT = { version: 1, base: { commit: 'b'.repeat(40), ref: 'origin/main', from: 'a train branch releases into main' }, files: { 'apps/web/src/a.js': [[3, 3], [10, 12]], 'apps/web/src/test/a.test.js': [[1, 40]] } };

test('#1755 a fixture coverage and a diff with known covered and uncovered lines', () => {
  const c = changedCoverage(FINAL, CONTEXT, ROOT);
  // Lines 3 (0 hits), 10 (2), 11 (0 and 3: covered), 12 (0): 2 of 4. Arms on 10 (4) and 12 (0): 1 of 2.
  assert.deepEqual(c, { base: CONTEXT.base, files: 1, lines: { pct: 50, covered: 2, total: 4 }, branches: { pct: 50, covered: 1, total: 2 } });
  assert.deepEqual(changedColumns(c), { coverage_changed_lines_pct: 50, coverage_changed_branches_pct: 50, coverage_changed_base: 'b'.repeat(40) });

  const none = changedCoverage(FINAL, { ...CONTEXT, files: { 'apps/web/src/test/a.test.js': [[1, 40]] } }, ROOT);
  assert.deepEqual([none.files, none.lines.pct, none.branches.pct], [0, null, null]);
  assert.deepEqual(changedColumns(none), { coverage_changed_lines_pct: null, coverage_changed_branches_pct: null, coverage_changed_base: 'b'.repeat(40) });
  const noBranch = changedCoverage(FINAL, { ...CONTEXT, files: { 'apps/web/src/a.js': [[1, 2]] } }, ROOT);
  assert.deepEqual([noBranch.lines.pct, noBranch.branches.pct], [100, null]);

  assert.equal(changedCoverage(FINAL, null, ROOT), null);
  assert.equal(changedCoverage(null, CONTEXT, ROOT), null);
  assert.deepEqual(changedCoverage(FINAL, { version: 1, error: 'no merge base to compare with' }, ROOT), { error: 'no merge base to compare with' });
  assert.deepEqual(changedColumns({ error: 'x' }), { coverage_changed_lines_pct: null, coverage_changed_branches_pct: null, coverage_changed_base: null });
  assert.match(changedSection({ error: 'no merge base to compare with' }), /Changed lines: not measured \(no merge base to compare with\)/);
  assert.match(changedSection(c), /Changed lines against <code>bbbbbbbb<\/code>, a train branch releases into main: lines 50\.0% \(2 \/ 4\), branches 50\.0% \(1 \/ 2\), in 1 measured files/);
});

test('#1755 the summary, the report and the run row of a coverage run', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cov-1755-'));
  fs.writeFileSync(path.join(dir, 'vitest.json'), fs.readFileSync(path.join(here, 'fixtures', 'vitest-small.json')));
  fs.mkdirSync(path.join(dir, 'coverage'));
  fs.copyFileSync(path.join(here, 'fixtures', 'coverage-summary-small.json'), path.join(dir, 'coverage', 'coverage-summary.json'));
  const final = Object.fromEntries(Object.entries(FINAL).map(([key, value]) => [path.join(process.cwd(), path.relative(ROOT, key)), value]));
  fs.writeFileSync(path.join(dir, 'coverage', 'coverage-final.json'), JSON.stringify(final));
  fs.writeFileSync(path.join(dir, 'changed-lines.json'), JSON.stringify(CONTEXT));
  const env = { LINT_STATUS: '0', VITEST_STATUS: '0', REVIEWER_STATUS: 'absent', CI_STATUS: 'absent', RUN_DIR: 'run-1755', VITEST_COVERAGE: '1' };

  const s = summarise(dir, { ...env, CHANGED_LINES: path.join(dir, 'changed-lines.json') });
  assert.deepEqual([s.changedCoverage.lines.pct, s.changedCoverage.branches.pct, s.changedCoverage.base.commit], [50, 50, 'b'.repeat(40)]);
  assert.match(renderReport(s), /Changed lines against <code>bbbbbbbb<\/code>/);
  const row = runRow({ ...s, run: 'run-1755' }, { runId: 'run-1755' });
  assert.deepEqual([row.coverage_changed_lines_pct, row.coverage_changed_branches_pct, row.coverage_changed_base], [50, 50, 'b'.repeat(40)]);

  const given = summarise(dir, env);
  assert.equal(given.changedCoverage, null);
  assert.match(renderReport(given), /Changed lines: not measured \(no changed lines were given to this run\)/);
  assert.equal(runRow({ ...given, run: 'run-1755' }, { runId: 'run-1755' }).coverage_changed_lines_pct, null);
});

const git = (cwd, args, env = {}) => execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', ...env } }).trim();
const commitAt = (cwd, message, date) => git(cwd, ['-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-qam', message], { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date });
const ago = (hours) => new Date(Date.now() - hours * 3600 * 1000).toISOString();

function repo(ages) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cl-1755-'));
  git(dir, ['init', '-q', '-b', 'main']);
  fs.writeFileSync(path.join(dir, 'a.js'), 'one\n');
  git(dir, ['add', 'a.js']);
  const shas = [];
  ages.forEach((hours, i) => {
    if (i > 0) fs.appendFileSync(path.join(dir, 'a.js'), `line ${i}\n`);
    commitAt(dir, `c${i}`, ago(hours));
    shas.push(git(dir, ['rev-parse', 'HEAD']));
  });
  return { dir, shas };
}

test('#1755 a wrapper run: the working tree against the merge base, and no base is said', () => {
  const { dir } = repo([5, 4]);
  fs.writeFileSync(path.join(dir, 'c.js'), 'keep\ndrop\n');
  fs.writeFileSync(path.join(dir, 'd.js'), 'same\n');
  git(dir, ['add', 'c.js', 'd.js']);
  commitAt(dir, 'c2', ago(3));
  const base = git(dir, ['rev-parse', 'HEAD']);
  fs.appendFileSync(path.join(dir, 'a.js'), 'uncommitted\n');
  fs.writeFileSync(path.join(dir, 'b.js'), 'x\ny\n');
  fs.writeFileSync(path.join(dir, 'c.js'), 'keep\n');
  git(dir, ['mv', 'd.js', 'e.js']);
  const ctx = fromFlagContext({ base: { ref: 'origin/main', from: 'a train branch releases into main', mergeBase: base } }, { git: (args) => git(dir, args) });
  assert.deepEqual(ctx.base, { commit: base, ref: 'origin/main', from: 'a train branch releases into main' });
  assert.deepEqual(ctx.files, { 'a.js': [[3, 3]], 'b.js': [[1, 2]] });
  assert.deepEqual(ctx.paths, ['a.js', 'b.js', 'c.js', 'e.js'], 'the deletion-only edit and the pure rename are changed paths (#744)');
  assert.deepEqual(fromFlagContext({ base: { error: 'origin/main is not here' } }), { version: 1, error: 'no merge base to compare with (origin/main is not here)' });
});

function nightlyBase(dir) {
  const build = JSON.parse(fs.readFileSync(path.join(here, '..', 'coverage-daily-build.json'), 'utf8'));
  const clone = build.steps.find((s) => s.id === 'clone').args[1];
  const part = clone.slice(clone.indexOf('base=$$('), clone.indexOf('echo "== main at')).replaceAll('$$', '$').replaceAll('/workspace/src', dir).replaceAll('/workspace', dir);
  execFileSync('bash', ['-c', `set -euo pipefail; ${part}`], { env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } });
  const read = (name) => fs.readFileSync(path.join(dir, name), 'utf8').trim();
  return { base: read('base'), from: read('base-from'), context: fromDiff(fs.existsSync(path.join(dir, 'changed.diff')) ? read('changed.diff') : '', { base: read('base'), from: read('base-from') }) };
}

// protects: a changed file whose name holds a non-ASCII letter or a space, matched by the coverage and mutator by its real name
test('#823 C7 a non-ASCII or spaced name reads as itself, from the wrapper\'s diff and the nightly\'s', () => {
  const { dir } = repo([50, 30]);
  for (const name of ['é.js', 'a b.js', 'ü x.js']) fs.writeFileSync(path.join(dir, name), 'one\n');
  git(dir, ['add', '-A']);
  commitAt(dir, 'c2', ago(2));
  const base = git(dir, ['rev-parse', 'HEAD~1']);
  for (const name of ['é.js', 'a b.js']) fs.appendFileSync(path.join(dir, name), 'two\n');
  git(dir, ['mv', 'ü x.js', 'ö y.js']);
  const wrapper = fromFlagContext({ base: { mergeBase: base } }, { git: (args) => git(dir, args) });
  assert.deepEqual(Object.keys(wrapper.files).sort(), ['a b.js', 'é.js', 'ö y.js']);
  assert.deepEqual(wrapper.paths, ['a b.js', 'é.js', 'ö y.js']);
  git(dir, ['add', '-A']);
  commitAt(dir, 'c3', ago(1));
  assert.deepEqual(Object.keys(nightlyBase(dir).context.files).sort(), ['a b.js', 'é.js', 'ö y.js']);
  assert.equal(unquote('"tab\\there \\"q\\" \\\\"'), 'tab\there "q" \\');
});

test("#1755 the nightly's base: main 24 hours before, else HEAD~1", () => {
  const day = repo([50, 30, 10, 2]);
  const got = nightlyBase(day.dir);
  assert.equal(got.base, day.shas[1]);
  assert.equal(got.from, 'main 24 hours before this build');
  assert.deepEqual(got.context.files, { 'a.js': [[3, 4]] });

  const young = repo([5, 2]);
  const fallback = nightlyBase(young.dir);
  assert.deepEqual([fallback.base, fallback.from], [young.shas[0], 'HEAD~1: the clone holds no older commit']);
  assert.deepEqual(fromDiff('', { base: '', from: 'x' }), { version: 1, error: 'no base: the clone holds no commit before this one' });
});
