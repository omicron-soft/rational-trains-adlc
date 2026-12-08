// #842 Gauge II on Gauge I's shop and stand-ins, over #1935 #493 #1936 #1937. Not run here: Gauge III's targets (#479) and its release contract (#483).
// Imported first: the made-up names, before the code it tests.
import { PRODUCT_FACTS_ENV, NAMES_ENV, REAL_ENV } from '../../lib/test-names.mjs';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { copySystem } from './fixtures/product.mjs';
import { parseEnvFile, PRODUCT_FILE } from '../../lib/settings.mjs';
import { productFiles } from '../../train/setup/bootstrap.mjs';
import { installVerdict } from '../../train/deployment.mjs';
import { scannedLockfile } from '../static/osv.mjs';

const FIXTURE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures/gauge-i');
const TOOLS = ['uv', 'protoc', 'pytest', 'ruff', 'mypy', 'bandit', 'pnpm', 'npm', 'npx'];
const JAVASCRIPT = /\b(?:pnpm|npm|npx|yarn)\b|package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|RT_INSTALL_FILTERS/;
const DECLARED = ['RT_INSTALL_INPUTS', 'RT_RUNNER_DOCKERFILE', 'RT_PREPARE_COMMAND', 'RT_PREPARE_OUTPUTS', 'RT_TEST_COMMAND', 'RT_TEST_REPORT'];
const SHOP = parseEnvFile(fs.readFileSync(path.join(FIXTURE, 'product', PRODUCT_FILE), 'utf8'), PRODUCT_FILE);
const made = [];
after(() => made.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true })));
const scratch = (name) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `rt-gauge-ii-${name}-`));
  made.push(dir);
  return dir;
};
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=Gauge II', '-c', 'user.email=gauge@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const json = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const javascript = (text) => text.split('\n').filter((line) => JAVASCRIPT.test(line));

/** @type {string} */
let shop;
/** @type {string} */
let calls;
/** @type {Record<string, string>} */
let env;
before(() => {
  const bin = scratch('bin');
  for (const tool of TOOLS) fs.writeFileSync(path.join(bin, tool), `#!/bin/sh\nexec '${process.execPath}' '${path.join(FIXTURE, 'tools.mjs')}' ${tool} "$@"\n`, { mode: 0o755 });
  calls = path.join(scratch('calls'), 'calls.txt');
  const outer = Object.entries(process.env).filter(([k, v]) => !/^(RUN_|VITEST_|NODE_TEST_CONTEXT$|REPORTS_BUCKET$|BUILD_ID$)/.test(k) && !Object.hasOwn(PRODUCT_FACTS_ENV, k) && !(Object.hasOwn(REAL_ENV, k) && REAL_ENV[k] === v && !Object.hasOwn(NAMES_ENV, k)));
  env = { ...Object.fromEntries(outer), PATH: `${bin}${path.delimiter}${process.env.PATH}`, HOME: scratch('home'), TMPDIR: scratch('tmp'), GAUGE_CALLS: calls };
  shop = path.join(scratch('checkout'), 'shop');
  fs.cpSync(path.join(FIXTURE, 'product'), shop, { recursive: true, filter: (from) => path.basename(from) !== PRODUCT_FILE });
  copySystem(path.join(shop, 'rational-trains'), { tests: false, skip: (rel) => rel === 'quality/write-test-run.mjs' });
  git(shop, 'init', '-q', '-b', 'main');
});

/** @param {string} script @param {string[]} args */
const system = (script, args) => spawnSync(process.execPath, [path.join(shop, 'rational-trains', script), ...args], { cwd: shop, env, encoding: 'utf8' });
const fact = (key) => {
  const r = system('lib/product.mjs', key.startsWith('--') ? [key] : ['--fact', key]);
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
};
/** @param {...string} args */
const wizard = (...args) => system('train/setup/wizard.mjs', [...args, '--only', 'product', '--root', shop]);

