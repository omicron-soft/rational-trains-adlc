// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { renderReport, summarise, summaryLines, SYSTEM_SKIPPED } from '../report.mjs';
import { blankSmoke, CHECKS, FAILED_MARK, judge, READ_CHECKS, smoke } from '../system-smoke.mjs';
import { BLANK_LEAKS, blankValues, MOVED_VALUES } from '../../lib/boundary.mjs';
import { MARK } from '../../train/deployment.mjs';
import { check, COPY_FILE, hashes, LAUNCHER_FILES, parseRecord, SYSTEM_DIR } from '../copy-integrity.mjs';
import { NAMES_ENV } from '../../lib/test-names.mjs';
import { COMMIT, copyIntegrity, options, product, read, root, side, SOURCE, summaryEnv, tmp } from './run-side.mjs';
import { FACTORY_REPO, PUBLIC_SOURCE, systemPrefix, systemRoot } from '../../lib/system-root.mjs';
import { copySystem } from './fixtures/product.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

test('#1810 a named deployment: the system lanes skipped, the smoke and the copy check run, a healthy copy passes', () => {
  const dir = product();
  const run = side(dir, { RUN_DEPLOYMENT: 'pilot' });
  assert.deepEqual(run.statuses, { reviewer: 'skipped', ci: 'skipped', smoke: '0', copy: '0' });
  assert.equal(run.at('reviewer.txt'), SYSTEM_SKIPPED);
  assert.match(run.at('smoke.txt'), /system smoke: ok, \d+ checks$/);
  assert.match(run.at('copy.txt'), new RegExp(`^copy integrity: ok, \\d+ files from ${SOURCE} at ${COMMIT}$`));
  const s = summarise(run.report, summaryEnv(run.statuses, { RUN_DEPLOYMENT: 'pilot', SYSTEM_LANES: run.systemLanes }), options());
  assert.equal(s.verdict, 'PASSED', s.failedGates.join(', '));
  assert.deepEqual([s.reviewer.skipped, s.ci.skipped, s.systemSmoke.status, s.systemSmoke.checks, s.copyIntegrity.state], [true, true, 0, CHECKS.length, 'ok']);
  assert.match(summaryLines(s)[0], new RegExp(`reviewer lane ${SYSTEM_SKIPPED}; runner lane ${SYSTEM_SKIPPED}; system smoke ok, ${CHECKS.length} checks; copy integrity ok, \\d+ files; static analysis`));
  const html = renderReport(s);
  assert.match(html, new RegExp(`<div class="v">${SYSTEM_SKIPPED}</div><div class="l">reviewer lane</div>`));
  assert.match(html, /<div class="v">ok, \d+ files<\/div><div class="l">copy integrity<\/div>/);
  assert.doesNotMatch(html, /The system in this tree/);

  fs.rmSync(path.join(dir, COPY_FILE));
  const bare = side(dir, { RUN_DEPLOYMENT: 'pilot' });
  assert.equal(bare.statuses.copy, '0');
  const absent = summarise(bare.report, summaryEnv(bare.statuses, { RUN_DEPLOYMENT: 'pilot', SYSTEM_LANES: bare.systemLanes }), options());
  assert.deepEqual([absent.verdict, absent.copyIntegrity.state], ['PASSED', 'absent'], 'no record: absent, fails nothing');
});

