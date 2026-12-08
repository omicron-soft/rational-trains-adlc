// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { laneSelection } from '../covering-tests.mjs';
import { brief, runScope, scopeText } from '../run-scope.mjs';
import { lineOf, select } from '../select-tests.mjs';
import { summarise, summaryLines } from '../report.mjs';
import { runRow, wrapperRow } from '../../quality/testRuns.mjs';
import { rowsFor } from '../../quality/write-test-run.mjs';
import { systemPrefix, systemRoot } from '../../lib/system-root.mjs';

process.env.GIT_CONFIG_GLOBAL = '/dev/null';
process.env.GIT_CONFIG_NOSYSTEM = '1';

const P = systemPrefix();
const SYSTEM = {
  'lib/test-names.mjs': "import { env } from './env.mjs';\n",
  'lib/env.mjs': 'export const env = 1;\n',
  'lib/add.mjs': 'export const add = (a, b) => a + b;\n',
  'lib/other.mjs': 'export const other = 1;\n',
  'train/notes.mjs': "export const DIR = 'changelog.d';\n",
  'ci/run.sh': '#!/bin/sh\necho run\n',
  'ci/test/fixtures/case.json': '{}\n',
  'ci/test/add.test.mjs': "import { add } from '../../lib/add.mjs';\n",
  'ci/test/notes.test.mjs': "import { DIR } from '../../train/notes.mjs';\n",
  ...Object.fromEntries([1, 2, 3, 4, 5, 6].map((n) => [`ci/test/bare${n}.test.mjs`, 'export {};\n'])),
  'cloud-reviewer/test/add.test.mjs': "import { add } from '../../lib/add.mjs';\n",
  'cloud-reviewer/test/other.test.mjs': "import { other } from '../../lib/other.mjs';\n",
};
const TOTAL = 10;
const NOTE = 'changelog.d/1229.md';
const tree = (/** @type {Record<string, string>} */ files) => ({ files: Object.keys(files), read: (/** @type {string} */ f) => files[f] ?? null });
const lanes = (/** @type {string[]} */ changed, extra = {}, files = SYSTEM) => laneSelection({ changed, prefix: '', ...tree(files), ...extra });
const made = [];
after(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});
const tmp = (/** @type {string} */ prefix) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  made.push(dir);
  return dir;
};

test('#1229 one module selects its covering tests in each lane, a changed lane test itself', () => {
  // protects: a car's run running only what reaches its change, split by lane
  assert.deepEqual(lanes(['lib/add.mjs']), { scope: 'affected', reason: 'the tests that import, run or read it, and every unbounded one: lib/add.mjs', total: TOTAL, reviewer: ['cloud-reviewer/test/add.test.mjs'], ci: ['ci/test/add.test.mjs'] });
  const noted = lanes(['lib/add.mjs', NOTE], {}, { ...SYSTEM, [NOTE]: '**Change:** feature\n\n- A note.\n' });
  assert.deepEqual([noted.scope, noted.scope === 'affected' && noted.ci], ['affected', ['ci/test/add.test.mjs', 'ci/test/notes.test.mjs']], "the note adds its folder's readers' tests");
  assert.match(noted.reason, /; the tests that read its folder or import or run one of the 1 modules that do, and every unbounded one: changelog\.d\/1229\.md$/);
  assert.deepEqual(lanes(['ci/test/bare1.test.mjs']), { scope: 'affected', reason: 'the tests that import, run or read it, and every unbounded one: ci/test/bare1.test.mjs', total: TOTAL, reviewer: [], ci: ['ci/test/bare1.test.mjs'] });
});

test('#1229 any doubt runs the lanes whole: a script, a fixture, the preload, a share above the limit, a helper that throws', () => {
  // protects: a regression riding to the queue because a selection dropped the test that would have caught it
  const full = (/** @type {string[]} */ changed, extra = {}, files = SYSTEM) => {
    const s = lanes(changed, extra, files);
    assert.equal(s.scope, 'full', changed.join(', '));
    return s.reason;
  };
  assert.equal(full(['lib/add.mjs', 'ci/run.sh']), 'ci/run.sh is not a module: a test reads it, which no import shows');
  assert.equal(full(['ci/test/fixtures/case.json']), 'ci/test/fixtures/case.json is not a module: a test reads it, which no import shows');
  assert.equal(full(['lib/env.mjs']), "lib/env.mjs is in lib/test-names.mjs's imports, which every lane test runs first");
  assert.equal(full(['lib/add.mjs'], { share: 0.1 }), '2 of the 10 lane test files cover the change, above the 0.1 share that runs them all');
  assert.equal(full(['lib/add.mjs'], {}, { ...SYSTEM, 'ci/test/typed.test.ts': 'export {};\n' }), 'ci/test/typed.test.ts is a lane test the covering tests do not read');
  const throws = () => {
    throw new Error('no tree');
  };
  assert.equal(full(['lib/add.mjs'], { read: throws }), 'the covering tests could not be worked out: no tree');
});

