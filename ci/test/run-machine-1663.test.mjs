import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { copySystem } from './fixtures/product.mjs';
import { renderReport, summarise, summaryLines } from '../report.mjs';
import { loadSettings } from '../../lib/settings.mjs';
import { systemRoot } from '../../lib/system-root.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const made = [];
after(() => made.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
const tmp = (prefix) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  made.push(dir);
  return dir;
};

const git = (dir, ...args) => {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: dir, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
};

// Provisioned at 10:01, done at 10:11: 660 billed seconds.
const DESCRIBE = '2026-10-15T10:00:00Z 2026-10-15T10:01:00Z 2026-10-15T10:11:00Z';
const COST = { E2_HIGHCPU_8: 0.221, E2_HIGHCPU_32: 0.885 };

/** A stand-in gcloud: the submitted config's machine lines go to the log, the build's summary and times come back. */
const GCLOUD = (log) => `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "${log}"
case "$1 $2" in
  "artifacts docker") case "$*" in *image_summary.digest*) printf 'sha256:%064d\\n' 0 ;; esac; exit 0 ;;
  "beta builds")
    while [ $# -gt 0 ]; do [ "$1" = --config ] && grep -E "machineType|RUN_MACHINE" "$2" | sed 's/^ */config: /' >> "${log}"; shift; done
    exit 0 ;;
  "storage cat") echo '{"buildId":"b-1663","verdict":"PASSED"}'; exit 0 ;;
  "builds describe") echo '${DESCRIBE}'; exit 0 ;;
esac
exit 1
`;

function product() {
  const dir = path.join(tmp('rt-1663-product-'), 'product');
  fs.cpSync(path.join(here, 'fixtures/blank-product'), dir, { recursive: true });
  copySystem(path.join(dir, 'rational-trains'), { tests: false });
  const { name } = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  fs.writeFileSync(path.join(dir, 'package-lock.json'), JSON.stringify({ name, lockfileVersion: 3, requires: true, packages: { '': { name } } }));
  fs.appendFileSync(path.join(dir, 'rational-trains.product.conf'), '\nRT_STATIC_BASELINES=none\nRT_APP_ENV_SECRET=none\nRT_SYSTEM_LANES=skip\n');
  fs.writeFileSync(path.join(dir, '.gitignore'), 'rational-trains.env\n');
  fs.writeFileSync(path.join(dir, 'rational-trains.env'), 'RT_GCP_PROJECT=example-project\nRT_DATASET=example_dataset\n');
  git(dir, 'init', '-q', '-b', 'feat/1663-x');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'fixture');
  return dir;
}

/** One cloud-test.sh run through the stand-in: its exit, output, gcloud calls and the cache it wrote. */
function cloudTest(dir, args, extra = {}) {
  const home = tmp('rt-1663-home-');
  const bin = path.join(home, 'bin');
  const log = path.join(home, 'gcloud.log');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'gcloud'), GCLOUD(log), { mode: 0o755 });
  const rest = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(RUN_|VITEST_|NODE_TEST_CONTEXT$|RT_TEST_|RT_CAR_TEST_|XDG_|RT_GCP_PROJECT$|RT_DATASET$)/.test(k)));
  const env = { ...rest, HOME: home, RT_TEST_REAL_HOME: home, TMPDIR: tmp('rt-1663-tmp-'), PATH: `${bin}:${process.env.PATH}`, npm_config_update_notifier: 'false', ...extra };
  const child = spawn('bash', ['rational-trains/ci/cloud-test.sh', '--no-local-static', ...args], { cwd: dir, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', (d) => (out += d));
  child.stderr.on('data', (d) => (out += d));
  return new Promise((resolve) =>
    child.on('close', (status) => {
      const calls = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean) : [];
      const cacheDir = path.join(home, '.cache/rt-cloud-test');
      const file = fs.existsSync(cacheDir) ? fs.readdirSync(cacheDir).find((f) => f.endsWith('.json') && f.startsWith('feat-1663-x')) : null;
      resolve({ status, out, calls, cache: file ? JSON.parse(fs.readFileSync(path.join(cacheDir, file), 'utf8')) : null });
    }),
  );
}

