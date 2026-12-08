// Imported first: the made-up names, before the code it tests.
import { NAMES_ENV } from '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { summarise, summaryLines } from '../report.mjs';
import { SEAMS } from '../../lib/boundary.mjs';
import { ENV_FILE, GATE_NAMES, isGates, loadSettings, PRODUCT_FILE } from '../../lib/settings.mjs';
import { systemPrefix, systemRoot } from '../../lib/system-root.mjs';
import { options, product, read, side, summaryEnv, tmp } from './run-side.mjs';

const NO_PROBES = { metadata: () => null, gcloud: () => null, gitRemote: () => null };
const SERVICE_TEST = (ok) => `import { test } from 'node:test';\nimport assert from 'node:assert/strict';\ntest('service', () => assert.ok(${ok}));\n`;

/** A product holding services/ with one test, passing or failing. @param {boolean} ok @param {string} [conf] */
function withServices(ok, conf = '') {
  const dir = product({ stub: true, conf });
  fs.mkdirSync(path.join(dir, 'services/test'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'services/test/a.test.mjs'), SERVICE_TEST(ok));
  return dir;
}

/** run-tests.sh's product lanes (RT_TEST_LANES) over `dir`, with a pnpm that runs `test:services` as node --test. @param {string} dir @param {string} lanes */
function productLanes(dir, lanes) {
  const lines = read(`${systemPrefix()}ci/run-tests.sh`).split('\n');
  const list = lines.findIndex((l) => l === 'lane_list=$(mktemp)');
  const from = lines.indexOf("# The product's extra lanes (RT_TEST_LANES), one after another from the root: a missing script fails its lane, never skips.");
  const to = lines.indexOf('lanes=$!');
  assert.ok(list >= 0 && from > list && to > from);
  const bin = tmp('rt-493-bin-');
  fs.writeFileSync(path.join(bin, 'pnpm'), '#!/usr/bin/env bash\n[ "$1 $2" = "run test:services" ] && exec node --test services/test/a.test.mjs\nexit 1\n', { mode: 0o755 });
  const report = path.join(dir, 'report');
  fs.mkdirSync(report, { recursive: true });
  const code = `set -uo pipefail\nsrc=${JSON.stringify(dir)}\nrt=${JSON.stringify(systemRoot())}\npm=pnpm\n${lines.slice(list, list + 2).join('\n')}\n${lines.slice(from, to + 1).join('\n')}\nwait "$lanes"\n`;
  const out = spawnSync('bash', ['-c', code], { cwd: dir, encoding: 'utf8', env: { PATH: `${bin}:${process.env.PATH}`, HOME: dir, ...NAMES_ENV, RUN_TEST_LANES: lanes } });
  assert.equal(out.status, 0, out.stderr);
  return report;
}

const SHIPPED = ['ci/run-tests.sh', 'ci/report.mjs', 'report/queries.sql', 'skills/train-weekly-report/SKILL.md'];
/** The first product's service, by the folder the seams record for it. */
const SERVICE = Object.keys(SEAMS).find((f) => f.startsWith('services/'))?.split('/')[1];

// protects: [493-e1326d] the system's run, report and weekly queries carry no product service
test('[493-e1326d] no product service is in the shipped universe', () => {
  assert.ok(SERVICE, "the seams name the first product's service");
  const banned = new RegExp(`test:services|${SERVICE}|lane services|SERVICES_STATUS|services\\.(txt|status)`, 'i');
  for (const file of SHIPPED) {
    const text = fs.readFileSync(path.join(systemRoot(), file), 'utf8');
    assert.doesNotMatch(text, banned, file);
  }
});

// protects: [493-688f74] a services/ folder alone is no lane, and a declared services lane runs and reports as a product lane
test('[493-688f74] services/ with no lane has no services lane; one declared in RT_TEST_LANES runs as a product lane', () => {
  const plain = withServices(false);
  const run = side(plain, {});
  assert.equal(run.at('services.status'), null, 'no services lane, never a failed one');
  const s = summarise(run.report, summaryEnv(run.statuses, { SYSTEM_LANES: run.systemLanes }), options());
  assert.equal(s.verdict, 'PASSED', s.failedGates.join(', '));
  assert.equal('services' in s, false);
  assert.doesNotMatch(summaryLines(s)[0], /services/);

  for (const ok of [true, false]) {
    const dir = withServices(ok);
    const report = productLanes(dir, 'services=test:services');
    assert.equal(fs.readFileSync(path.join(report, 'lane-services.status'), 'utf8').trim(), ok ? '0' : '1');
    const env = { ...summaryEnv({ reviewer: 'absent', ci: 'absent' }), PRODUCT_LANES: 'services=test:services' };
    const r = summarise(report, env, { ...options(), gates: 'tests lanes' });
    assert.deepEqual(r.productLanes?.map((l) => [l.name, l.status, l.pass, l.fail]), [['services', ok ? 0 : 1, ok ? 1 : 0, ok ? 0 : 1]]);
    assert.deepEqual([r.verdict, r.failedGates], ok ? ['PASSED', []] : ['FAILED', ['product:services']], 'the migrated policy: a failing services lane fails the run');
  }
});

/** RT_GATES as the product file sets it. @param {string} gates */
function gatesRead(gates) {
  const dir = tmp('rt-493-conf-');
  fs.mkdirSync(path.join(dir, '.git'));
  fs.writeFileSync(path.join(dir, PRODUCT_FILE), `RT_GATES=${gates}\n`);
  fs.writeFileSync(path.join(dir, ENV_FILE), '');
  return loadSettings({ env: {}, root: dir, repoRoot: dir, localDir: null, probes: NO_PROBES }).get('gates');
}

// protects: [493-79dfdb] a product file whose RT_GATES names the retired services gate is accepted, with one note naming RT_TEST_LANES
test('[493-79dfdb] RT_GATES naming services is accepted with one note naming RT_TEST_LANES, and enforces nothing', () => {
  assert.deepEqual([GATE_NAMES.gates.includes('services'), GATE_NAMES.retired.includes('services'), isGates('tests services lanes')], [false, true, true]);
  assert.equal(gatesRead('tests services lanes'), 'tests services lanes');

  const dir = withServices(false);
  const report = productLanes(dir, 'services=test:services');
  const env = { ...summaryEnv({ reviewer: 'absent', ci: 'absent' }), PRODUCT_LANES: 'services=test:services' };
  const s = summarise(report, env, { ...options(), gates: 'tests services' });
  assert.deepEqual([s.verdict, s.notEnforced], ['PASSED', ['product:services']], 'services alone enforces nothing, and says so');
  const note = /RT_GATES names services, a retired gate.*RT_TEST_LANES/;
  assert.equal(summaryLines(s).filter((l) => note.test(l)).length, 1);
  const migrated = summarise(report, env, { ...options(), gates: 'tests lanes' });
  assert.equal(summaryLines(migrated).some((l) => note.test(l)), false);
  assert.equal(read(PRODUCT_FILE).includes(' services '), false, "the system's own product file drops it");
});
