import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { rootLayout } from '../../move/paths.mjs';
import { allowedCores, CORES, fileCommand, laneEnv, npmEnv, OWN_PRODUCT_CONF, parseArgs, rehearseTests, testsReportOf, testsVerdictOf } from '../../move/rehearse.mjs';
import { STUB_TOOLS } from '../../lib/test-names.mjs';
import { systemRoot } from '../../lib/system-root.mjs';

const tmp = (prefix) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
const sh = (cwd, ...args) => {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'init.defaultBranch=main', ...args], { cwd, encoding: 'utf8' });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout;
};
const write = (root, file, text, mode = 0o644) => {
  fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  fs.writeFileSync(path.join(root, file), text, { mode });
};

/** A product holding a system whose reviewer lane probes where it runs and whose ci lane fails one test. */
function fixtureRepo(token) {
  const root = tmp('move-tests-src-');
  sh(root, 'init', '-q');
  write(root, 'apps/web/page.js', 'export default 1;\n');
  write(root, 'docs/designs/train-lanes.md', '# Lanes\n');
  write(root, '.github/ISSUE_TEMPLATE/autopilot-train.md', '# Train\n');
  write(root, 'rational-trains/lib/test-names.mjs', 'export {};\n');
  for (const tool of STUB_TOOLS) write(root, `rational-trains/ci/test/fixtures/bin/${tool}`, '#!/bin/sh\necho stub\nexit 1\n', 0o755);
  write(
    root,
    'rational-trains/cloud-reviewer/test/probe.test.mjs',
    `import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

test('the system at the root, alone', () => {
  for (const f of ['lib/test-names.mjs', 'docs/designs/train-lanes.md', '.github/ISSUE_TEMPLATE/autopilot-train.md', 'rational-trains.product.conf']) assert.ok(fs.existsSync(f), f);
  for (const f of ['rational-trains', 'apps']) assert.ok(!fs.existsSync(f), f);
  const folder = path.dirname(process.cwd()) + path.sep;
  for (const d of [os.homedir(), os.tmpdir()]) assert.ok(d.startsWith(folder), d);
  for (const tool of ${JSON.stringify(STUB_TOOLS)}) assert.ok(execFileSync('sh', ['-c', 'command -v ' + tool], { encoding: 'utf8' }).startsWith(process.cwd() + '/ci/test/fixtures/bin/'), tool);
  assert.equal(Object.keys(process.env).filter((k) => /^(RT_|GH_|GITHUB_|CLOUDSDK_|ANTHROPIC_)/.test(k)).length, 0);
  for (const d of [os.homedir(), os.tmpdir()]) fs.writeFileSync(path.join(d, '${token}'), 'x');
});
`,
  );
  write(root, 'rational-trains/ci/test/red.test.mjs', "import { test } from 'node:test';\ntest('fails on purpose', () => { throw new Error('red'); });\ntest('passes', () => {});\n");
  write(root, 'rational-trains/package.json', '{ "name": "rt", "private": true }\n');
  write(root, 'rational-trains/package-lock.json', '{ "name": "rt", "lockfileVersion": 3, "requires": true, "packages": { "": { "name": "rt" } } }\n');
  write(root, 'rational-trains/.gitignore', 'node_modules/\n');
  sh(root, 'add', '-A');
  sh(root, 'commit', '-q', '-m', 'the system in its folder');
  sh(root, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  return root;
}

test('#2156 the system takes the root, the hosted files and pages keep their paths', () => {
  assert.deepEqual(rootLayout(['rational-trains/lib/a.mjs', 'docs/designs/x.md', '.github/ISSUE_TEMPLATE/t.md']), [
    { from: 'rational-trains/lib/a.mjs', to: 'lib/a.mjs' },
    { from: 'docs/designs/x.md', to: 'docs/designs/x.md' },
    { from: '.github/ISSUE_TEMPLATE/t.md', to: '.github/ISSUE_TEMPLATE/t.md' },
  ]);
  assert.throws(() => rootLayout(['rational-trains/docs/designs/x.md', 'docs/designs/x.md']), /both become docs\/designs\/x\.md/);
  assert.match(OWN_PRODUCT_CONF, /^RT_SYSTEM_LANES=run$/m);
  assert.throws(() => parseArgs([]), /name one of --tests/);
  assert.throws(() => parseArgs(['--tests', '--history']), /name one of --tests/);
  assert.equal(parseArgs(['--tests']).tests, true);
  const cmd = fileCommand('ci/test/a.test.mjs');
  assert.deepEqual(cmd.slice(cmd.indexOf('timeout'), cmd.indexOf('timeout') + 4), ['timeout', '-k', '10', '300']);
  assert.ok(cmd.includes('--test-concurrency=1') && cmd.at(-1) === 'ci/test/a.test.mjs');
  if (cmd[0] === 'taskset') assert.equal(cmd[2].split(',').length, Math.min(CORES, os.availableParallelism()), cmd[2]);
  assert.deepEqual(allowedCores("pid 7's current affinity list: 4-6,9\n"), [4, 5, 6, 9], 'the cores a cpuset allows, never 0-based guesses');
  assert.deepEqual(allowedCores('taskset: failed'), []);
});

const FAKE_CREDENTIAL = 'rt-fake-credential-2192';
/** A gitleaks stand-in that finds FAKE_CREDENTIAL and, as gitleaks does, lets a `gitleaks:allow` line go unless told not to. */
const GITLEAKS_STAND_IN = `#!${process.execPath}
const fs = require('node:fs');
const path = require('node:path');
const args = process.argv.slice(2);
if (args[0] === 'version') { console.log('stand-in'); process.exit(0); }
const strict = args.includes('--ignore-gitleaks-allow');
const found = [];
const walk = (dir) => {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, e.name);
    if (e.isDirectory()) walk(file);
    else if (e.isFile()) fs.readFileSync(file, 'utf8').split('\\n').forEach((line, i) => {
      if (line.includes(${JSON.stringify(FAKE_CREDENTIAL)}) && (strict || !line.includes('gitleaks:allow'))) found.push({ RuleID: 'stand-in', File: file, StartLine: i + 1, Secret: 'REDACTED' });
    });
  }
};
walk(args[1]);
fs.writeFileSync(args[args.indexOf('--report-path') + 1], JSON.stringify(found));
`;

test('#2192 a credential on a gitleaks:allow line turns the tree scan red', async () => {
  const root = fixtureRepo(`rt-2192-probe-${process.pid}-${Date.now()}`);
  const scratch = tmp('move-tests-scratch-');
  const bin = tmp('move-tests-bin-');
  try {
    write(root, 'rational-trains/lib/inline.mjs', `export const key = '${FAKE_CREDENTIAL}'; // gitleaks:allow\n`);
    sh(root, 'add', '-A');
    sh(root, 'commit', '-q', '-m', 'an inline-allowed credential');
    sh(root, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
    const gitleaks = path.join(bin, 'gitleaks');
    write(bin, 'gitleaks', GITLEAKS_STAND_IN, 0o755);
    const r = await rehearseTests({ source: root, ref: 'origin/main', scratch, gitleaks, log: () => {} });
    assert.deepEqual(r.leaks.found.map((f) => [f.file, f.line]), [['lib/inline.mjs', 1]]);
    assert.ok(testsVerdictOf(r).reasons.includes('1 gitleaks finding(s) in the tree'), testsVerdictOf(r).reasons.join('; '));
  } finally {
    for (const d of [root, scratch, bin]) fs.rmSync(d, { recursive: true, force: true });
  }
});

test('#2156 both lanes run at the root, one commit, no file of the first product, no real tool, nothing written outside', async () => {
  const token = `rt-2156-probe-${process.pid}-${Date.now()}`;
  const root = fixtureRepo(token);
  const scratch = tmp('move-tests-scratch-');
  try {
    const lines = [];
    const r = await rehearseTests({ source: root, ref: 'origin/main', scratch, gitleaks: path.join(scratch, 'no-gitleaks'), keep: true, log: (l) => lines.push(l) });
    const [kept] = fs.readdirSync(scratch);
    const repo = path.join(scratch, kept, 'repo');
    assert.equal(sh(repo, 'rev-list', '--count', 'HEAD').trim(), '1');
    assert.match(sh(repo, 'log', '-1', '--format=%s').trim(), new RegExp(`^extracted from origin/main at ${r.sha}$`));
    assert.equal(r.files.moved, 3 + STUB_TOOLS.length + 5);
    assert.ok(lines.includes("== npm ci: the system's own devDependencies"), lines.join('\n'));
    assert.equal(sh(repo, 'status', '--porcelain'), '', 'the install leaves the tree clean');
    const npm = npmEnv(laneEnv(repo, path.join(scratch, kept)), path.join(scratch, kept));
    for (const [k, v] of Object.entries(npm)) if (k !== 'PATH' && k !== 'LANG') assert.ok(v.startsWith(path.join(scratch, kept)), `${k} is inside the folder`);
    assert.equal(fs.readFileSync(npm.npm_config_userconfig, 'utf8'), '', 'no npmrc of the machine, so no registry token');

    const [reviewer, ci] = r.lanes;
    assert.deepEqual(reviewer.files.map((f) => [f.file, f.ok]), [['cloud-reviewer/test/probe.test.mjs', true]], reviewer.files[0]?.tail);
    assert.deepEqual(ci.files.map((f) => [f.file, f.ok, f.pass, f.fail, f.failing]), [['ci/test/red.test.mjs', false, 1, 1, ['fails on purpose']]]);
    assert.deepEqual(testsVerdictOf(r), { green: false, reasons: ['the ci lane fails in 1 of 1 files', `gitleaks did not run (${path.join(scratch, 'no-gitleaks')} cannot be started)`] });
    assert.deepEqual(testsVerdictOf({ ...r, lanes: [reviewer], leaks: { ran: true, why: '', found: [] } }), { green: true, reasons: [] });
    const report = testsReportOf(r);
    assert.match(report, /- `ci\/test\/red\.test\.mjs`: fails on purpose/);
    assert.match(report, /\*\*gitleaks over the tree:\*\* not run/);

    for (const d of [os.homedir(), os.tmpdir()]) assert.ok(!fs.existsSync(path.join(d, token)), `nothing written in ${d}`);
    fs.rmSync(path.join(scratch, kept), { recursive: true, force: true });

    const cli = spawnSync(process.execPath, [path.join(systemRoot(), 'move/rehearse.mjs'), '--tests', '--scratch', scratch, '--gitleaks', path.join(scratch, 'no-gitleaks')], { cwd: root, encoding: 'utf8' });
    assert.equal(cli.status, 1, cli.stderr);
    assert.match(cli.stdout, /rehearsed \(#2156\): red/);
    assert.deepEqual(fs.readdirSync(scratch), [], 'the folder goes at the end');
  } finally {
    for (const d of [root, scratch]) fs.rmSync(d, { recursive: true, force: true });
  }
});