// protects: a car's or the queue's run sent to the 32-vCPU machine again, or a run priced at a machine it did not take
test('#1663 cloud-test.sh renders, submits and prices each kind of run at its own machine', { timeout: 300_000 }, async () => {
  const dir = product();
  const kinds = [
    ['a car run', [], {}, 'E2_HIGHCPU_8'],
    ['--full by hand', ['--full'], {}, 'E2_HIGHCPU_8'],
    ['a car run, RT_CAR_TEST_MACHINE=E2_HIGHCPU_32', [], { RT_CAR_TEST_MACHINE: 'E2_HIGHCPU_32' }, 'E2_HIGHCPU_32'],
    ['--release', ['--release'], {}, 'E2_HIGHCPU_32'],
    ['--coverage', ['--coverage'], {}, 'E2_HIGHCPU_32'],
    ['--survey', ['--survey'], {}, 'E2_HIGHCPU_32'],
    ['--release, RT_TEST_MACHINE=E2_HIGHCPU_8', ['--release'], { RT_TEST_MACHINE: 'E2_HIGHCPU_8' }, 'E2_HIGHCPU_8'],
  ];
  const runs = await Promise.all(kinds.map(([, args, extra]) => cloudTest(dir, args, extra)));
  kinds.forEach(([kind, , , machine], i) => {
    const { status, out, calls, cache } = runs[i];
    assert.equal(status, 0, `${kind}\n${out}`);
    assert.ok(calls.some((c) => c.startsWith('beta builds submit ')), `${kind}: submitted to the stand-in`);
    assert.deepEqual(calls.filter((c) => c.startsWith('config: ')), [`config: - 'RUN_MACHINE=${machine}'`, `config: machineType: ${machine}`], kind);
    assert.match(out, new RegExp(`^== tests in Cloud Build on ${machine}: `, 'm'), kind);
    assert.deepEqual([cache?.buildSeconds, cache?.provisionSeconds, cache?.costUsd], [600, 60, COST[machine]], kind);
  });
});

// protects: the machine missing from the TESTS line and the report's head, or named on a run on this machine
test('#1663 the TESTS line and the report head name the run\'s machine', () => {
  const env = { LINT_STATUS: '0', FORMAT_STATUS: '0', TYPECHECK_STATUS: '0', REVIEWER_STATUS: '0', CI_STATUS: '0', SERVICES_STATUS: '0', VITEST_STATUS: '0', RUN_SECONDS: '100', RUN_DIR: 'run-1' };
  const options = { baselineDir: tmp('rt-1663-baseline-'), changed: null, release: false, typingContext: null };
  const judged = (extra) => {
    const report = tmp('rt-1663-report-');
    fs.copyFileSync(path.join(here, 'fixtures/vitest-small.json'), path.join(report, 'vitest.json'));
    fs.writeFileSync(path.join(report, 'test-selection.json'), JSON.stringify({ version: 1, scope: 'full', reason: 'as --full asks', base: null, changed: [], always: [] }));
    return summarise(report, { ...env, ...extra }, options);
  };
  const cloud = judged({ RUN_MACHINE: 'E2_HIGHCPU_8' });
  assert.ok(summaryLines(cloud).includes('   TESTS full (as --full asks) on E2_HIGHCPU_8'));
  assert.match(renderReport(cloud), /Machine <code>E2_HIGHCPU_8<\/code>/);
  const local = judged({ RUN_MACHINE: '' });
  assert.equal(local.machine, undefined);
  assert.ok(summaryLines(local).includes('   TESTS full (as --full asks)'));
  assert.doesNotMatch(renderReport(local), /Machine <code>/);
});

// protects: the car machine's default or its two valid values drifting from the issue's E2_HIGHCPU_8 / E2_HIGHCPU_32
test('#1663 RT_CAR_TEST_MACHINE defaults to E2_HIGHCPU_8 beside RT_TEST_MACHINE\'s E2_HIGHCPU_32', () => {
  const settings = (env) => loadSettings({ env, root: null, localDir: null, repoRoot: systemRoot() });
  assert.deepEqual([settings({}).get('carTestMachine'), settings({}).get('testMachine')], ['E2_HIGHCPU_8', 'E2_HIGHCPU_32']);
  assert.equal(settings({ RT_CAR_TEST_MACHINE: 'E2_HIGHCPU_32' }).get('carTestMachine'), 'E2_HIGHCPU_32');
  assert.throws(() => settings({ RT_CAR_TEST_MACHINE: 'E2_HIGHCPU_16' }).get('carTestMachine'), /is not a test build machine/);
});