test("[1938-ca9a0f] the fresh install's quick plan, every step: no adapter, no JavaScript named, and the install asked as the shop's own", () => {
  assert.ok(!fs.existsSync(path.join(shop, PRODUCT_FILE)));
  const r = system('train/setup/wizard.mjs', ['--plan', '--json', '--quick', '--root', shop]);
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  const { steps } = JSON.parse(r.stdout);
  assert.ok(steps.some((s) => s.id === 'deployment'), 'the walk goes through the deployment step, RT_OWNERS where gh is signed in (#1979)');
  const product = steps.find((s) => s.id === 'product');
  assert.deepEqual([product.facts.adapter, product.facts.lockfile, product.facts.filters, product.facts.runnerLock, product.facts.installNames], [null, null, false, false, '']);
  assert.deepEqual(javascript(r.stdout), [], "the plan names a JavaScript manager, lockfile or RT_INSTALL_FILTERS");
  const install = product.questions.find((q) => q.name === 'product.RT_INSTALL_COMMAND');
  assert.deepEqual([install?.text, install?.default], ["The command that installs your product's dependencies, or none", null]);
});

/** cloud-test.sh's launch, as Gauge I's smoke makes it, from the facts the setup wrote. @param {string} name */
function cloudStep(name) {
  const box = scratch(name);
  const context = path.join(box, 'flag-context.json');
  fs.writeFileSync(context, JSON.stringify({ base: { mergeBase: git(shop, 'rev-parse', 'HEAD') } }));
  const materialized = system('ci/static/registry.mjs', ['--materialize', '--flag-context', context, '--record', path.join(box, 'extra/rational-trains/ci/static-adapters.json')]);
  assert.equal(materialized.status, 0, materialized.stderr);
  const packed = spawnSync('bash', ['-c', '. rational-trains/ci/lib.sh && pack_source "$0" "$1"', box, path.join(box, 'extra')], { cwd: shop, env, encoding: 'utf8' });
  assert.equal(packed.status, 0, packed.stderr);
  const run = {
    RUN_TEST_COMMAND: fact('testCommand'), RUN_TEST_REPORT: fact('testReport'), RUN_TEST_LANES: fact('testLanes'), RUN_SYSTEM_LANES: fact('--system-lanes'), RUN_INSTALL_COMMAND: fact('installCommand'), RUN_PRODUCT_ADAPTER: fact('productAdapter'),
    RUN_LINT: fact('lint'), RUN_FORMAT_CHECK: fact('formatCheck'), RUN_FORMAT_FIX: fact('formatFix'), RUN_TYPECHECK: fact('typecheck'), RUN_IMPORT_ROOTS: fact('importRoots'), RUN_GATES: fact('gates'),
    RUN_BRANCH: 'feat/gauge-ii', RUN_COMMIT: git(shop, 'rev-parse', 'HEAD'), RT_GCP_PROJECT: 'none', RUN_APP_ENV_SECRET: 'none',
  };
  const reports = path.join(box, 'reports');
  const r = spawnSync('bash', [path.join(shop, 'rational-trains/ci/local-run.sh'), '--source', path.join(box, 'source.tgz'), '--reports', reports, '--run', name, '--checkout', shop], { cwd: shop, env: { ...env, ...run }, encoding: 'utf8', timeout: 180_000 });
  const summary = path.join(reports, name, 'summary.json');
  return { status: r.status, out: `${materialized.stdout}${r.stdout}${r.stderr}`, summary: fs.existsSync(summary) ? json(summary) : null };
}

