// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { buildContext, formatBaseline, isApproval, logLines, readContextFile, verdict } from '../static/ratchet.mjs';
import { summarise, summaryLines } from '../report.mjs';

const APPROVAL = 'https://github.com/example-owner/example-repo/issues/1704#issuecomment-4242';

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

test('a raised baseline holds only with the approval trailer on its commit', () => {
  const repo = scratch('static-raise-');
  const git = (args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const product = path.join(repo, '.rational/baseline');
  const system = path.join(repo, 'rational-trains/ci/static/system-baseline');
  const baselineDirs = [product, system];
  const write = (dir, tool, rules, reportOnly = {}, mode = 'enforce') => {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${tool}.json`), formatBaseline({ tool, mode, note: null, rules, reportOnly }));
  };
  const commit = (...message) => {
    git(['add', '-A']);
    git(['commit', '-q', ...message.flatMap((m) => ['-m', m])]);
  };
  write(product, 'standin', { complexity: 1, lines: 10 }, { clones: 'counted, not held' });
  write(system, 'rt-standin', { 'max-lines': 1 });
  fs.writeFileSync(path.join(repo, 'a.js'), '// a\n');
  git(['init', '-q', '-b', 'main']);
  commit('base');
  const mergeBase = git(['rev-parse', 'HEAD']).trim();

  const reportDir = path.join(repo, 'report');
  const found = (tool, rules) => {
    fs.mkdirSync(path.join(reportDir, 'static'), { recursive: true });
    fs.writeFileSync(path.join(reportDir, 'static', `${tool}.json`), JSON.stringify({ status: 'ok', rules: Object.fromEntries(Object.entries(rules).map(([rule, n]) => [rule, { count: n, places: [] }])) }));
  };
  fs.writeFileSync(path.join(repo, '.gitignore'), 'report/\n');
  const context = () => buildContext({ flagContext: { base: { ref: 'origin/train/0.5.34.3', mergeBase } }, git, root: repo, baselineDirs });
  const judge = () => verdict({ reportDir, baselineDir: baselineDirs, changed: context() });
  found('rt-standin', { 'max-lines': 1 });

  write(product, 'standin', { complexity: 1, lines: 8 }, { clones: 'counted, not held' });
  found('standin', { complexity: 1, lines: 8, clones: 50 });
  commit('lower the lines');
  assert.deepEqual(context().raises, []);
  assert.equal(judge().verdict, 'PASSED');

  write(product, 'standin', { complexity: 2, lines: 8 }, { clones: 'counted, not held' });
  found('standin', { complexity: 2, lines: 8, clones: 50 });
  assert.deepEqual(context().raises, [{ file: '.rational/baseline/standin.json', tool: 'standin', rule: 'complexity', before: 1, after: 2, approved: false, approval: null, why: 'uncommitted' }]);
  let v = judge();
  assert.equal(v.verdict, 'FAILED');
  const [t] = v.tools.filter((x) => x.tool === 'standin');
  assert.deepEqual([t.state, t.failed, v.counts.invalid, v.counts.unapproved], ['invalid', true, 1, 1]);
  const said = logLines(v).join('\n');
  assert.match(said, /^== static analysis: FAILED: 1 baseline raised with no approval, 1 ran$/m);
  assert.match(said, /^!! standin: a raise with no approval fails the run: \.rational\/baseline\/standin\.json raises complexity 1 → 2 \(not committed\) over the merge base's with no approval: .*the trailer "Ratchet-Raise-Approved: <the link to the approving comment>" on the commit of this branch that raises it \(ratchet\.mjs --update standin --raise --approved <link> prints it\)$/m);

  commit('raise complexity');
  assert.deepEqual(context().raises.map((r) => [r.rule, r.approved, r.why]), [['complexity', false, 'no trailer']]);
  git(['commit', '-q', '--amend', '-m', 'raise complexity', '-m', 'Ratchet-Raise-Approved: https://github.com/someone-else/repo/issues/1#issuecomment-1']);
  assert.equal(judge().verdict, 'FAILED', "another repository's comment approves nothing");

  git(['commit', '-q', '--amend', '-m', 'raise complexity', '-m', `Ratchet-Raise-Approved: ${APPROVAL}`]);
  assert.deepEqual(context().raises, [{ file: '.rational/baseline/standin.json', tool: 'standin', rule: 'complexity', before: 1, after: 2, approved: true, approval: APPROVAL }]);
  assert.equal(judge().verdict, 'PASSED');
  const file = path.join(repo, 'context.json');
  fs.writeFileSync(file, JSON.stringify(context()));
  assert.deepEqual(readContextFile(file).changed.raises.map((r) => [r.rule, r.approved]), [['complexity', true]]);
  assert.equal(summarise(reportDir, greenReport(reportDir), { baselineDir: baselineDirs, changed: readContextFile(file).changed }).verdict, 'PASSED');

  write(product, 'standin', { complexity: 2, lines: 8, 'new-rule': 3 }, { clones: 'counted, not held' });
  commit('a rule nobody approved');
  write(product, 'standin', { complexity: 2, lines: 7, 'new-rule': 3 }, { clones: 'counted, not held' });
  commit('lower the lines', `Ratchet-Raise-Approved: ${APPROVAL}`);
  assert.deepEqual(
    context().raises.map((r) => [r.rule, r.approved, r.why ?? null]),
    [
      ['complexity', true, null],
      ['new-rule', false, 'no trailer'],
    ]
  );

  write(product, 'standin', { complexity: 3, lines: 8 }, { clones: 'counted, not held' });
  found('standin', { complexity: 3, lines: 8, clones: 50 });
  assert.deepEqual(context().raises.map((r) => [r.rule, r.before, r.after, r.approved, r.why]), [['complexity', 1, 3, false, 'uncommitted']]);
  fs.writeFileSync(file, JSON.stringify(context()));
  const summary = summarise(reportDir, greenReport(reportDir), { baselineDir: baselineDirs, changed: readContextFile(file).changed });
  assert.equal(summary.verdict, 'FAILED');
  assert.match(summaryLines(summary).join('\n'), /STATIC standin: .*raises complexity 1 → 3 \(not committed\)/);
  write(product, 'standin', { complexity: 2, lines: 8 }, { clones: 'counted, not held' });
  found('standin', { complexity: 2, lines: 8, clones: 50 });

  write(system, 'rt-standin', { 'max-lines': 2 });
  write(product, 'standin', { complexity: 2, lines: 8, clones: 50 });
  found('rt-standin', { 'max-lines': 2 });
  commit('raise the system');
  v = judge();
  assert.equal(v.verdict, 'FAILED');
  assert.deepEqual(context().raises.map((r) => [r.tool, r.rule, r.before, r.after, r.approved]), [['standin', 'complexity', 1, 2, true], ['rt-standin', 'max-lines', 1, 2, false]]);
  assert.deepEqual(v.tools.filter((x) => x.failed).map((x) => x.tool), ['rt-standin']);
  assert.match(logLines(v).join('\n'), /rational-trains\/ci\/static\/system-baseline\/rt-standin\.json raises max-lines 1 → 2 over the merge base's with no approval/);

  git(['commit', '-q', '--amend', '-m', 'raise the system', '-m', `Ratchet-Raise-Approved: ${APPROVAL}`]);
  fs.renameSync(path.join(product, 'standin.json'), path.join(system, 'standin.json'));
  write(product, 'fresh', { x: 1 });
  commit('move and add');
  assert.deepEqual(context().raises.map((r) => [r.file, r.rule, r.before, r.after, r.approved]).sort(), [
    ['rational-trains/ci/static/system-baseline/rt-standin.json', 'max-lines', 1, 2, true],
    ['rational-trains/ci/static/system-baseline/standin.json', 'complexity', 1, 2, true],
  ]);

  write(system, 'standin', { complexity: 2, clones: 50 }, { lines: 'not held any more' });
  write(system, 'rt-standin', { 'max-lines': 2 }, {}, 'report');
  const unheld = context().raises.filter((r) => !r.approved);
  assert.deepEqual(
    unheld.map((r) => [r.tool, r.rule, r.before, r.after, r.unheld, r.why]),
    [
      ['rt-standin', '(mode)', 0, null, 'the mode, enforce → report', 'uncommitted'],
      ['standin', 'lines', 10, null, 'moved under reportOnly', 'uncommitted'],
    ]
  );
  fs.writeFileSync(file, JSON.stringify(context()));
  assert.equal(readContextFile(file).changed.raises.length, 3, 'a rule no longer held is read back too (complexity, lines, the mode)');
  v = verdict({ reportDir, baselineDir: baselineDirs, changed: readContextFile(file).changed });
  assert.deepEqual(v.tools.filter((x) => x.failed).map((x) => x.tool), ['rt-standin', 'standin']);
  assert.match(logLines(v).join('\n'), /rt-standin\.json raises the mode, enforce → report \(not committed\) over the merge base's/);
  assert.match(logLines(v).join('\n'), /standin\.json raises lines 10 → not held \(moved under reportOnly\) \(not committed\)/);
  commit('the system is report only', `Ratchet-Raise-Approved: ${APPROVAL}`);
  assert.deepEqual(context().raises.filter((r) => !r.approved), [], 'the commit that unheld them carries the approval');
  write(system, 'standin', { complexity: 2, clones: 50, lines: 20 });
  write(system, 'rt-standin', { 'max-lines': 9 });
  commit('held again, higher');
  assert.deepEqual(
    context()
      .raises.filter((r) => !r.approved)
      .map((r) => [r.tool, r.rule, r.before, r.after]),
    [
      ['rt-standin', 'max-lines', 1, 9],
      ['standin', 'lines', 10, 20],
    ]
  );

  assert.deepEqual(buildContext({ flagContext: null, git, root: repo, baselineDirs }), { version: 1, error: 'no merge base to compare with' });

  const repoUrl = 'https://github.com/example-owner/example-repo';
  for (const ok of ['/issues/1#issuecomment-2', '/pull/3#discussion_r4', '/pull/3#pullrequestreview-5', '/discussions/6#discussioncomment-7']) assert.equal(isApproval(`${repoUrl}${ok}`, repoUrl), true, ok);
  for (const bad of ['/issues/1', '/issues/1#issue-2', '/commit/abc#issuecomment-2', '/issues/1#issuecomment-2 and more']) assert.equal(isApproval(`${repoUrl}${bad}`, repoUrl), false, bad);
  assert.equal(isApproval(null, repoUrl), false);
});

test('a deleted or relocated baseline, or an approval on top of an unapproved raise, is held', () => {
  const repo = scratch('static-raise-1803-');
  const git = (args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const product = path.join(repo, '.rational/baseline');
  const system = path.join(repo, 'rational-trains/ci/static/system-baseline');
  const write = (dir, tool, rules) => {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${tool}.json`), formatBaseline({ tool, mode: 'enforce', note: null, rules, reportOnly: {} }));
  };
  const commit = (...message) => {
    git(['add', '-A']);
    git(['commit', '-q', ...message.flatMap((m) => ['-m', m])]);
  };
  const SECOND = 'https://github.com/example-owner/example-repo/pull/1803#pullrequestreview-77';
  write(product, 'standin', { complexity: 1, lines: 10 });
  write(product, 'quiet', {});
  write(system, 'rt-standin', { 'max-lines': 1 });
  fs.writeFileSync(path.join(repo, 'rational-trains.product.conf'), 'RT_STATIC_BASELINES=.rational/baseline\n');
  fs.writeFileSync(path.join(repo, '.gitignore'), 'report/\n');
  git(['init', '-q', '-b', 'main']);
  commit('base');
  const mergeBase = git(['rev-parse', 'HEAD']).trim();
  const reportDir = path.join(repo, 'report');
  fs.mkdirSync(path.join(reportDir, 'static'), { recursive: true });
  const found = (tool, rules) => fs.writeFileSync(path.join(reportDir, 'static', `${tool}.json`), JSON.stringify({ status: 'ok', rules: Object.fromEntries(Object.entries(rules).map(([rule, n]) => [rule, { count: n, places: [] }])) }));
  let baselineDirs = [product, system];
  const raises = () => buildContext({ flagContext: { base: { ref: 'origin/train/0.5.34.3', mergeBase } }, git, root: repo, baselineDirs }).raises;
  const judge = () => verdict({ reportDir, baselineDir: baselineDirs, changed: { files: [], raises: raises() } });
  found('quiet', {});
  found('rt-standin', { 'max-lines': 1 });

  write(product, 'standin', { complexity: 2, lines: 10 });
  commit('raise complexity', `Ratchet-Raise-Approved: ${APPROVAL}`);
  write(product, 'standin', { complexity: 3, lines: 10 });
  commit('raise it again', `Ratchet-Raise-Approved: ${SECOND}`);
  assert.deepEqual(raises(), [{ file: '.rational/baseline/standin.json', tool: 'standin', rule: 'complexity', before: 1, after: 3, approved: true, approval: SECOND }]);
  write(product, 'standin', { complexity: 4, lines: 10 });
  commit('raise with no approval');
  write(product, 'standin', { complexity: 5, lines: 10 });
  commit('approve on top', `Ratchet-Raise-Approved: ${APPROVAL}`);
  found('standin', { complexity: 5, lines: 10 });
  assert.deepEqual(raises().map((r) => [r.rule, r.before, r.after, r.approved, r.why]), [['complexity', 1, 5, false, 'no trailer']]);
  let v = judge();
  assert.equal(v.verdict, 'FAILED');
  assert.match(logLines(v).join('\n'), /^!! standin: a raise with no approval fails the run: \.rational\/baseline\/standin\.json raises complexity 1 → 5 over the merge base's with no approval: .*the trailer "Ratchet-Raise-Approved: <the link to the approving comment>"/m);
  write(product, 'standin', { complexity: 3, lines: 10 });
  found('standin', { complexity: 3, lines: 10 });
  commit('back to what was approved');
  assert.deepEqual(raises().map((r) => [r.rule, r.approved, r.approval]), [['complexity', true, SECOND]]);
  assert.equal(judge().verdict, 'PASSED');

  fs.rmSync(path.join(product, 'quiet.json'));
  fs.rmSync(path.join(system, 'rt-standin.json'));
  const gone = (list) => list.filter((r) => r.unheld === 'deleted').map((r) => [r.file, r.tool, r.rule, r.before, r.after, r.approved, r.why ?? null]);
  assert.deepEqual(gone(raises()), [
    ['.rational/baseline/quiet.json', 'quiet', '(mode)', 0, null, false, 'uncommitted'],
    ['rational-trains/ci/static/system-baseline/rt-standin.json', 'rt-standin', 'max-lines', 1, null, false, 'uncommitted'],
  ]);
  v = judge();
  assert.equal(v.verdict, 'FAILED');
  assert.deepEqual(v.tools.filter((t) => t.failed).map((t) => [t.tool, t.state, t.unapproved.length]), [['quiet', 'invalid', 1], ['rt-standin', 'invalid', 1]]);
  const said = logLines(v).join('\n');
  assert.match(said, /^== static analysis: FAILED: 2 baselines raised with no approval, 1 ran$/m);
  assert.match(said, /^!! quiet: a raise with no approval fails the run: \.rational\/baseline\/quiet\.json raises every rule \(the file deleted\) \(not committed\) over the merge base's with no approval: .*Ratchet-Raise-Approved: <the link/m);
  assert.match(said, /^!! rt-standin: .*system-baseline\/rt-standin\.json raises max-lines 1 → not held \(deleted\) \(not committed\) over the merge base's/m);
  commit('drop two tools');
  assert.deepEqual(gone(raises()).map((r) => r.at(-1)), ['no trailer', 'no trailer']);
  git(['commit', '-q', '--amend', '-m', 'drop two tools', '-m', `Ratchet-Raise-Approved: ${APPROVAL}`]);
  assert.deepEqual(gone(raises()).map((r) => r.at(-2)), [true, true]);
  assert.equal(judge().verdict, 'PASSED');

  const moved = path.join(repo, '.rational/calibration');
  fs.mkdirSync(moved, { recursive: true });
  fs.renameSync(path.join(product, 'standin.json'), path.join(moved, 'standin.json'));
  write(moved, 'standin', { complexity: 3, lines: 12 });
  fs.writeFileSync(path.join(repo, 'rational-trains.product.conf'), 'RT_STATIC_BASELINES=.rational/calibration\n');
  commit('move the folder');
  baselineDirs = [moved, system];
  found('standin', { complexity: 3, lines: 12 });
  assert.deepEqual(
    raises()
      .filter((r) => r.unheld !== 'deleted')
      .map((r) => [r.file, r.rule, r.before, r.after, r.approved]),
    [
      ['.rational/calibration/standin.json', 'complexity', 1, 3, true],
      ['.rational/calibration/standin.json', 'lines', 10, 12, false],
    ]
  );
  v = judge();
  assert.deepEqual(v.tools.filter((t) => t.failed).map((t) => t.tool), ['standin']);
  assert.match(logLines(v).join('\n'), /\.rational\/calibration\/standin\.json raises lines 10 → 12 over the merge base's with no approval/);
});
