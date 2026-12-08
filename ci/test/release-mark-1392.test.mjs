// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { productRoot, systemPrefix, systemRoot } from '../../lib/system-root.mjs';

import { CONTEXT_ENV, CONTEXT_FILE, buildContext, formatBaseline, listTools, readBaseline, readContextFile, runContext, verdict, BASELINE_DIRS } from '../static/ratchet.mjs';
import { summarise } from '../report.mjs';

const root = productRoot();
const REPORT = path.join(systemRoot(), 'ci/report.mjs');
const RATCHET = path.join(systemRoot(), 'ci/static/ratchet.mjs');
const AT_ROOT = path.join(root, CONTEXT_FILE);

const made = [];
function scratch(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  made.push(dir);
  return dir;
}
after(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});

function greenReport(dir) {
  const vitest = { numTotalTests: 1, numPassedTests: 1, numFailedTests: 0, numPendingTests: 0, numTodoTests: 0, startTime: 1000, testResults: [{ name: '/app/apps/web/src/test/a.test.js', status: 'passed', startTime: 1000, endTime: 2000, assertionResults: [{ fullName: 'a', status: 'passed' }] }] };
  fs.writeFileSync(path.join(dir, 'vitest.json'), JSON.stringify(vitest));
  for (const name of ['lint', 'typecheck', 'reviewer', 'ci', 'services']) fs.writeFileSync(path.join(dir, `${name}.txt`), '');
  return { LINT_STATUS: '0', FORMAT_STATUS: '0', TYPECHECK_STATUS: '0', REVIEWER_STATUS: '0', CI_STATUS: '0', SERVICES_STATUS: '0', VITEST_STATUS: '0', RUN_SECONDS: '100' };
}

const writeResult = (reportDir, tool, rules) => {
  fs.mkdirSync(path.join(reportDir, 'static'), { recursive: true });
  fs.writeFileSync(path.join(reportDir, 'static', `${tool}.json`), JSON.stringify({ status: 'ok', rules: Object.fromEntries(Object.entries(rules).map(([rule, count]) => [rule, { count }])) }));
};

/** A run with slack against a scratch baseline: duplicated-lines paid down 1080 → 1004, nothing above. */
function slackStage() {
  const dir = scratch('r1392-');
  const baselineDir = path.join(dir, 'baseline');
  const reportDir = path.join(dir, 'report');
  fs.mkdirSync(baselineDir, { recursive: true });
  fs.writeFileSync(path.join(baselineDir, 'standin.json'), formatBaseline({ tool: 'standin', mode: 'enforce', note: null, reportOnly: {}, rules: { 'duplicated-lines': 1080 } }));
  fs.mkdirSync(path.join(reportDir, 'static'), { recursive: true });
  fs.writeFileSync(path.join(reportDir, 'static', 'standin.json'), JSON.stringify({ status: 'ok', rules: { 'duplicated-lines': { count: 1004, places: ['src/b.js:1'] } } }));
  return { dir, baselineDir, reportDir, env: greenReport(reportDir) };
}

function realSlackStage() {
  const reportDir = scratch('r1392-real-');
  for (const tool of listTools(BASELINE_DIRS)) {
    const b = readBaseline(BASELINE_DIRS, tool);
    const rule = Object.keys(b.rules).find((r) => b.rules[r] > 0);
    if (b.mode !== 'enforce' || !rule) continue;
    writeResult(reportDir, tool, { ...b.rules, [rule]: b.rules[rule] - 1 });
    if (verdict({ reportDir, release: true }).verdict === 'FAILED' && verdict({ reportDir }).verdict === 'PASSED') return { reportDir, env: greenReport(reportDir), tool, rule };
    fs.rmSync(path.join(reportDir, 'static', `${tool}.json`));
  }
  throw new Error('no enforced rule above 0 in the real baselines to make slack with');
}

function withContextAtRoot(fn) {
  const planted = !fs.existsSync(AT_ROOT);
  if (planted) fs.writeFileSync(AT_ROOT, `${JSON.stringify({ version: 1, base: { ref: 'origin/main', mergeBase: 'abc' }, files: ['src/b.js'], release: true }, null, 2)}\n`);
  try {
    return fn({ planted, there: readContextFile(AT_ROOT) });
  } finally {
    if (planted) fs.rmSync(AT_ROOT, { force: true });
  }
}

const laneEnv = (extra = {}) => {
  const env = { ...process.env };
  delete env[CONTEXT_ENV];
  // The checkout's RT_GATES never reaches the stand-in tool: with the facts off every tool is gated (#878).
  return { ...env, RT_PRODUCT_FACTS: 'off', ...extra };
};

