// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { product } from '../../lib/product.mjs';
import { productRoot, systemPrefix, systemRoot } from '../../lib/system-root.mjs';
import { notHeld } from './fixtures/product.mjs';
import { checksBlock } from './fixtures/checks.mjs';

const root = productRoot();
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const RUN_TESTS = read(`${systemPrefix()}ci/run-tests.sh`);
const MANAGER_LINE = '  words=$(RT_PRODUCT_ADAPTER=${RUN_PRODUCT_ADAPTER:-} RT_INSTALL_COMMAND=${RUN_INSTALL_COMMAND:-} node $rt/ci/runner-tag.mjs --words ${RUN_PREPARE_COMMAND:+--prepared}) || exit 1';
const made = [];
const tmp = (prefix) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  made.push(dir);
  return dir;
};
after(() => {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});

function block(open, close) {
  const lines = RUN_TESTS.split('\n');
  const from = lines.indexOf(open);
  const to = lines.findIndex((l, i) => i > from && l === close);
  assert.ok(from >= 0 && to > from, `run-tests.sh has ${open} … ${close}`);
  return lines.slice(from, to + 1).join('\n');
}
function managerLines() {
  const lines = RUN_TESTS.split('\n');
  const from = lines.indexOf('pm=');
  const to = lines.findIndex((l, i) => i > from && l === 'fi');
  assert.ok(from >= 0 && to > lines.indexOf(MANAGER_LINE) && lines.indexOf(MANAGER_LINE) > from, "run-tests.sh reads the adapter's words, then sets its commands");
  return lines
    .slice(from, to + 1)
    .join('\n')
    .replace('node $rt/ci/runner-tag.mjs', `node ${JSON.stringify(path.join(systemRoot(), 'ci/runner-tag.mjs'))}`);
}
const stages = () => `${checksBlock()}\n${block('system_lane() { # system_lane <name> <test dir>', 'side=$!')}\n(\n${block("  while IFS= read -r -d '' name && IFS= read -r -d '' run; do", '  done < "$lane_list"')}\n) &\nlanes=$!\nwait "$side"\nwait "$lanes"\nwait "$format"`;
const QA_LANE = path.join(tmp('rt-1787-lanes-'), 'lanes');
fs.writeFileSync(QA_LANE, 'qa\0test:qa\0');
const QA = { lane_scripts: '1', lane_list: QA_LANE };
const suite = () => block('if [ -z "$suite_command" ] && [ -z "$suite_report" ]; then', 'fi');

/**
 * A checkout as the cloud run's /app holds it: the root's package.json, the app's, and the lockfiles given.
 * @param {{ rootPkg: object, appPkg: object, lockfiles: string[] }} shape
 */
function fixture({ rootPkg, appPkg, lockfiles }) {
  const dir = tmp('rt-1787-');
  for (const d of ['bin', 'app', 'report']) fs.mkdirSync(path.join(dir, d));
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify(rootPkg));
  fs.writeFileSync(path.join(dir, 'app/package.json'), JSON.stringify(appPkg));
  for (const lock of lockfiles) fs.writeFileSync(path.join(dir, lock), '');
  const calls = path.join(dir, 'calls.txt');
  for (const bin of ['pnpm', 'npm', 'npx']) fs.writeFileSync(path.join(dir, 'bin', bin), `#!/usr/bin/env bash\necho "${bin} $(basename "$PWD") $*" >> ${JSON.stringify(calls)}\n`, { mode: 0o755 });
  return dir;
}

function run(dir, code, vars = {}) {
  const assign = Object.entries({ lane_scripts: '', lane_list: '/dev/null', suite_command: '', suite_report: '', system_lanes: 'run', ...vars })
    .map(([k, v]) => `${k}=${JSON.stringify(v)}`)
    .join('\n');
  const body = `set -uo pipefail\nsrc=${JSON.stringify(dir)}\nrt=rational-trains\napp=${JSON.stringify(path.join(dir, 'app'))}\nvitest_mode=(run)\nvitest_args=(--maxWorkers=28 --reporter=json "--outputFile.json=$src/report/vitest.json")\n${assign}\n${managerLines()}\n${code}\n`;
  const out = spawnSync('bash', ['-c', body], { cwd: dir, encoding: 'utf8', env: { PATH: `${path.join(dir, 'bin')}:${process.env.PATH}`, HOME: dir } });
  const file = path.join(dir, 'calls.txt');
  const calls = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n') : [];
  fs.rmSync(file, { force: true });
  return { status: out.status, stderr: out.stderr, calls: calls.map((c) => c.replaceAll(path.join(dir, 'report'), 'REPORT').replace(` ${path.basename(dir)} `, ' ROOT ')) };
}

const VITEST_ARGS = '--maxWorkers=28 --reporter=json --outputFile.json=REPORT/vitest.json';
const SUITES = [{}, { suite_report: 'vitest-json' }, { suite_command: 'test', suite_report: 'vitest-json' }, { suite_command: 'test:jest', suite_report: 'none' }, { suite_command: 'none' }];