test('#1810 ACME: every lane as before, and a skip is never a pass without the smoke', () => {
  const first = side(product({ recorded: false, stub: true }), {});
  assert.deepEqual(first.statuses, { reviewer: '0', ci: '0', smoke: null, copy: null });
  assert.equal(first.systemLanes, 'run');
  const s = summarise(first.report, summaryEnv(first.statuses, { SYSTEM_LANES: 'run' }), options());
  assert.equal(s.verdict, 'PASSED', s.failedGates.join(', '));
  for (const key of ['systemSmoke', 'copyIntegrity', 'deployment']) assert.equal(key in s, false, key);
  assert.equal('skipped' in s.reviewer, false);
  assert.match(summaryLines(s)[0], /reviewer lane 1 pass, 0 fail; runner lane 1 pass, 0 fail; static analysis/);

  const skippedHere = summarise(first.report, summaryEnv({ ...first.statuses, reviewer: 'skipped' }, { SYSTEM_LANES: 'run' }), options());
  assert.deepEqual([skippedHere.verdict, skippedHere.failedGates], ['FAILED', ['reviewer']], 'a skip in ACME is a lane with no status');

  const named = side(product(), { RUN_DEPLOYMENT: 'pilot' });
  for (const f of ['smoke.status', 'copy.status', 'copy.json']) {
    const saved = fs.readFileSync(path.join(named.report, f));
    fs.rmSync(path.join(named.report, f));
    const v = summarise(named.report, summaryEnv(named.statuses, { RUN_DEPLOYMENT: 'pilot', SYSTEM_LANES: named.systemLanes }), options());
    assert.deepEqual([v.verdict, v.failedGates], ['FAILED', [f.startsWith('smoke') ? 'system-smoke' : 'copy-integrity']], `no ${f}`);
    fs.writeFileSync(path.join(named.report, f), saved);
  }
});

test('#1810 the smoke fails when a system module cannot load', () => {
  const dir = product({ recorded: false });
  const ok = smoke({ root: dir, env: { PATH: process.env.PATH, HOME: dir, ...NAMES_ENV } });
  assert.deepEqual(ok.filter((r) => !r.ok), [], JSON.stringify(ok));
  const file = path.join(dir, 'rational-trains/cloud-reviewer/car-report.mjs');
  fs.appendFileSync(file, "import './no-such-module-1810.mjs';\n");
  const broken = smoke({ root: dir, env: { PATH: process.env.PATH, HOME: dir, ...NAMES_ENV } });
  assert.deepEqual(broken.filter((r) => !r.ok).map((r) => r.name), ['imports rational-trains/cloud-reviewer/car-report.mjs']);
  assert.match(broken.find((r) => !r.ok)?.detail ?? '', /no-such-module-1810/);

  const run = side(dir, { RUN_DEPLOYMENT: 'pilot' });
  assert.equal(run.statuses.smoke, '1');
  const s = summarise(run.report, summaryEnv(run.statuses, { RUN_DEPLOYMENT: 'pilot', SYSTEM_LANES: run.systemLanes }), options());
  assert.deepEqual([s.verdict, s.failedGates], ['FAILED', ['system-smoke']]);
  assert.ok(summaryLines(s).includes('   SMOKE the system did not start here (smoke.txt has why): imports rational-trains/cloud-reviewer/car-report.mjs'));
  assert.match(renderReport(s), /The system did not start in this tree/);
  assert.ok(CHECKS.filter((c) => c.import).every((c) => !c.run), 'an import names no path in argv');
});

test('#1810 the copy check: one changed byte fails, the recorded copy passes, no record is absent', () => {
  const dir = product();
  assert.equal(copyIntegrity(dir, '--check').status, 0);
  assert.equal(check(dir).state, 'ok');
  const record = parseRecord(fs.readFileSync(path.join(dir, COPY_FILE), 'utf8'));
  assert.deepEqual([record.source, record.commit, [...record.files.keys()]], [SOURCE, COMMIT, [...hashes(dir).keys()]]);
  assert.deepEqual([...record.files.keys()], [...record.files.keys()].sort());

  for (const rel of LAUNCHER_FILES) fs.writeFileSync(path.join(dir, rel), '{}');
  fs.mkdirSync(path.join(dir, 'rational-trains/node_modules/x'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'rational-trains/node_modules/x/index.js'), '');
  assert.equal(check(dir).state, 'ok', "the launcher's files and node_modules are not the copy's");

  const target = path.join(dir, 'rational-trains/README.md');
  const before = fs.readFileSync(target);
  const edited = Buffer.from(before);
  edited[0] ^= 1;
  fs.writeFileSync(target, edited);
  const changed = copyIntegrity(dir, '--check');
  assert.equal(changed.status, 1);
  assert.match(changed.stdout, /^copy integrity: FAILED, rational-trains\/ differs from its record \(\d+ files from .*\): 1 changed, 0 added, 0 missing\n {3}changed rational-trains\/README\.md\n$/);
  fs.writeFileSync(target, before);

  fs.writeFileSync(path.join(dir, 'rational-trains/extra-1810.mjs'), '');
  assert.deepEqual(check(dir).added, ['rational-trains/extra-1810.mjs']);
  fs.rmSync(path.join(dir, 'rational-trains/extra-1810.mjs'));
  fs.renameSync(target, `${target}.moved`);
  assert.deepEqual([check(dir).state, check(dir).missing], ['failed', ['rational-trains/README.md']]);
  fs.renameSync(`${target}.moved`, target);
  assert.equal(check(dir).state, 'ok');

  fs.writeFileSync(path.join(dir, COPY_FILE), 'source x/y\ncommit nothex\n');
  assert.equal(copyIntegrity(dir, '--check').status, 1);
  fs.rmSync(path.join(dir, COPY_FILE));
  const absent = copyIntegrity(dir, '--check');
  assert.deepEqual([absent.status, absent.stdout], [0, `copy integrity: absent (no ${COPY_FILE}: the system is not a copy here)\n`]);

  const uploaded = [...read(`${systemPrefix()}ci/cloud-test.sh`).matchAll(/"\$tmp\/extra\/\$rt\/([^"]+\.json)"/g)].map((m) => `${SYSTEM_DIR}/${m[1]}`);
  assert.deepEqual([...new Set(uploaded)].sort(), [...LAUNCHER_FILES].sort());
  assert.equal(spawnSync(process.execPath, [`${systemPrefix()}ci/copy-integrity.mjs`, '--write', '--source', SOURCE], { cwd: root, encoding: 'utf8' }).status, 2, 'a record needs its commit');
});

