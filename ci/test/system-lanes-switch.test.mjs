// Imported first: the made-up names, before the code it tests.
import { NAMES_ENV } from '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { summarise, summaryLines, SYSTEM_SKIPPED } from '../report.mjs';
import { CHECKS } from '../system-smoke.mjs';
import { SYSTEM_TEST_DIRS, systemLanes } from '../../lib/product.mjs';
import { parseEnvLines, PRODUCT_FILE } from '../../lib/settings.mjs';
import { options, product, read, root, side, summaryEnv, tmp } from './run-side.mjs';
import { systemPrefix, systemRoot } from '../../lib/system-root.mjs';
import { readProduct } from './fixtures/product.mjs';

/** A system root holding the given test folders. @param {string[]} dirs */
const systemWith = (dirs) => {
  const dir = tmp('rt-2154-system-');
  for (const d of dirs) fs.mkdirSync(path.join(dir, d), { recursive: true });
  return dir;
};

test('#2154 RT_SYSTEM_LANES decides; unset, the deployment and the test folders do', () => {
  const full = systemWith([...SYSTEM_TEST_DIRS]);
  const none = systemWith([]);
  const says = (/** @type {string | null} */ value) => ({ get: (/** @type {string} */ key) => (key === 'systemLanes' ? value : null) });
  for (const root of [full, none]) {
    for (const deployment of [null, 'pilot']) {
      assert.equal(systemLanes({ settings: says('run'), deployment, root }), 'run');
      assert.equal(systemLanes({ settings: says('skip'), deployment, root }), 'skip');
    }
  }
  assert.equal(systemLanes({ settings: says(null), deployment: null, root: full }), 'run');
  assert.equal(systemLanes({ settings: says(null), deployment: 'pilot', root: full }), 'skip');
  assert.equal(systemLanes({ settings: says(null), deployment: null, root: none }), 'skip');
  assert.equal(systemLanes({ settings: says(null), deployment: null, root: systemWith([SYSTEM_TEST_DIRS[1]]) }), 'run');
});

test('#2154 a product that says skip, and a copy with no tests, skip the system lanes and run the smoke', () => {
  for (const [dir, tests] of /** @type {[string, boolean][]} */ ([
    [product({ conf: 'RT_SYSTEM_LANES=skip\n' }), true],
    [product({ tests: false }), false],
  ])) {
    assert.equal(SYSTEM_TEST_DIRS.some((d) => fs.existsSync(path.join(dir, 'rational-trains', d))), tests);
    const run = side(dir, {});
    assert.equal(run.systemLanes, 'skip');
    assert.deepEqual(run.statuses, { reviewer: 'skipped', ci: 'skipped', smoke: '0', copy: '0' });
    assert.equal(run.at('ci.txt'), SYSTEM_SKIPPED);
    const s = summarise(run.report, summaryEnv(run.statuses, { SYSTEM_LANES: run.systemLanes }), options());
    assert.equal(s.verdict, 'PASSED', s.failedGates.join(', '));
    assert.match(summaryLines(s)[0], new RegExp(`reviewer lane ${SYSTEM_SKIPPED}; runner lane ${SYSTEM_SKIPPED}; system smoke ok, ${CHECKS.length} checks`));
  }
});