test("#1787 the first product: pnpm, every command as before", { skip: notHeld('pnpm-lock.yaml') }, () => {
  const lockfiles = ['pnpm-lock.yaml', 'package-lock.json'].filter((f) => fs.existsSync(path.join(root, f)));
  assert.deepEqual(lockfiles, ['pnpm-lock.yaml']);
  const dir = fixture({ rootPkg: JSON.parse(read('package.json')), appPkg: JSON.parse(read(`${product().appDir}/package.json`)), lockfiles });
  const side = run(dir, stages(), QA);
  assert.equal(side.status, 0, side.stderr);
  assert.deepEqual(side.calls.sort(), ['pnpm ROOT run format:check', 'pnpm ROOT run test:qa', 'pnpm app run lint', 'pnpm app run typecheck']);
  const expected = [
    ['pnpm app run pretest', `pnpm app exec vitest run ${VITEST_ARGS}`],
    ['pnpm app run pretest', `pnpm app exec vitest run ${VITEST_ARGS}`],
    [`pnpm app run test ${VITEST_ARGS}`],
    ['pnpm app run test:jest'],
    [],
  ];
  SUITES.forEach((vars, i) => assert.deepEqual(run(dir, suite(), vars).calls, expected[i], JSON.stringify(vars)));
  const left = RUN_TESTS.split('\n').filter((l) => !l.trimStart().startsWith('#') && /\bpnpm (run|exec)\b|\bnpx\b/.test(l));
  assert.deepEqual(left, [], "every command goes through the adapter's words");
  assert.equal(RUN_TESTS.split('\n').filter((l) => l === MANAGER_LINE).length, 1, 'read once');
  assert.doesNotMatch(RUN_TESTS, /\bsed -i\b|\bdate -d\b/, 'GNU and BSD alike');
});

test('#1787 an npm product: npm run, arguments after --, npx vitest', () => {
  const scripts = { lint: 'eslint .', typecheck: 'tsc --noEmit', test: 'vitest run', 'test:qa': 'node qa.mjs', 'format:check': 'prettier --check .', 'test:services': 'node --test' };
  const pkg = { name: 'rd-site', private: true, packageManager: 'npm@10.9.0', scripts };
  const dir = fixture({ rootPkg: pkg, appPkg: pkg, lockfiles: ['package-lock.json'] });
  const side = run(dir, stages(), QA);
  assert.equal(side.status, 0, side.stderr);
  assert.deepEqual(side.calls.sort(), ['npm ROOT run format:check', 'npm ROOT run test:qa', 'npm app run lint', 'npm app run typecheck']);
  const expected = [['npm app run pretest', `npx app vitest run ${VITEST_ARGS}`], ['npm app run pretest', `npx app vitest run ${VITEST_ARGS}`], [`npm app run test -- ${VITEST_ARGS}`], ['npm app run test:jest'], []];
  SUITES.forEach((vars, i) => assert.deepEqual(run(dir, suite(), vars).calls, expected[i], JSON.stringify(vars)));

  const real = tmp('rt-1787-real-');
  fs.writeFileSync(path.join(real, 'package.json'), JSON.stringify({ name: 'x', private: true, packageManager: 'npm@10.9.0', scripts: { test: 'node args.mjs' } }));
  fs.writeFileSync(path.join(real, 'args.mjs'), 'console.log(JSON.stringify(process.argv.slice(2)));\n');
  const out = spawnSync('bash', ['-c', `run_sep=--\nnpm run --silent test \${run_sep:+"$run_sep"} --maxWorkers=28 --reporter=json`], { cwd: real, encoding: 'utf8', env: { ...process.env, npm_config_update_notifier: 'false' } });
  assert.equal(out.status, 0, out.stderr);
  assert.deepEqual(JSON.parse(out.stdout.trim().split('\n').pop()), ['--maxWorkers=28', '--reporter=json']);
});

test('#1787 both lockfiles or neither: the run stops, saying so', () => {
  for (const [lockfiles, words] of [
    [['pnpm-lock.yaml', 'package-lock.json'], /both pnpm-lock\.yaml and package-lock\.json/],
    [[], /root has no product adapter/],
  ]) {
    const dir = fixture({ rootPkg: { name: 'x', scripts: { lint: 'x' } }, appPkg: { name: 'x', scripts: { lint: 'x' } }, lockfiles });
    const r = run(dir, `${stages()}\necho went-on`);
    assert.equal(r.status, 1);
    assert.match(r.stderr, words);
    assert.deepEqual(r.calls, []);
  }
});

// protects: a product whose lanes run no package script refused for a lockfile no lane would read (#457)
test('#457 no lane runs a package script: no manager asked, no lockfile refused; one script asks again', () => {
  const dir = fixture({ rootPkg: { name: 'x' }, appPkg: { name: 'x' }, lockfiles: [] });
  const quiet = run(dir, `${stages()}\n${suite()}\necho went-on >&2`, { suite_command: 'none' });
  assert.equal(quiet.status, 0, quiet.stderr);
  assert.match(quiet.stderr, /went-on/);
  assert.deepEqual(quiet.calls, []);
  const shell = run(dir, 'echo went-on >&2', { suite_command: 'cmd:pytest -q' });
  assert.deepEqual([shell.status, shell.calls], [0, []], 'a cmd: suite runs no package script (#458)');
  for (const vars of [{ suite_command: 'test' }, { suite_report: 'vitest-json' }, { suite_command: 'none', ...QA }]) {
    const asked = run(dir, 'echo went-on >&2', vars);
    assert.equal(asked.status, 1, JSON.stringify(vars));
    assert.match(asked.stderr, /root has no product adapter/);
  }
});