const BLANK = path.join(here, 'fixtures/blank-product');
const byName = (results) => Object.fromEntries(results.map((r) => [r.name, r]));

test('#1926 the blank product: each check works or names its fact, and the facts come out in order', () => {
  const { results, questions } = blankSmoke({ product: BLANK, names: [] });
  assert.deepEqual(results.filter((r) => !r.ok), [], JSON.stringify(results, null, 1));
  assert.deepEqual(results.map((r) => r.name), [...CHECKS, ...READ_CHECKS].map((c) => c.name));
  const r = byName(results);
  assert.deepEqual(r['the next train version, nothing released yet'].facts, ['RT_VERSION_LINE']);
  for (const fact of ['RT_REPO_OWNER', 'RT_REPO_NAME', 'RT_GCP_PROJECT', 'RT_DATASET', 'RT_VERSION_LINE']) assert.ok(r['the deployment check'].facts?.includes(fact), fact);
  assert.ok(!r['the deployment check'].facts?.includes('RT_BOARD_NUMBER'), 'unset is no board, never a missing fact');
  for (const leak of BLANK_LEAKS.filter((l) => l.decision === 'filed')) assert.ok((r[leak.check].note ?? '').endsWith(`known leak, #${leak.issue}: ${leak.values.join(', ')}`), `${leak.check}: every value still to move is seen there`);

  assert.deepEqual(questions.slice(0, 3).map((q) => [q.variable, q.how]), [['RT_APP_DIR', 'given'], ['RT_QA_DIR', 'given'], ['RT_FLAG_REGISTRY', 'given']]);
  const how = Object.fromEntries(questions.map((q) => [q.variable, q.how]));
  assert.deepEqual([how.RT_VERSION_LINE, how.RT_REPO_OWNER, how.RT_VERSION_FILE, how.RT_PRODUCTION_URL], ['missing', 'missing', 'old path', 'old path']);
  const order = questions.map((q) => ['given', 'missing', 'old path'].indexOf(q.how));
  assert.deepEqual(order, [...order].sort((a, b) => a - b), 'given, then missing, then old paths');

  const names = new Set([...CHECKS, ...READ_CHECKS].map((c) => c.name));
  for (const l of BLANK_LEAKS) {
    assert.ok(names.has(l.check), `${l.check}: no check of that name`);
    assert.ok(l.values.every((v) => blankValues().includes(v)) && l.why.length > 20 && (l.decision === 'kept' || Number.isInteger(l.issue)), l.check);
  }
  assert.equal(FAILED_MARK, MARK.bad);
});

