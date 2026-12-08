// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { renderReport, summarise, summaryLines } from '../report.mjs';
import { notApplicable, runStage } from '../static/run.mjs';
import { listTools, verdict } from '../static/ratchet.mjs';
import { staticRows } from '../../quality/testRuns.mjs';
import { appEnvSecret, NONE, OLD_APP_ENV_SECRET, product } from '../../lib/product.mjs';
import { loadConfig, renderTemplate } from '../../lib/config.mjs';
import { NAMES_ENV } from '../../lib/test-names.mjs';
import { productRoot, systemPrefix } from '../../lib/system-root.mjs';
import { TEST_CHECKOUT } from '../../lib/settings.mjs';
import { notHeld } from './fixtures/product.mjs';
import { checksBlock } from './fixtures/checks.mjs';

const root = productRoot();
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const RUN_TESTS = read(`${systemPrefix()}ci/run-tests.sh`);
const made = [];
const tmp = (prefix) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  made.push(dir);
  return dir;
};
after(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});
const json = (file, value) => fs.writeFileSync(file, JSON.stringify(value));

function block(open, close) {
  const lines = RUN_TESTS.split('\n');
  const from = lines.indexOf(open);
  const to = lines.findIndex((l, i) => i > from && l === close);
  assert.ok(from >= 0 && to > from, `run-tests.sh has ${open} … ${close}`);
  return lines.slice(from, to + 1).join('\n');
}

// A stand-in pnpm records each call and exits STUB_<script> (0 unset).
function plan(rootPkg, appPkg, stub = {}) {
  const dir = tmp('rt-1694-run-');
  const bin = path.join(dir, 'bin');
  const app = path.join(dir, 'app');
  for (const d of [bin, app, path.join(dir, 'report'), path.join(dir, 'rational-trains/lib'), path.join(dir, 'rational-trains/cloud-reviewer/test'), path.join(dir, 'rational-trains/ci/test')]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(dir, 'rational-trains/lib/test-names.mjs'), '');
  for (const lane of ['cloud-reviewer', 'ci']) fs.writeFileSync(path.join(dir, `rational-trains/${lane}/test/a.test.mjs`), "import { test } from 'node:test';\ntest('a', () => {});\n");
  json(path.join(dir, 'package.json'), rootPkg);
  if (typeof appPkg === 'string') fs.writeFileSync(path.join(app, 'package.json'), appPkg);
  else json(path.join(app, 'package.json'), appPkg);
  const calls = path.join(dir, 'calls.txt');
  fs.writeFileSync(path.join(bin, 'pnpm'), `#!/usr/bin/env bash\necho "$(basename "$PWD") $*" >> ${JSON.stringify(calls)}\nkey="STUB_\${2//[^A-Za-z0-9]/_}"\nexit "\${!key:-0}"\n`, { mode: 0o755 });
  const code = `set -uo pipefail\nsrc=${JSON.stringify(dir)}\nrt=rational-trains\napp=${JSON.stringify(app)}\npm=pnpm\nsystem_lanes=run\n${checksBlock()}\n${block('system_lane() { # system_lane <name> <test dir>', 'side=$!')}\nwait "$side"\nwait "$format"\n`;
  const out = spawnSync('bash', ['-c', code], { cwd: dir, encoding: 'utf8', env: { PATH: `${bin}:${process.env.PATH}`, HOME: dir, ...stub } });
  assert.equal(out.status, 0, out.stderr);
  const at = (f) => fs.readFileSync(path.join(dir, 'report', f), 'utf8').trim();
  const statuses = Object.fromEntries(['lint', 'typecheck', 'format', 'reviewer', 'ci'].map((s) => [s, at(`${s}.status`)]));
  const recorded = fs.existsSync(calls) ? fs.readFileSync(calls, 'utf8').trim().split('\n').map((l) => l.replace(path.basename(dir), 'ROOT')) : [];
  return { dir: path.join(dir, 'report'), calls: recorded, statuses };
}