test("[1938-b3895e] the setup writes the shop's configuration, and the run from it installs, prepares and tests by the shop's commands alone", () => {
  for (const rel of ['VERSION', 'CHANGELOG.md']) fs.writeFileSync(path.join(shop, rel), /** @type {string} */ (productFiles(shop).add[rel]));
  fs.writeFileSync(path.join(shop, PRODUCT_FILE), DECLARED.map((name) => `${name}=${SHOP[name]}\n`).join(''));
  const answers = path.join(scratch('answers'), 'answers.json');
  fs.writeFileSync(answers, JSON.stringify({ 'product.RT_INSTALL_COMMAND': SHOP.RT_INSTALL_COMMAND }));
  const applied = wizard('--answers', answers);
  assert.equal(applied.status, 0, `${applied.stdout}${applied.stderr}`);
  git(shop, 'add', '-A');
  git(shop, 'commit', '-q', '-m', 'the shop, installed');

  assert.deepEqual([fact('installCommand'), fact('productAdapter'), fact('testCommand')], [SHOP.RT_INSTALL_COMMAND, '', SHOP.RT_TEST_COMMAND]);
  assert.doesNotMatch(fact('gates'), /\bservices\b/, 'no services gate invented (#493)');
  const verdict = installVerdict(shop, fact('installCommand'), undefined, { inputs: fact('installInputs'), adapter: null });
  assert.deepEqual(verdict, { ok: true, note: `${SHOP.RT_INSTALL_COMMAND}, the runner image's install over ${SHOP.RT_INSTALL_INPUTS} (#457)` }, 'the deployment check');

  fs.rmSync(calls, { force: true });
  const run = cloudStep('gauge-ii');
  const s = run.summary;
  assert.equal(run.status, 0, run.out);
  assert.equal(s?.verdict, 'PASSED', run.out);
  assert.match(run.out, new RegExp(`^== prepare: ${SHOP.RT_INSTALL_COMMAND}, exit 0 in \\d+s$`, 'm'));
  assert.match(run.out, /^== prepare: uv run protoc --python_out=gen proto\/shop\.proto, exit 0 in \d+s, outputs: gen$/m);
  assert.deepEqual([s.suite, s.tests, s.junit.state], [{ command: SHOP.RT_TEST_COMMAND, report: SHOP.RT_TEST_REPORT, ran: true }, { total: 3, passed: 3, failed: 0, skipped: 0 }, 'read']);
  assert.ok(!(s.productLanes ?? []).some((l) => l.name === 'services'), 'no services lane invented (#493)');
  assert.ok('notApplicable' in scannedLockfile(shop, fact('productAdapter') || null), 'OSV reads no lockfile of JavaScript');

  const ran = [SHOP.RT_INSTALL_COMMAND, SHOP.RT_PREPARE_COMMAND, SHOP.RT_TEST_COMMAND.replace(/^cmd:/, '')].flatMap((c) => (c.startsWith('uv run ') ? [c, c.slice('uv run '.length)] : [c]));
  assert.deepEqual(fs.readFileSync(calls, 'utf8').trim().split('\n'), ran, "the shop's commands alone: no pnpm, npm or npx");
});

test('[1938-e7ec19] the runner tag renders the shop\'s own Dockerfile, and the sweep with RT_SWEEP_BUILD=none builds nothing', () => {
  const out = scratch('runner');
  const tagged = system('ci/runner-tag.mjs', ['--stage', path.join(out, 'manifests'), '--dockerfile', path.join(out, 'Dockerfile')]);
  assert.equal(tagged.status, 0, tagged.stderr);
  const dockerfile = fs.readFileSync(path.join(out, 'Dockerfile'), 'utf8');
  assert.deepEqual(fs.readdirSync(path.join(out, 'manifests')).sort(), SHOP.RT_INSTALL_INPUTS.split(' ').sort());
  assert.ok(dockerfile.startsWith(fs.readFileSync(path.join(shop, SHOP.RT_RUNNER_DOCKERFILE), 'utf8')), dockerfile);
  assert.equal(dockerfile.trimEnd().split('\n').at(-1), `RUN ${SHOP.RT_INSTALL_COMMAND}`);
  assert.deepEqual(javascript(dockerfile), []);

  assert.equal(fact('sweepBuild'), 'none', 'the setup wrote it');
  assert.equal(system('ci/sweep-build.mjs', ['--resolve']).stdout, 'none\n');
  fs.rmSync(calls, { force: true });
  const sweep = scratch('sweep');
  const built = system('ci/sweep-build.mjs', ['--app', '.', '--out', path.join(sweep, 'out'), '--log', path.join(sweep, 'build.log')]);
  assert.deepEqual([built.status, built.stdout, fs.existsSync(path.join(sweep, 'out')), fs.existsSync(calls)], [0, '== RT_SWEEP_BUILD is none: nothing to build\n', false, false]);
});