test('a marked context at the root reaches no fixture: summarise, report.mjs and the ratchet, naming none, judge the run as a car', () => {
  withContextAtRoot(({ planted, there }) => {
    if (planted) assert.deepEqual(there, { changed: { files: ['src/b.js'], base: { ref: 'origin/main', mergeBase: 'abc' } }, release: true }, 'the planted context is marked and names a changed file');
    assert.deepEqual(runContext(laneEnv()), { changed: null, release: false }, 'the lane names no context: none is read');

    const s = slackStage();
    const summary = summarise(s.reportDir, s.env, { baselineDir: s.baselineDir });
    assert.equal(summary.verdict, 'PASSED', 'slack passes a run that is not a release');
    assert.equal(summary.staticAnalysis.release, false);
    assert.equal(summary.staticAnalysis.changedKnown, false, "the root's changed files reach no fixture either");

    const cli = spawnSync(process.execPath, [RATCHET, '--report', s.reportDir, '--baseline', s.baselineDir], { encoding: 'utf8', env: laneEnv() });
    assert.equal(cli.status, 0, cli.stdout + cli.stderr);
    assert.match(cli.stdout, /the baseline can be lowered \(duplicated-lines 1080 → 1004\)/);
    assert.doesNotMatch(cli.stdout, /leaves no slack/);

    const r = realSlackStage();
    const run = spawnSync(process.execPath, [REPORT, r.reportDir], { encoding: 'utf8', env: laneEnv(r.env) });
    assert.equal(run.status, 0, run.stderr);
    assert.equal(fs.readFileSync(path.join(r.reportDir, 'status'), 'utf8'), '0\n', `${r.tool} · ${r.rule} one below its baseline passes a run that names no context`);
    assert.equal(JSON.parse(fs.readFileSync(path.join(r.reportDir, 'summary.json'), 'utf8')).staticAnalysis.release, false);
  });
});

test("the run's own report gets the mark from the file STATIC_CONTEXT names", () => {
  const dir = scratch('r1392-ctx-');
  const marked = path.join(dir, 'marked.json');
  fs.writeFileSync(marked, JSON.stringify({ version: 1, base: { ref: 'origin/main', mergeBase: 'abc' }, files: ['src/b.js', 7], release: true }));
  const unmarked = path.join(dir, 'unmarked.json');
  fs.writeFileSync(unmarked, JSON.stringify({ version: 1, files: ['src/b.js'] }));
  const broken = path.join(dir, 'broken.json');
  fs.writeFileSync(broken, 'not json');
  const errorOnly = path.join(dir, 'error.json');
  fs.writeFileSync(errorOnly, JSON.stringify({ version: 1, error: 'no merge base to compare with', release: true }));

  assert.deepEqual(runContext({ [CONTEXT_ENV]: marked }), { changed: { files: ['src/b.js'], base: { ref: 'origin/main', mergeBase: 'abc' } }, release: true });
  assert.deepEqual(runContext({ [CONTEXT_ENV]: unmarked }), { changed: { files: ['src/b.js'], base: null }, release: false });
  assert.deepEqual(runContext({ [CONTEXT_ENV]: path.join(dir, 'none.json') }), { changed: null, release: false });
  assert.deepEqual(runContext({ [CONTEXT_ENV]: broken }), { changed: null, release: false });
  assert.deepEqual(runContext({ [CONTEXT_ENV]: errorOnly }), { changed: null, release: true }, 'a mark without the changed files is still a release');
  assert.deepEqual(runContext({ [CONTEXT_ENV]: '' }), { changed: null, release: false });

  const s = slackStage();
  const failed = summarise(s.reportDir, { ...s.env, [CONTEXT_ENV]: marked }, { baselineDir: s.baselineDir });
  assert.equal(failed.verdict, 'FAILED', 'a release run with slack fails');
  assert.equal(failed.staticAnalysis.release, true);
  assert.equal(failed.staticAnalysis.changedKnown, true);
  assert.equal(summarise(s.reportDir, { ...s.env, [CONTEXT_ENV]: unmarked }, { baselineDir: s.baselineDir }).verdict, 'PASSED', 'a car run with slack passes');
  assert.equal(summarise(s.reportDir, { ...s.env, [CONTEXT_ENV]: marked }, { baselineDir: s.baselineDir, release: false }).verdict, 'PASSED', 'an option the caller passes still wins');

  const cli = spawnSync(process.execPath, [RATCHET, '--report', s.reportDir, '--baseline', s.baselineDir], { encoding: 'utf8', env: laneEnv({ [CONTEXT_ENV]: marked }) });
  assert.equal(cli.status, 1, cli.stdout + cli.stderr);
  assert.match(cli.stdout, /^!! standin · duplicated-lines: 1004 findings, and the baseline still allows 1080: a release into main leaves no slack$/m);

  const r = realSlackStage();
  const run = spawnSync(process.execPath, [REPORT, r.reportDir], { encoding: 'utf8', env: laneEnv({ ...r.env, [CONTEXT_ENV]: marked }) });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(fs.readFileSync(path.join(r.reportDir, 'status'), 'utf8'), '1\n', `${r.tool} · ${r.rule} one below its baseline fails a release run`);
  assert.equal(JSON.parse(fs.readFileSync(path.join(r.reportDir, 'summary.json'), 'utf8')).staticAnalysis.release, true);
});