const vitest = { numTotalTests: 2, numPassedTests: 2, numFailedTests: 0, numPendingTests: 0, numTodoTests: 0, startTime: 1000, testResults: [{ name: '/app/x/src/test/a.test.js', status: 'passed', startTime: 1000, endTime: 2000, assertionResults: [{ fullName: 'a', status: 'passed' }] }] };
const options = () => ({ baselineDir: tmp('rt-1694-baseline-'), changed: null, release: false, typingContext: null });
const env = (statuses, extra) => ({
  LINT_STATUS: statuses.lint,
  FORMAT_STATUS: statuses.format,
  TYPECHECK_STATUS: statuses.typecheck,
  REVIEWER_STATUS: statuses.reviewer,
  CI_STATUS: statuses.ci,
  RUN_SECONDS: '100',
  ...extra,
});

test("#1694 the first product: every stage, lane and verdict as before", { skip: notHeld('pnpm-lock.yaml') }, () => {
  const first = plan(JSON.parse(read('package.json')), JSON.parse(read(`${product().appDir}/package.json`)));
  assert.deepEqual(first.calls.sort(), ['ROOT run format:check', 'app run lint', 'app run typecheck'].sort());
  assert.deepEqual(first.statuses, { lint: '0', typecheck: '0', format: '0', reviewer: '0', ci: '0' });
  fs.writeFileSync(path.join(first.dir, 'vitest.json'), JSON.stringify(vitest));
  fs.writeFileSync(path.join(first.dir, 'lint.txt'), '');
  const s = summarise(first.dir, env(first.statuses, { VITEST_STATUS: '0' }), options());
  assert.equal(s.verdict, 'PASSED');
  assert.deepEqual([s.lint, s.typecheck], [{ status: 0, errors: 0, warnings: 0 }, { status: 0, errors: 0 }], 'no new field');
  assert.match(summaryLines(s)[0], /^\n== PASSED: tests 2\/2 passed, 0 failed, 0 files failed; lint 0 errors, 0 warnings; format clean; types 0 errors; reviewer lane 1 pass, 0 fail; runner lane 1 pass, 0 fail; static analysis PASSED \([^)]*\); 100s$/);
  assert.match(renderReport(s), /"l">lint errors \/ warnings</);
  for (const [stage, key] of [
    ['lint', 'LINT_STATUS'],
    ['typecheck', 'TYPECHECK_STATUS'],
  ]) {
    for (const bad of ['2', '', 'garbled']) assert.equal(summarise(first.dir, env(first.statuses, { VITEST_STATUS: '0', [key]: bad }), options()).verdict, 'FAILED', `${stage} ${bad || 'unreported'}`);
  }
  assert.equal(plan(JSON.parse(read('package.json')), JSON.parse(read(`${product().appDir}/package.json`)), { STUB_lint: '1' }).statuses.lint, '1');
});

test('#1694 a product with no stages: absent, and the run judged on the system lanes', () => {
  const astro = plan({ name: 'site', scripts: { build: 'astro build' } }, { name: 'site', scripts: { dev: 'astro dev', build: 'astro build' } });
  assert.deepEqual(astro.calls, [], 'no script of the product runs');
  assert.deepEqual(astro.statuses, { lint: 'absent', typecheck: 'absent', format: 'absent', reviewer: '0', ci: '0' });
  const extra = { SUITE_COMMAND: NONE, VITEST_STATUS: 'none' };
  const s = summarise(astro.dir, env(astro.statuses, extra), options());
  assert.equal(s.verdict, 'PASSED');
  assert.deepEqual([s.lint.present, s.typecheck.present, s.typing], [false, false, null]);
  assert.match(summaryLines(s)[0], /: tests 2\/2 passed, 0 failed, from the node --test lanes \(no main suite\); lint absent; format not on this branch; types absent; reviewer lane 1 pass, 0 fail; runner lane 1 pass, 0 fail;/);
  const html = renderReport(s);
  assert.match(html, /<div class="v">absent<\/div><div class="l">lint<\/div>/);
  assert.match(html, /<div class="v">absent<\/div><div class="l">type check<\/div>/);
  assert.match(html, /<h2>No main suite<\/h2>/);
  assert.doesNotMatch(html, /<h2>(Lint|Type check)<\/h2>/);
  assert.equal(summarise(astro.dir, env({ ...astro.statuses, ci: '1' }, extra), options()).verdict, 'FAILED', 'a red system lane fails it');
  assert.equal(summarise(astro.dir, env(astro.statuses, { SUITE_COMMAND: NONE, SUITE_REPORT: 'vitest-json', VITEST_STATUS: 'none' }), options()).verdict, 'PASSED', 'none is no suite, whatever the report');
  const broken = plan({ name: 'site' }, '{ not json');
  assert.deepEqual(broken.calls.sort(), ['app run lint', 'app run typecheck']);
});