test('#2192 RT_SYSTEM_LANES set where the run is launched crosses the Cloud Build boundary to the lanes decision', () => {
  const CLOUD_TEST = read(`${systemPrefix()}ci/cloud-test.sh`);
  const BUILD = read(`${systemPrefix()}ci/cloudbuild-tests.yaml`);
  const launcher = CLOUD_TEST.split('\n').find((l) => l.startsWith('system_lanes=$(node $rt/lib/product.mjs --system-lanes)'));
  assert.ok(launcher, 'cloud-test.sh resolves the system lanes');
  assert.match(CLOUD_TEST, /~_SYSTEM_LANES=\$system_lanes[~"]/);
  assert.match(BUILD, /- 'RUN_SYSTEM_LANES=\$\{_SYSTEM_LANES\}'/);
  assert.match(BUILD, /^ {2}_SYSTEM_LANES: ''$/m);
  assert.doesNotMatch(BUILD, /- 'RT_SYSTEM_LANES=/, 'the lanes never see RT_SYSTEM_LANES from the step');
  const decision = read(`${systemPrefix()}ci/run-tests.sh`)
    .split('\n')
    .find((l) => l.startsWith('system_lanes=$('));
  const dir = product();
  // protects: no lane runs here; only the two decision lines, never side(), which would start the copy's lanes.
  const decide = (/** @type {string} */ line, /** @type {Record<string, string>} */ env) => {
    const out = spawnSync('bash', ['-c', `set -uo pipefail\nrt=rational-trains\n${line}\nprintf '%s' "$system_lanes"`], { cwd: dir, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: dir, ...NAMES_ENV, ...env } });
    assert.equal(out.status, 0, out.stderr);
    return out.stdout;
  };
  assert.ok(decision);
  assert.equal(decide(launcher, { RT_SYSTEM_LANES: 'skip' }), 'skip');
  assert.equal(decide(launcher, {}), 'run');
  assert.equal(decide(decision, { RUN_SYSTEM_LANES: decide(launcher, { RT_SYSTEM_LANES: 'skip' }) }), 'skip');
  assert.equal(decide(decision, { RUN_SYSTEM_LANES: 'run', RUN_DEPLOYMENT: 'pilot' }), 'run', "a named deployment's override reaches the build");
  assert.equal(decide(decision, { RUN_SYSTEM_LANES: '', RUN_DEPLOYMENT: 'pilot' }), 'skip', 'empty is unset: the build decides');
});

/** Each stub lane marks its start, then waits up to `ms` for the other lane's mark. @param {string} other @param {number} ms */
const rendezvous = (other, ms) =>
  `import { test } from 'node:test';\nimport fs from 'node:fs';\ntest('met', async () => {\n  fs.writeFileSync(process.env.MARKS + '/' + process.argv[1].split('/').at(-3), '');\n  const until = Date.now() + ${ms};\n  while (!fs.existsSync(process.env.MARKS + '/${other}')) {\n    if (Date.now() > until) throw new Error('${other} never started');\n    await new Promise((r) => setTimeout(r, 50));\n  }\n});\n`;

test('#1228 a cloud run starts the reviewer and ci lanes together; a local run keeps them in turn', () => {
  const RUN_TESTS = read(`${systemPrefix()}ci/run-tests.sh`).split('\n');
  const at = RUN_TESTS.indexOf('system_together=0');
  assert.ok(at >= 0);
  for (const [localRun, together] of [['1', '0'], ['0', '1']]) {
    const out = spawnSync('bash', ['-c', `set -uo pipefail\nlocal_run=${localRun}\n${RUN_TESTS.slice(at, at + 2).join('\n')}\nprintf '%s' "$system_together"`], { encoding: 'utf8' });
    assert.equal(out.stdout, together, `local_run=${localRun}`);
  }
  for (const [together, wait, statuses] of /** @type {const} */ ([
    ['1', 20_000, { reviewer: '0', ci: '0' }],
    ['0', 1_000, { reviewer: '1', ci: '0' }],
  ])) {
    const dir = product({ stub: true });
    const marks = tmp('rt-1228-marks-');
    fs.writeFileSync(path.join(dir, 'rational-trains/cloud-reviewer/test/a.test.mjs'), rendezvous('ci', wait));
    fs.writeFileSync(path.join(dir, 'rational-trains/ci/test/a.test.mjs'), rendezvous('cloud-reviewer', wait));
    const run = side(dir, { system_together: together, MARKS: marks });
    assert.deepEqual({ reviewer: run.statuses.reviewer, ci: run.statuses.ci }, statuses, `${run.at('reviewer.txt')}\n${run.at('ci.txt')}`);
  }
});

test("#2154 ACME: no RT_SYSTEM_LANES line, the folders present, so its runs keep the system's lanes", () => {
  assert.deepEqual(parseEnvLines(readProduct(PRODUCT_FILE), PRODUCT_FILE).filter((l) => l.name === 'RT_SYSTEM_LANES'), []);
  for (const dir of SYSTEM_TEST_DIRS) assert.ok(fs.existsSync(path.join(systemRoot(), dir)), dir);
  assert.equal(systemLanes({ settings: { get: () => null }, deployment: null, root: systemRoot() }), 'run');
});

test('#2154 git archive of rational-trains/ holds no test folder', () => {
  const system = systemRoot();
  /** @param {string} dir @returns {string[]} */
  const testDirs = (dir) =>
    fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
      if (!e.isDirectory() || e.name === 'node_modules') return [];
      const full = path.join(dir, e.name);
      return e.name === 'test' ? [path.relative(system, full)] : testDirs(full);
    });
  assert.deepEqual(testDirs(system).sort(), [...SYSTEM_TEST_DIRS].sort());

  const repo = tmp('rt-2154-repo-');
  const files = ['rational-trains/.gitattributes', 'rational-trains/lib/a.mjs', ...SYSTEM_TEST_DIRS.flatMap((d) => [`rational-trains/${d}/a.test.mjs`, `rational-trains/${d}/fixtures/b.json`])];
  for (const f of files) {
    fs.mkdirSync(path.dirname(path.join(repo, f)), { recursive: true });
    fs.writeFileSync(path.join(repo, f), f.endsWith('.gitattributes') ? read(`${systemPrefix()}.gitattributes`) : 'x\n');
  }
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));
  const git = (/** @type {string[]} */ ...args) => {
    const r = spawnSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', env });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout;
  };
  git('init', '-q');
  git('add', '-A');
  git('commit', '-q', '-m', 'a');
  const tar = path.join(repo, 'plugin.tar');
  git('archive', '--format=tar', '-o', tar, 'HEAD', 'rational-trains');
  const listed = spawnSync('tar', ['-tf', tar], { encoding: 'utf8' }).stdout.split('\n').filter(Boolean);
  assert.deepEqual(listed.filter((f) => /(^|\/)test(\/|$)/.test(f)), []);
  assert.ok(listed.includes('rational-trains/lib/a.mjs'), listed.join(', '));
});