test('#1926 a first-product value planted back, and a read path that throws, fail the blank smoke', () => {
  const system = tmp('rt-1926-system-');
  copySystem(path.join(system, 'rational-trains'));
  const file = path.join(system, 'rational-trains/train/versions.mjs');
  const text = fs.readFileSync(file, 'utf8');
  const plant = (from, to) => {
    assert.ok(text.includes(from), from);
    fs.writeFileSync(file, text.replace(from, to));
    return byName(blankSmoke({ product: BLANK, system, names: [] }).results)['the next train version, nothing released yet'];
  };
  const back = plant('  if (value == null) {', '  if (value == null) return [0, 5];\n  if (value == null) {');
  assert.equal(back.ok, false);
  assert.match(back.detail, /^prints 0\.5: the first deployment's/);
  const thrown = plant('if (isMain(import.meta.url)) {', "if (isMain(import.meta.url)) {\n  throw new Error('planted: RT_VERSION_LINE');");
  assert.deepEqual([thrown.ok, thrown.facts], [false, []]);
  assert.match(thrown.detail, /^exit 1: [\s\S]*planted: RT_VERSION_LINE/);

  const own = tmp('rt-1926-own-');
  fs.cpSync(BLANK, own, { recursive: true });
  fs.appendFileSync(path.join(own, 'rational-trains.product.conf'), 'RT_VERSION_LINE=0.5\n');
  const mine = byName(blankSmoke({ product: own, names: [] }).results);
  assert.deepEqual([mine['the next train version, nothing released yet'].ok, mine['the next train version, nothing released yet'].facts], [true, []]);
  assert.equal(mine['the deployment check'].facts?.includes('RT_VERSION_LINE'), false);
});

test('#1926 judge: a leak is named per check, and a failure must name a fact the product lacks', () => {
  const blank = { scratch: '/tmp/acme/x', values: blankValues(['made-up-dataset']), unset: (v) => v === 'RT_VERSION_LINE' };
  const out = (status, stdout, stderr = '') => ({ status, signal: null, stdout, stderr });
  const check = { name: 'the release files' };
  assert.deepEqual(judge(check, out(0, '{"version":"VERSION"}'), blank), { name: 'the release files', ok: true, detail: '', note: 'known leak, #1581: VERSION', facts: [] });
  assert.match(judge({ name: 'the deployment check' }, out(0, '"VERSION"'), blank).detail, /^prints VERSION: the first deployment's/);
  assert.match(judge(check, out(0, 'made-up-dataset.table'), blank).detail, /^prints made-up-dataset/, "the deployment's own names");
  assert.equal(judge(check, out(0, 'read /tmp/acme/x/product/a'), blank).ok, true, 'the scratch folder is not the output');
  assert.equal(judge(check, out(1, '', 'RT_APP_DIR is wrong'), blank).ok, false, 'a fact the product gives is no missing one');
  assert.deepEqual(judge(check, out(1, `  ${FAILED_MARK} the line (RT_VERSION_LINE)\n  ✅ (RT_APP_DIR)`), blank).facts, ['RT_VERSION_LINE']);
  assert.deepEqual(judge(check, out(1, '  ✅ unset (RT_VERSION_LINE)'), blank).ok, false, "a ✅ line names no missing fact");
});

// protects: #734 the system's own repository, cited in the check's lines, is no leak of a first deployment sharing its owner
test("#734 judge: a citation of the system's repository never reads as the deployment's owner", () => {
  const owner = FACTORY_REPO.split('/')[0];
  const blank = { scratch: '/tmp/acme/x', values: blankValues([owner, 'first-product']), unset: () => false };
  const out = (stdout) => ({ status: 0, signal: null, stdout, stderr: '' });
  const check = { name: 'the deployment check' };
  assert.equal(judge(check, out(`  ➖ the session hook (the primary checkout follows main, ${FACTORY_REPO}#428)`), blank).ok, true);
  assert.equal(judge(check, out(`  the glossary: https://github.com/${PUBLIC_SOURCE}/blob/main/docs/glossary.md`), blank).ok, true, 'the public source, the factory\'s name its prefix');
  assert.match(judge(check, out(`  ✅ the remote: ${owner}/first-product`), blank).detail, new RegExp(`^prints ${owner}, first-product: the first deployment's`));
});