// Under `set -e`, with a sed that refuses GNU's `-i` first on the PATH, as BSD's takes it as a suffix.
function rendered(file, secret, token = 'none') {
  const text = renderTemplate(read(file), loadConfig({ root: null, env: NAMES_ENV, probes: { metadata: () => null, gcloud: () => null, gitRemote: () => null } }));
  const dir = tmp('rt-1694-yaml-');
  const launcher = { [`${systemPrefix()}ci/cloudbuild-tests.yaml`]: 'cloud-test.sh', [`${systemPrefix()}ci/cloudbuild-sweep.yaml`]: 'cloud-sweep.sh', [`${systemPrefix()}ci/cloudbuild-e2e.yaml`]: 'cloud-e2e.sh' }[file];
  const source = read(`${systemPrefix()}ci/${launcher}`);
  assert.doesNotMatch(source, /\bsed -i\b/, `${launcher}: no sed -i (BSD's takes the next word as a suffix)`);
  const line = source.split('\n').filter((l) => /^if \[ "\$(app_env_secret|alerts_token)" = none \]/.test(l)).join('\n');
  assert.ok(line.startsWith('if [ "$app_env_secret" = none ]; then '), `${launcher} takes the marked lines out for none`);
  const name = /"\$tmp\/([a-z-]+\.yaml)"/.exec(line)?.[1];
  fs.writeFileSync(path.join(dir, name), text);
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'sed'), '#!/bin/sh\nexit 9\n', { mode: 0o755 });
  const out = spawnSync('bash', ['-c', `set -euo pipefail\ntmp=${JSON.stringify(dir)}\napp_env_secret=${secret}\nalerts_token=${token}\n${line}\necho went-on`], { cwd: dir, encoding: 'utf8', env: { PATH: `${bin}:${process.env.PATH}` } });
  assert.equal(out.status, 0, out.stderr);
  assert.match(out.stdout, /went-on/, 'set -e goes on past it');
  return fs.readFileSync(path.join(dir, name), 'utf8');
}