const git = (/** @type {string} */ cwd, /** @type {string[]} */ ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const write = (/** @type {string} */ dir, /** @type {Record<string, string>} */ files) => {
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, P + file)), { recursive: true });
    fs.writeFileSync(path.join(dir, P + file), text);
  }
};
const SUITE_HELD = 'RT_TEST_COMMAND=none: the product cannot select its tests';
const TIERS = { scope: 'full', reason: SUITE_HELD, always: [], triggers: ['run-tests.sh'], lanes: { scope: 'affected', reason: 'RT_TEST_SCOPE in the environment' } };

/** The system's own tree on a car branch, `files` changed in its working tree. @param {Record<string, string>} files */
function car(files) {
  const dir = tmp('rt-1229-');
  git(dir, 'init', '-q', '-b', 'main');
  write(dir, SYSTEM);
  git(dir, 'add', '-A');
  git(dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-qm', 'base');
  const base = git(dir, 'rev-parse', 'HEAD');
  write(dir, files);
  const context = { head: base, base: { ref: 'origin/train/9.9', from: 'PR #1', mergeBase: base } };
  return (/** @type {string} */ label, tiers = TIERS) => select({ context, tiers, appDir: '.', root: dir, label });
}

test("#1229 select: a car's run narrows the system lanes though the product cannot select; any other run keeps them whole", () => {
  // protects: the queue's, a release's and a coverage build's runs staying full; a car's narrowing
  const pick = car({ 'lib/add.mjs': 'export const add = (a, b) => b + a;\n' });
  const ran = pick('car-1229');
  assert.deepEqual([ran.scope, ran.reason, ran.changed], ['full', SUITE_HELD, []]);
  assert.deepEqual(ran.lanes, { scope: 'affected', reason: `the tests that import, run or read it, and every unbounded one: ${P}lib/add.mjs; reach: no map (no test-reach.json is recorded on this machine)`, total: TOTAL, reviewer: [`${P}cloud-reviewer/test/add.test.mjs`], ci: [`${P}ci/test/add.test.mjs`] });
  assert.equal(lineOf(ran), `tests: full (${SUITE_HELD}); system lanes: affected (2 of ${TOTAL} files)`);
  assert.deepEqual(pick('release-queue').lanes, { scope: 'full', reason: 'the run is labelled "release-queue": only a car\'s run narrows the system\'s lanes' });
  assert.deepEqual(pick('').lanes, { scope: 'full', reason: "the run is labelled with no car: only a car's run narrows the system's lanes" });
  assert.deepEqual(pick('car-1229', { ...TIERS, lanes: { scope: 'full', reason: 'RT_TEST_SCOPE in the environment' } }).lanes, { scope: 'full', reason: 'RT_TEST_SCOPE=full in the environment' });
  assert.equal(pick('car-1229', { ...TIERS, lanes: undefined }).lanes, undefined, 'tiers that ask nothing of the lanes leave the selection as it was');

  const shell = car({ 'ci/run-tests.sh': 'echo\n' })('car-1229');
  assert.deepEqual(shell.lanes, { scope: 'full', reason: `${P}ci/run-tests.sh changed, and run-tests.sh makes a run full` });
  const fixture = car({ 'ci/test/fixtures/case.json': '{ "a": 1 }\n' })('car-1229');
  assert.deepEqual(fixture.lanes, { scope: 'full', reason: `${P}ci/test/fixtures/case.json is not a module: a test reads it, which no import shows` });
});

const REACHED = {
  ...SYSTEM,
  'lib/data-old.json': '{ "measured": true, "rows": [1, 2, 3, 4, 5, 6, 7, 8] }\n',
  'ci/test/helpers/list.mjs': "import fs from 'node:fs';\nexport const all = (dir) => fs.readdirSync(dir);\n",
  'ci/test/lists.test.mjs': "import { all } from './helpers/list.mjs';\nall('lib');\n",
  'cloud-reviewer/test/built.test.mjs': "import fs from 'node:fs';\nconst name = 'add';\nfs.readFileSync(`lib/${name}.mjs`);\n",
};
const UNBOUNDED = [`${P}ci/test/lists.test.mjs`, `${P}cloud-reviewer/test/built.test.mjs`];
const measured = (/** @type {string} */ p, /** @type {string} */ suite, /** @type {string[]} */ files) => ({ path: p, suite, component: null, target: null, files: [p, ...files], dirs: [], opaque: [], exit: 0, bounded: true });

/**
 * The system's tree measured at a commit, `after` committed since, `files` changed by a car; select with a map of `map`'s.
 * @param {{ after?: (dir: string) => void, files?: Record<string, string>, map?: (commit: string) => string | null }} o
 */
function mappedCar({ after = () => {}, files = { 'lib/other.mjs': 'export const other = 2;\n' }, map = (commit) => JSON.stringify({ version: 1, commit, recorded_at: '2026-11-24T00:00:00Z', tests: [measured('ci/test/lists.test.mjs', 'ci', ['ci/test/helpers/list.mjs', 'lib/data-old.json']), measured('cloud-reviewer/test/built.test.mjs', 'reviewer', ['lib/add.mjs'])] }) }) {
  const dir = tmp('rt-1512-');
  git(dir, 'init', '-q', '-b', 'main');
  write(dir, REACHED);
  git(dir, 'add', '-A');
  git(dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-qm', 'measured');
  const commit = git(dir, 'rev-parse', 'HEAD');
  after(dir);
  const base = git(dir, 'rev-parse', 'HEAD');
  write(dir, files);
  const reachFile = path.join(tmp('rt-1512-state-'), 'test-reach.json');
  const text = map(commit);
  if (text != null) fs.writeFileSync(reachFile, text);
  const context = { head: base, base: { ref: 'origin/train/9.9', from: 'PR #1', mergeBase: base } };
  return { commit, pick: (/** @type {string} */ label, tiers = TIERS) => select({ context, tiers, appDir: '.', root: dir, label, reachFile }) };
}

test("#1512 select: a car's run with a fresh map skips the unbounded tests the map bounds and the change does not reach", () => {
  // protects: a car's narrowed lanes dropping the measured unbounded tests, said in the reason, the line and the kept file
  const { commit, pick } = mappedCar({});
  const lanes = pick('car-1512').lanes;
  const reason = `the tests that import, run or read it, and every unbounded one the reach map keeps: ${P}lib/other.mjs; 2 unbounded tests skipped by the reach map of ${commit.slice(0, 8)}`;
  assert.deepEqual(lanes, { scope: 'affected', reason, total: 12, reviewer: [`${P}cloud-reviewer/test/other.test.mjs`], ci: [], reach: { commit, skipped: 2, kept: 0 } });
  assert.equal(lineOf(pick('car-1512')), `tests: full (${SUITE_HELD}); system lanes: affected (1 of 12 files, 2 unbounded skipped by reach)`);
  const added = mappedCar({ files: { 'lib/other.mjs': 'export const other = 2;\n', 'lib/new.mjs': 'export const n = 1;\n' }, map: (c) => JSON.stringify({ version: 1, commit: c, tests: [{ ...measured('ci/test/lists.test.mjs', 'ci', ['lib']) }] }) });
  assert.deepEqual(added.pick('car-1512').lanes?.scope === 'affected' && added.pick('car-1512').lanes.ci, [`${P}ci/test/lists.test.mjs`], "a car's new file under a folder the test tested keeps it");
  const kept = runScope({ text: JSON.stringify({ version: 1, scope: 'full', reason: SUITE_HELD, base: null, changed: [], always: [], lanes }), root: '/app', command: 'none', prefix: P, exists: () => true }).selection;
  assert.deepEqual(brief(kept)?.lanes?.reach, { commit, skipped: 2, kept: 0 }, "summary.json's selection keeps the counts");
  assert.equal(scopeText({ selection: brief(kept) }), `full (${SUITE_HELD}); system lanes affected, 1 of 12 files: reviewer 1, ci 0, 2 unbounded skipped by reach (${reason})`);
});

test('#1512 select: a map that is missing, unreadable, of another version or of a commit not in the repository keeps every unbounded test', () => {
  // protects: a regression riding to the queue because a stale, partial or foreign map dropped the test that would have caught it
  /** @type {[(commit: string) => string | null, string][]} */
  const cases = [
    [() => null, 'no test-reach.json is recorded on this machine'],
    [() => '{ "version": 1, "commit": ', 'test-reach.json cannot be read'],
    [(c) => JSON.stringify({ version: 2, commit: c, tests: [] }), 'test-reach.json is version 2, not 1'],
    [() => JSON.stringify({ version: 1, commit: '0123456789abcdef0123456789abcdef01234567', tests: [] }), 'its commit 0123456789ab is not in the checkout'],
  ];
  for (const [map, why] of cases) {
    const lanes = mappedCar({ map }).pick('car-1512').lanes;
    assert.deepEqual([lanes?.scope, lanes?.scope === 'affected' && [...lanes.reviewer, ...lanes.ci].toSorted()], ['affected', [`${P}cloud-reviewer/test/other.test.mjs`, ...UNBOUNDED].toSorted()], why);
    assert.match(String(lanes?.reason), new RegExp(`; reach: no map \\(${why.replace(/[.()]/g, '\\$&')}\\)$`), why);
    assert.equal(lanes && 'reach' in lanes, false, why);
  }
});

test('#1512 select: a measured dependency renamed after the map keeps its test when a later car changes an unrelated module', () => {
  // protects: a rename hiding the old path from the drift, so the map stands for a test whose reach moved
  const renamed = mappedCar({
    after: (dir) => {
      git(dir, 'mv', `${P}lib/data-old.json`, `${P}lib/data-new.json`);
      git(dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-qm', 'rename');
    },
  });
  const lanes = renamed.pick('car-1512').lanes;
  assert.deepEqual(lanes?.scope === 'affected' && [lanes.ci, lanes.reach], [[`${P}ci/test/lists.test.mjs`], { commit: renamed.commit, skipped: 1, kept: 1 }]);
});

test("#1512 select: the release queue's run and --release stay full with a map", () => {
  // protects: the map narrowing a run that must run every lane test
  const { pick } = mappedCar({});
  assert.deepEqual(pick('release-queue').lanes, { scope: 'full', reason: 'the run is labelled "release-queue": only a car\'s run narrows the system\'s lanes' });
  const release = { scope: 'full', reason: 'a release into main runs every test (--release)', always: [], triggers: [], lanes: { scope: 'full', reason: 'a release into main runs every test (--release)' } };
  assert.deepEqual(pick('car-1512', release).lanes, { scope: 'full', reason: 'a release into main runs every test (--release)' });
});

const RUN_TESTS = fs.readFileSync(path.join(systemRoot(), 'ci/run-tests.sh'), 'utf8');
function block(/** @type {string} */ open, /** @type {string} */ close) {
  const lines = RUN_TESTS.split('\n');
  const from = lines.indexOf(open);
  const to = lines.findIndex((l, i) => i > from && l === close);
  assert.ok(from >= 0 && to > from, open);
  return lines.slice(from, to + 1).join('\n');
}
const AFFECTED_LANES = { scope: 'affected', reason: 'the tests that import it: lib/add.mjs', total: TOTAL, reviewer: ['rational-trains/cloud-reviewer/test/add.test.mjs'], ci: [] };

/** run-tests.sh's selection and system_lane, `node --test` printing its files. */
function lanesRun(/** @type {Record<string, unknown> | null} */ selection, coverage = '0', systemLanes = 'run') {
  const dir = tmp('rt-1229-sh-');
  for (const d of ['report', 'app', 'rational-trains/ci/test', 'rational-trains/cloud-reviewer/test']) fs.mkdirSync(path.join(dir, d), { recursive: true });
  fs.mkdirSync(path.join(dir, 'cloud-reviewer/test'), { recursive: true });
  for (const f of ['rational-trains/cloud-reviewer/test/add.test.mjs', 'cloud-reviewer/test/add.test.mjs']) fs.writeFileSync(path.join(dir, f), 'export {};\n');
  if (selection) fs.writeFileSync(path.join(dir, 'rational-trains/ci/test-selection.json'), JSON.stringify(selection));
  const select = block('vitest_mode=(run)', '[ "${#related[@]}" -gt 0 ] && vitest_mode=(related ${related[@]+"${related[@]}"} --run)').replace('node $rt/ci/run-scope.mjs', `node ${JSON.stringify(path.join(systemRoot(), 'ci/run-scope.mjs'))}`);
  const lane = block('system_lane() { # system_lane <name> <test dir>', '}').replace('node --test --import ./$rt/lib/test-names.mjs', "printf '%s\\n'").replace('node ./$rt/ci/v8-lcov.mjs', 'true');
  const body = `set -uo pipefail\nsrc=${JSON.stringify(dir)}\nrt=rational-trains\napp=app\nsuite_command=none\nsuite_report=\nsystem_lanes=${systemLanes}\n${select}\n${lane}\nsystem_lane reviewer $rt/cloud-reviewer/test\nsystem_lane ci $rt/ci/test\n`;
  const out = spawnSync('bash', ['-c', body], { cwd: dir, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: dir, VITEST_COVERAGE: coverage } });
  assert.equal(out.status, 0, out.stderr);
  const read = (/** @type {string} */ f) => fs.readFileSync(path.join(dir, 'report', f), 'utf8').trim();
  return { reviewer: read('reviewer.txt'), ci: read('ci.txt'), ciStatus: read('ci.status'), kept: JSON.parse(read('test-selection.json')) };
}

test('#1229 run-tests.sh: an affected lane runs its files alone, an empty one nothing; full, coverage or skip run the globs', () => {
  // protects: the selection reaching node --test in both lanes, and a coverage build never narrowed
  const FULL = { version: 1, scope: 'full', reason: SUITE_HELD, base: null, changed: [], always: [] };
  const narrowed = lanesRun({ ...FULL, lanes: AFFECTED_LANES });
  assert.equal(narrowed.reviewer, 'rational-trains/cloud-reviewer/test/add.test.mjs');
  assert.deepEqual([narrowed.ci, narrowed.ciStatus], ['affected: no test file of this lane covers the change\nℹ tests 0\nℹ pass 0\nℹ fail 0', '0']);
  assert.deepEqual(narrowed.kept.lanes, AFFECTED_LANES);
  const globs = (/** @type {string} */ lane) => `rational-trains/${lane}/test/*.test.mjs\nrational-trains/${lane}/test/*.test.ts`;
  for (const [selection, coverage, skip, lanesKept] of [
    [{ ...FULL, lanes: { scope: 'full', reason: 'a release' } }, '0', 'run', { scope: 'full', reason: 'a release' }],
    [{ ...FULL, lanes: AFFECTED_LANES }, '1', 'run', { scope: 'full', reason: 'a coverage build runs every test' }],
    [{ ...FULL, lanes: AFFECTED_LANES }, '0', 'skip', undefined],
    [{ ...FULL, lanes: { ...AFFECTED_LANES, ci: 'x' } }, '0', 'run', { scope: 'full', reason: "the selection's system lanes cannot be read" }],
    [{ ...FULL, lanes: { ...AFFECTED_LANES, ci: ['rational-trains/ci/test/gone.test.mjs'] } }, '0', 'run', { scope: 'full', reason: 'rational-trains/ci/test/gone.test.mjs, which the selection names, is no lane test of this tree' }],
    [{ ...FULL, lanes: { ...AFFECTED_LANES, reviewer: ['cloud-reviewer/test/add.test.mjs'] } }, '0', 'run', { scope: 'full', reason: 'cloud-reviewer/test/add.test.mjs, which the selection names, is no lane test of this tree' }],
    [null, '0', 'run', undefined],
  ]) {
    const r = lanesRun(/** @type {any} */ (selection), /** @type {string} */ (coverage), /** @type {string} */ (skip));
    assert.deepEqual([r.reviewer, r.ci, r.kept.lanes], [globs('cloud-reviewer'), globs('ci'), lanesKept], JSON.stringify([selection, coverage, skip]));
  }
  assert.deepEqual(runScope({ text: JSON.stringify({ ...FULL, lanes: AFFECTED_LANES }), root: '/app', command: 'none', prefix: 'rational-trains/' }), { selection: { ...FULL, lanes: AFFECTED_LANES }, related: [] });
});

const KEPT = { version: 1, scope: 'full', reason: SUITE_HELD, base: null, changed: [], always: [], lanes: { scope: 'affected', reason: 'the tests that import it: lib/add.mjs', total: TOTAL, reviewer: ['cloud-reviewer/test/add.test.mjs', 'cloud-reviewer/test/other.test.mjs'], ci: ['ci/test/add.test.mjs'] } };
const BRIEF = { scope: 'full', reason: SUITE_HELD, testFiles: null, lanes: { scope: 'affected', reason: KEPT.lanes.reason, total: TOTAL, reviewer: 2, ci: 1 } };

test('#1229 the report says which lanes ran affected, with how many files and why', () => {
  // protects: a narrowed run read as the whole suite's
  const dir = tmp('rt-1229-report-');
  fs.writeFileSync(path.join(dir, 'test-selection.json'), JSON.stringify(KEPT));
  fs.writeFileSync(path.join(dir, 'reviewer.txt'), 'ℹ tests 5\nℹ pass 5\nℹ fail 0\n');
  fs.writeFileSync(path.join(dir, 'ci.txt'), 'ℹ tests 2\nℹ pass 2\nℹ fail 0\n');
  const env = { LINT_STATUS: '0', FORMAT_STATUS: '0', TYPECHECK_STATUS: '0', REVIEWER_STATUS: '0', CI_STATUS: '0', SERVICES_STATUS: 'absent', VITEST_STATUS: 'none', SUITE_COMMAND: 'none', RUN_SECONDS: '60', RUN_DIR: 'run-1' };
  const s = summarise(dir, env, { baselineDir: tmp('rt-1229-baseline-'), changed: null, release: false, typingContext: null });
  assert.deepEqual(s.selection, BRIEF);
  assert.deepEqual([s.reviewer.selected, s.ci.selected], [2, 1]);
  const words = `full (${SUITE_HELD}); system lanes affected, 3 of ${TOTAL} files: reviewer 2, ci 1 (${KEPT.lanes.reason})`;
  assert.equal(scopeText(s), words);
  const lines = summaryLines(s);
  assert.ok(lines.includes(`   TESTS ${words}`), lines.join('\n'));
  assert.match(lines[0], /reviewer lane 5 pass, 0 fail \(affected, 2 files\); runner lane 2 pass, 0 fail \(affected, 1 file\);/);
  assert.equal(scopeText({ selection: brief({ ...KEPT, lanes: { scope: 'full', reason: SUITE_HELD } }) }), `full (${SUITE_HELD})`, 'a reason said once');
});

test('#1229 the journal: narrowed lanes make the row affected, build and wrapper alike; legacy rows read as before', () => {
  // protects: the suite's health figures, which count full runs only
  const summary = { verdict: 'PASSED', run: 'run-1', suite: { command: 'none', report: 'none', ran: false }, files: { total: 0, failed: 0 }, vitest: { status: null, wroteReport: false }, selection: BRIEF };
  const columns = (/** @type {any} */ row) => [row.scope, row.files_selected];
  assert.deepEqual(columns(runRow(summary, { selection: KEPT })), ['affected', 3], "the build reads run-scope's file, the lists");
  assert.deepEqual(columns(wrapperRow({ ...summary, exit: 0 })), ['affected', 3], "the wrapper reads the summary's counts");
  assert.deepEqual(columns(wrapperRow({ run: 'run-2', exit: 1, selection: { ...BRIEF, lanes: { ...BRIEF.lanes, ci: null } } })), ['affected', null], 'an unknown count stays unknown');
  assert.deepEqual(columns(runRow({ ...summary, suite: undefined, files: { total: 4 }, vitest: { wroteReport: true } }, { selection: { ...KEPT, scope: 'affected' } })), ['affected', 7], "a suite's files beside the lanes'");
  assert.deepEqual(columns(runRow({ ...summary, selection: null }, { selection: { ...KEPT, lanes: { scope: 'full', reason: 'x' } } })), ['full', null]);
  assert.deepEqual(columns(runRow({ ...summary, files: { total: 3 }, vitest: { wroteReport: true }, suite: undefined }, { selection: { scope: 'affected', reason: 'a car' } })), ['affected', 3], 'no lanes: as before');

  const dir = tmp('rt-1229-rows-');
  fs.writeFileSync(path.join(dir, 'summary.json'), JSON.stringify(summary));
  fs.writeFileSync(path.join(dir, 'test-selection.json'), JSON.stringify(KEPT));
  assert.deepEqual(columns(rowsFor({ report: dir, run: 'run-1', recordedAt: '2026-11-18T00:00:00Z' }).runs[0]), ['affected', 3]);
});
