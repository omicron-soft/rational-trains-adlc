// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { after, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { judgeTool } from '../static/ratchet.mjs';
import { productAdapters } from '../static/registry.mjs';
import { declaredBy, limitOf, runStage } from '../static/run.mjs';
import { declarationProblems } from '../../lib/seams/validate.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE = path.join(here, 'fixtures/seams/static');
const FOLDER = '.rational/static';
const made = [];
after(() => made.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true })));
const scratch = (prefix) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  made.push(dir);
  return dir;
};
const sh = (cwd, ...args) => execFileSync('git', args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] }).toString('utf8').trim();
const declaration = JSON.parse(fs.readFileSync(path.join(FIXTURE, 'canary.json'), 'utf8'));

let witness;
const seen = () => fs.readFileSync(witness, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
const GIVEN = { CANARY_UNGRANTED: 'leaked', CANARY_GRANTED: 'yes', CANARY_TOKEN: 'token-value' };
beforeEach(() => {
  witness = path.join(scratch('rt-isolation-witness-'), 'witness.jsonl');
  Object.assign(process.env, GIVEN, { CANARY_WITNESS: witness });
});
after(() => Object.keys({ ...GIVEN, CANARY_WITNESS: '' }).forEach((name) => delete process.env[name]));

/**
 * A committed product repository with the canary as its module adapter, `invoke` and `spec` changing its declaration's,
 * `module` its source and `baseline` its baseline's mode and rules.
 */
function product(invoke = {}, { module = fs.readFileSync(path.join(FIXTURE, 'canary.mjs'), 'utf8'), spec = {}, baseline = { mode: 'report' } } = {}) {
  const root = scratch('rt-isolation-');
  fs.mkdirSync(path.join(root, FOLDER), { recursive: true });
  fs.mkdirSync(path.join(root, 'baseline'));
  fs.mkdirSync(path.join(root, 'static'));
  fs.writeFileSync(path.join(root, FOLDER, 'canary.mjs'), module);
  fs.writeFileSync(path.join(root, FOLDER, 'canary.json'), JSON.stringify({ ...declaration, invoke: { ...declaration.invoke, ...invoke }, spec: { ...declaration.spec, ...spec } }));
  fs.writeFileSync(path.join(root, 'baseline/canary.json'), JSON.stringify({ tool: 'canary', ...baseline }));
  sh(root, 'init', '-q', '-b', 'main');
  for (const [key, value] of [['user.name', 'Isolation Test'], ['user.email', 'isolation@example.invalid'], ['commit.gpgsign', 'false']]) sh(root, 'config', key, value);
  sh(root, 'add', '-A');
  sh(root, 'commit', '-q', '-m', 'the base');
  return { root, staticDir: path.join(root, 'static'), baselineDir: [path.join(root, 'baseline')], adapters: productAdapters({ root, folder: FOLDER, record: null }) };
}

const stage = async (p, options = {}) => {
  const results = await runStage({ root: p.root, staticDir: p.staticDir, baselineDir: p.baselineDir, reportDir: scratch('rt-isolation-report-'), log: () => {}, changed: null, adapters: p.adapters, ...options });
  return Object.fromEntries(results.map((r) => [r.tool, r]));
};

test('#462 the canary set in the factory and not granted is unreadable by the product module at import and at execution', async () => {
  // protects: the done-when, a product module evaluated only in a process with its declared environment
  const p = product();
  const by = await stage(p);
  assert.deepEqual([by.canary.status, by.canary.rules.canary.count], ['ok', 1], by.canary.reason);
  const [imported, ran] = seen();
  assert.notEqual(imported.imported, process.pid, 'never imported in the factory process');
  assert.deepEqual({ ...imported, imported: 0 }, { imported: 0, ungranted: null, granted: 'yes', token: null, environ: false });
  assert.deepEqual({ ...ran, ran: 0 }, { ran: 0, ungranted: null, granted: 'yes', token: null, secret: 'token-value' }, 'the secret by its handle alone');
  assert.equal(seen().length, 2);
});

test("#462 a product module's metadata is its declaration's, read without importing it in the factory's process", async () => {
  // protects: the module's own LIMIT_MS is never read, and nothing of it runs in the factory for limit, report-only or not-local
  const p = product();
  assert.equal(await limitOf('canary', { staticDir: p.staticDir, adapters: p.adapters }), 60000);
  assert.equal((await declaredBy('canary', { staticDir: p.staticDir, adapters: p.adapters })).notLocal, 'it reads its token in the cloud run only');
  const by = await stage(p, { local: true });
  assert.deepEqual([by.canary.status, by.canary.reason], ['did not run', 'it reads its token in the cloud run only']);
  assert.equal(fs.existsSync(witness), false, 'not imported anywhere');
});

test('#462 a secret the factory does not hold is a tool that did not run, and a module profile names one module from its folder', async () => {
  // protects: a named secret is resolved outside the child, never a run without it, and a module is never named outside its folder
  delete process.env.CANARY_TOKEN;
  const by = await stage(product());
  assert.deepEqual([by.canary.status, by.canary.reason], ['did not run', 'its secret CANARY_TOKEN is not set where the factory runs it']);
  assert.equal(fs.existsSync(witness), false);
  assert.deepEqual(declarationProblems({ ...declaration, invoke: { profile: 'module', argv: ['node', './canary.mjs'] } }), ["$.invoke.argv: the module profile names one module, from the declaration's folder (./ or ../)"]);
  const tests = JSON.parse(fs.readFileSync(path.join(here, 'fixtures/seams/tests/declaration.json'), 'utf8'));
  assert.deepEqual(declarationProblems({ ...tests, invoke: declaration.invoke }), ['$.invoke.profile: module, which only the static seam runs']);
});

test("#462 the system's own adapter keeps today's path, imported in the factory with its whole environment", async () => {
  // protects: the contrast the canary needs, and the system's adapters unchanged
  const p = product();
  fs.copyFileSync(path.join(FIXTURE, 'canary.mjs'), path.join(p.staticDir, 'canary.mjs'));
  const by = await stage({ ...p, adapters: null });
  assert.equal(by.canary.status, 'did not run');
  assert.match(by.canary.reason, /sets LIMIT_MS "read from the declaration, never from here"/);
  assert.deepEqual(seen().map((line) => [line.imported === process.pid, line.ungranted]), [[true, 'leaked']]);
});

test("#1313 a module's drift and notes reach the ratchet, which reports a car's drift and fails a release's", async () => {
  // protects: C8, drift is reported, not failed, for a product's module adapter as for the system's own
  const note = 'left-pad@1.3.0 GHSA-abcd-efgh-ijkl';
  const module = `export async function run() {\n  return { version: '1.0.0', findings: [{ rule: 'canary', file: 'app/main.py', line: 1, drift: true, note: '${note}' }] };\n}\n`;
  const p = product({}, { module, baseline: { mode: 'enforce', rules: { canary: 0 } } });
  const reportDir = scratch('rt-isolation-drift-');
  const by = await stage(p, { reportDir });
  assert.equal(by.canary.status, 'ok', by.canary.reason);
  const [car, release] = [false, true].map((r) => judgeTool('canary', { reportDir, baselineDir: p.baselineDir, release: r }));
  const row = car.rules.find((r) => r.rule === 'canary');
  assert.deepEqual([row.change, row.drift, row.notes, car.failed], ['drift', 1, [note], false]);
  assert.deepEqual([release.rules.find((r) => r.rule === 'canary').change, release.failed], ['increase', true]);
});

test("L11 a module's ctx.tmp is its own temporary folder, removed afterwards, never kept in the uploaded report", async () => {
  // protects: a module modelled on gitleaks.mjs never uploads the raw findings it wrote to ctx.tmp
  const module = "import fs from 'node:fs';\nimport path from 'node:path';\nexport async function run(ctx) {\n  fs.writeFileSync(path.join(ctx.tmp, 'x'), 'raw findings');\n  return { version: '1.0.0', findings: [{ rule: 'canary', file: 'app/main.py', line: 1 }] };\n}\n";
  const reportDir = scratch('rt-isolation-tmp-');
  const by = await stage(product({}, { module }), { reportDir });
  assert.equal(by.canary.status, 'ok', by.canary.reason);
  assert.equal(fs.existsSync(path.join(reportDir, 'static', 'raw', 'canary', 'tmp')), false);
});

test('#1313 a module that leaves a timer open is answered when its run returns, never at its limit', async () => {
  // protects: C7, an open handle in a product's module never reads as timed out
  const module = "export async function run() {\n  setInterval(() => {}, 1000);\n  return { version: '1.0.0', findings: [{ rule: 'canary', file: 'app/main.py', line: 1 }] };\n}\n";
  const by = await stage(product({}, { module, spec: { limitMs: 20000 } }));
  assert.deepEqual([by.canary.status, by.canary.rules.canary.count], ['ok', 1], by.canary.reason);
  assert.ok(by.canary.seconds < 10, `${by.canary.seconds} s`);
});

test('#462 the validator dry-runs a module in the environment its declaration grants', () => {
  // protects: B1 evaluates a product's module the same way the stage does
  const run = spawnSync(process.execPath, [path.join(here, '../../lib/seams/validate.mjs'), path.join(FIXTURE, 'canary.json')], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(seen().map(({ ungranted, granted, token }) => [ungranted, granted, token]), [[null, 'yes', null], [null, 'yes', null]]);
  assert.equal(seen()[1].secret, 'token-value');
});