test('#1694 the app .env secret is the product\'s, or none', () => {
  const fact = (value) => () => value;
  assert.equal(appEnvSecret(fact(null), null), OLD_APP_ENV_SECRET);
  assert.equal(appEnvSecret(fact(null), 'pilot'), NONE);
  assert.equal(appEnvSecret(fact('rd-env'), 'pilot'), 'rd-env');
  assert.equal(appEnvSecret(fact(NONE), null), NONE);
  const shown = (vars) => spawnSync(process.execPath, [`${systemPrefix()}lib/product.mjs`, '--app-env-secret'], { cwd: root, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: tmp('rt-1694-home-'), [TEST_CHECKOUT]: process.env[TEST_CHECKOUT], RT_PRODUCT_FACTS: 'on', ...vars } });
  assert.equal(shown({}).stdout, `${OLD_APP_ENV_SECRET}\n`, "the first product's file names it");
  assert.equal(shown({ RT_PRODUCT_FACTS: 'off' }).stdout, `${OLD_APP_ENV_SECRET}\n`, 'the first deployment, unset');
  assert.equal(shown({ RT_PRODUCT_FACTS: 'off', RT_DEPLOYMENT: 'pilot' }).stdout, 'none\n', 'a named deployment, unset');
  assert.equal(shown({ RT_DEPLOYMENT: 'pilot', RT_APP_ENV_SECRET: 'rd-env' }).stdout, 'rd-env\n');
  assert.equal(shown({ RT_APP_ENV_SECRET: 'not a name' }).status, 1);
  for (const [file, launcher] of [
    [`${systemPrefix()}ci/cloudbuild-tests.yaml`, 'cloud-test.sh'],
    [`${systemPrefix()}ci/cloudbuild-sweep.yaml`, 'cloud-sweep.sh'],
    [`${systemPrefix()}ci/cloudbuild-e2e.yaml`, 'cloud-e2e.sh'],
  ]) {
    const text = read(`${systemPrefix()}ci/${launcher}`);
    assert.match(text, /\napp_env_secret=\$\(node (?:rational-trains|\$rt)\/lib\/product\.mjs --app-env-secret\) \|\| exit 1\n/, launcher);
    assert.match(text, /~_APP_ENV_SECRET=\$app_env_secret~/, launcher);
    assert.doesNotMatch(read(file), /ci-app-env/, `${file} names no secret of a product's`);
    const named = rendered(file, 'rd-env');
    assert.match(named, file.endsWith('tests.yaml') ? /secretEnv: # secrets\n {6}- APP_ENV # app-env\n/ : /secretEnv: \['APP_ENV'\]/);
    assert.match(named, /secrets\/\$\{_APP_ENV_SECRET\}\/versions\/latest/);
    assert.match(named, /- 'RUN_APP_ENV_SECRET=\$\{_APP_ENV_SECRET\}'/);
    assert.match(named, /\n {2}_APP_ENV_SECRET: ''\n/);
    const none = rendered(file, 'none');
    assert.doesNotMatch(none, /APP_ENV'\]|_APP_ENV_SECRET\}\/versions|env: APP_ENV|# app-env/, `${file}: none fetches nothing`);
    if (file.endsWith('tests.yaml')) assert.doesNotMatch(none, /availableSecrets/);
    else assert.match(none, /availableSecrets:\n {2}secretManager:\n(?: {4}#[^\n]*\n)* {4}- versionName: [^\n]*ci-qa-accounts[^\n]*\n {6}env: QA_ACCOUNTS\n/);
  }
  assert.match(read(`${systemPrefix()}ci/cloud-test.sh`), /if \[ "\$app_env_secret" != none \] && \[ -f "\$envfile" \]; then/);
  for (const [script, open] of [
    [`${systemPrefix()}ci/run-tests.sh`, 'if [ "${RUN_APP_ENV_SECRET:-}" != none ]; then'],
    [`${systemPrefix()}ci/sweep-build.sh`, 'if [ "${RUN_APP_ENV_SECRET:-}" != none ]; then'],
  ]) {
    const lines = read(script).split('\n');
    const from = lines.indexOf(open);
    const to = lines.findIndex((l, i) => i > from && l === 'fi');
    assert.ok(from >= 0 && to > from, script);
    const code = lines.slice(from, to + 1).join('\n');
    const at = (vars) => {
      const dir = tmp('rt-1694-env-');
      const r = spawnSync('bash', ['-c', `set -uo pipefail\napp=.\nqa=.\n${code}`], { cwd: dir, encoding: 'utf8', env: { PATH: process.env.PATH, ...vars } });
      return { status: r.status, env: fs.existsSync(path.join(dir, '.env')) };
    };
    assert.deepEqual(at({ RUN_APP_ENV_SECRET: 'none' }), { status: 0, env: false }, `${script}: none writes no .env`);
    assert.notEqual(at({ RUN_APP_ENV_SECRET: 'rd-env' }).status, 0, `${script}: a named secret that did not arrive stops the step`);
    assert.notEqual(at({}).status, 0, `${script}: unset, APP_ENV is required as before`);
  }
});

function stage(tools, declared = {}, installed = []) {
  const dir = tmp('rt-1694-static-');
  const staticDir = path.join(dir, 'static');
  const baselineDir = path.join(staticDir, 'baseline');
  fs.mkdirSync(baselineDir, { recursive: true });
  fs.mkdirSync(path.join(dir, 'app'));
  json(path.join(dir, 'app/package.json'), { devDependencies: declared });
  for (const pkg of installed) {
    fs.mkdirSync(path.join(dir, 'app/node_modules', pkg), { recursive: true });
    json(path.join(dir, 'app/node_modules', pkg, 'package.json'), { name: pkg, version: '1.0.0' });
  }
  for (const [tool, from] of Object.entries(tools)) {
    fs.writeFileSync(path.join(staticDir, `${tool}.mjs`), `${from === undefined ? '' : `export const FROM_APP = ${JSON.stringify(from)};\n`}export async function run() { return { version: '1', findings: [{ rule: 'r', count: 2 }] }; }\n`);
    json(path.join(baselineDir, `${tool}.json`), { tool, mode: 'enforce', rules: { r: 3 } });
  }
  const reportDir = path.join(dir, 'report');
  return { dir, staticDir, baselineDir, reportDir, run: () => runStage({ root: dir, staticDir, baselineDir, reportDir, appDir: 'app', log: () => {} }) };
}

test('#1694 a static tool the product does not install: not applicable, never a failure', { skip: notHeld('pnpm-lock.yaml') }, async () => {
  const s = stage({ absenttool: ['some-linter'], declared: ['dep-a'], installed: ['dep-b'], plain: undefined, broken: 'some-linter' }, { 'dep-a': '1.0.0' }, ['dep-b']);
  const results = Object.fromEntries((await s.run()).map((r) => [r.tool, r]));
  assert.deepEqual(results.absenttool, { tool: 'absenttool', mode: 'enforce', status: 'not applicable', reason: 'the app (app) does not install some-linter', version: null, seconds: null, total: null, rules: {}, metrics: {} });
  for (const tool of ['declared', 'installed', 'plain']) assert.equal(results[tool].status, 'ok', tool);
  assert.equal(results.broken.status, 'did not run');
  assert.match(results.broken.reason, /FROM_APP/);
  for (const release of [false, true]) {
    fs.rmSync(path.join(s.reportDir, 'static/broken.json'), { force: true });
    const v = verdict({ reportDir: s.reportDir, baselineDir: s.baselineDir, release });
    const t = v.tools.find((x) => x.tool === 'absenttool');
    assert.deepEqual([t.state, t.failed, t.total, t.increases, t.lowerable], ['not applicable', false, null, [], []]);
    assert.equal(v.counts.notApplicable, 1);
    assert.equal(v.counts.didNotRun, 1, 'only the tool with no result');
    assert.equal(v.verdict, release ? 'FAILED' : 'PASSED', 'a release fails on the others\' slack, never on it');
    assert.ok(!v.tools.find((x) => x.tool === 'absenttool').failed);
    const row = staticRows(v, { runId: '2026-10-27T00-00-00Z_x_y', commit: 'c', branch: 'b' }).find((r) => r.tool === 'absenttool' && r.kind === 'tool');
    assert.deepEqual([row.status, row.count, row.failed, row.reason], ['not applicable', null, false, 'the app (app) does not install some-linter']);
  }
  const only = stage({ absenttool: ['some-linter'] });
  await only.run();
  const alone = verdict({ reportDir: only.reportDir, baselineDir: only.baselineDir, release: true });
  assert.equal(alone.verdict, 'PASSED', 'a release with only that tool passes');
  const summary = summarise(only.reportDir, { LINT_STATUS: '0', FORMAT_STATUS: 'absent', TYPECHECK_STATUS: '0', REVIEWER_STATUS: '0', CI_STATUS: '0', SERVICES_STATUS: 'absent', SUITE_COMMAND: NONE, VITEST_STATUS: 'none' }, { baselineDir: only.baselineDir, changed: null, release: true, typingContext: null });
  assert.equal(summary.verdict, 'PASSED');
  assert.ok(summaryLines(summary).includes('   STATIC absenttool not applicable (fails nothing): the app (app) does not install some-linter'));
  assert.match(renderReport(summary), /<div class="v">1 not applicable<\/div><div class="l">static analysis<\/div>/);
  for (const tool of listTools()) assert.equal(await notApplicable(tool), null, `${tool} applies to the first product`);
});