test('run-tests.sh sets STATIC_CONTEXT on the ratchet and the report alone, never exported', () => {
  const script = fs.readFileSync(path.join(systemRoot(), 'ci/run-tests.sh'), 'utf8');
  const statements = script
    .replace(/\\\n/g, ' ')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'));
  const naming = statements.filter((l) => l.includes(CONTEXT_ENV));
  assert.equal(naming.length, 2, naming.join('\n'));
  const assignment = `${CONTEXT_ENV}=$rt/${CONTEXT_FILE.slice(systemPrefix().length)} `;
  const ratchet = 'node $rt/ci/static/ratchet.mjs --report "$src/report"';
  assert.ok(naming[0].replace(/^RT_GATES=\$\{RUN_GATES:-\} /, '').startsWith(`${assignment}${ratchet}`), naming[0]);
  const report = 'node $rt/ci/report.mjs "$src/report"';
  assert.ok(naming[1].includes(` ${assignment}`) && naming[1].indexOf(` ${assignment}`) < naming[1].indexOf(report), naming[1]);
  assert.match(naming[1], /^LINT_STATUS=/, 'the report statement starts with its prefixes, not a command');
  assert.doesNotMatch(script, /^\s*(export\s+STATIC_CONTEXT|set\s+-[a-z]*a)/m, 'never exported, nor every variable');
  const wrapper = fs.readFileSync(path.join(systemRoot(), 'ci/cloud-test.sh'), 'utf8');
  assert.ok(wrapper.includes(`--out "$tmp/extra/$rt/${CONTEXT_FILE.slice(systemPrefix().length)}"`), 'cloud-test.sh writes the context there');
  assert.ok(wrapper.includes(`--mark-release "$tmp/extra/$rt/${CONTEXT_FILE.slice(systemPrefix().length)}"`), 'and marks it there');
});

test('a release run whose baselines only went down passes; a raise without approval fails it', () => {
  const repo = scratch('r1704-');
  const git = (args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const baselineDir = path.join(repo, '.rational/baseline');
  const setRules = (rules) => fs.writeFileSync(path.join(baselineDir, 'standin.json'), formatBaseline({ tool: 'standin', mode: 'enforce', note: null, reportOnly: {}, rules }));
  fs.mkdirSync(baselineDir, { recursive: true });
  setRules({ 'duplicated-lines': 1080, complexity: 3 });
  git(['init', '-q', '-b', 'main']);
  git(['add', '-A']);
  git(['commit', '-q', '-m', 'main']);
  const mergeBase = git(['rev-parse', 'HEAD']).trim();
  const reportDir = scratch('r1704-report-');
  const env = greenReport(reportDir);
  const marked = () => {
    const file = path.join(scratch('r1704-ctx-'), 'static-context.json');
    fs.writeFileSync(file, JSON.stringify(buildContext({ flagContext: { base: { ref: 'origin/main', mergeBase } }, git, root: repo, baselineDirs: [baselineDir] })));
    assert.equal(spawnSync(process.execPath, [RATCHET, '--mark-release', file], { encoding: 'utf8', env: laneEnv() }).status, 0);
    return file;
  };

  setRules({ 'duplicated-lines': 1004, complexity: 3 });
  git(['commit', '-q', '-am', 'v0.5.34.3 release']);
  writeResult(reportDir, 'standin', { 'duplicated-lines': 1004, complexity: 3 });
  const lowered = marked();
  assert.deepEqual(readContextFile(lowered).changed.raises, []);
  const passed = summarise(reportDir, { ...env, [CONTEXT_ENV]: lowered }, { baselineDir });
  assert.deepEqual([passed.verdict, passed.staticAnalysis.release], ['PASSED', true]);

  setRules({ 'duplicated-lines': 1004, complexity: 4 });
  git(['commit', '-q', '-am', 'a raise nobody approved']);
  writeResult(reportDir, 'standin', { 'duplicated-lines': 1004, complexity: 4 });
  const failed = summarise(reportDir, { ...env, [CONTEXT_ENV]: marked() }, { baselineDir });
  assert.equal(failed.verdict, 'FAILED');
  assert.match(failed.staticAnalysis.tools[0].reason, /raises complexity 3 → 4 over the merge base's with no approval/);
});
