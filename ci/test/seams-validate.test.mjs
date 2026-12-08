// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { declarationProblems, dryRun, resultProblems, STATES } from '../../lib/seams/validate.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES = path.join(here, 'fixtures', 'seams');
const LIB = path.join(here, '..', '..', 'lib', 'seams');
const SEAMS = ['runner', 'prepare', 'tests', 'static', 'checks', 'doctor'];
const json = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const fixture = (seam, name) => json(path.join(FIXTURES, seam, `${name}.json`));
const validate = (...args) => spawnSync(process.execPath, [path.join(LIB, 'validate.mjs'), ...args], { encoding: 'utf8' });
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'seams-454-'));

function declared(seam, argv, change = {}) {
  const file = path.join(tmp(), 'declaration.json');
  fs.writeFileSync(file, JSON.stringify({ ...fixture(seam, 'declaration'), invoke: { profile: 'command', argv }, ...change }));
  return file;
}
const standIn = (template, ...mode) => ['node', path.join(FIXTURES, 'adapter.mjs'), path.join(FIXTURES, template, 'result.json'), ...mode];

test('each seam has a concrete declaration and result that hold the envelope and its own table', () => {
  // protects: the six seams' contracts accept the documents they were written for
  assert.deepEqual(json(path.join(LIB, 'envelope.schema.json')).$defs.seam.enum, SEAMS);
  for (const seam of SEAMS) {
    assert.deepEqual(declarationProblems(fixture(seam, 'declaration')), [], seam);
    assert.deepEqual(resultProblems(fixture(seam, 'result')), [], seam);
  }
});

const READ = new Set(['$schema', '$id', '$defs', '$ref', 'title', 'description', 'type', 'enum', 'const', 'pattern', 'minLength', 'maxLength', 'minimum', 'minItems', 'required', 'properties', 'additionalProperties', 'items']);
function keywords(s, out = new Set()) {
  if (!s || typeof s !== 'object') return out;
  for (const [k, v] of Object.entries(s)) {
    out.add(k);
    if (k === '$defs' || k === 'properties') Object.values(v).forEach((sub) => keywords(sub, out));
    if (k === 'items' || k === 'additionalProperties') keywords(v, out);
  }
  return out;
}

test('every table uses only the JSON Schema the validator reads', () => {
  // protects: a keyword the validator would skip never stands in a table as if it were checked
  const tables = fs.readdirSync(LIB).filter((name) => name.endsWith('.schema.json'));
  assert.deepEqual(tables.sort(), ['envelope', 'paths', 'adapter', ...SEAMS].map((name) => `${name}.schema.json`).sort());
  for (const name of tables) assert.deepEqual([...keywords(json(path.join(LIB, name)))].filter((k) => !READ.has(k)), [], name);
});

test('the command dry-runs each seam’s adapter on a fixture tree and exits 0', () => {
  // protects: the validator's whole path, from a declaration file to the result its adapter wrote
  for (const seam of SEAMS) {
    const r = validate(path.join(FIXTURES, seam, 'declaration.json'));
    assert.equal(r.status, 0, `${seam}: ${r.stderr}`);
    assert.match(r.stdout, /hold the envelope/);
  }
  const tree = tmp();
  fs.writeFileSync(path.join(tree, 'pyproject.toml'), '[project]\nname = "fixture"\n');
  fs.mkdirSync(path.join(tree, '.git'));
  assert.equal(validate(path.join(FIXTURES, 'tests', 'declaration.json'), '--tree', tree).status, 0);
});

test('#1315 a dry run on a symlinked tree copies its target, and never commits in the repository it points at', () => {
  // protects: a developer's uncommitted work committed as "the dry run" through a link to their checkout
  const repo = tmp();
  const git = (...args) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' });
  fs.writeFileSync(path.join(repo, 'kept.txt'), 'committed\n');
  git('init', '-q');
  git('add', '-A');
  git('commit', '-q', '-m', 'the developer');
  fs.writeFileSync(path.join(repo, 'kept.txt'), 'edited, not committed\n');
  fs.writeFileSync(path.join(repo, 'staged.txt'), 'staged\n');
  git('add', 'staged.txt');
  fs.writeFileSync(path.join(repo, 'new.txt'), 'untracked\n');
  const state = () => [git('rev-parse', 'HEAD'), git('ls-files', '--stage'), git('status', '--porcelain'), git('log', '--format=%s'), ...['kept.txt', 'staged.txt', 'new.txt'].map((f) => fs.readFileSync(path.join(repo, f), 'utf8'))];
  const before = state();
  const link = path.join(tmp(), 'checkout');
  fs.symlinkSync(repo, link);
  const r = validate(path.join(FIXTURES, 'tests', 'declaration.json'), '--tree', link);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(state(), before);
});

test("#1506 a doctor declaration and its result hold; a found of two lines, or longer than a line, does not", () => {
  // protects: a product's check prints one line of the doctor's, never a value pasted whole
  const result = fixture('doctor', 'result');
  const decl = fixture('doctor', 'declaration');
  assert.deepEqual([declarationProblems(decl), resultProblems(result)], [[], []]);
  assert.deepEqual(resultProblems({ ...result, payload: { found: 'one\ntwo' } }), ['$.payload.found: "one\\ntwo" does not match ^[^\\r\\n]+$']);
  assert.deepEqual(resultProblems({ ...result, payload: { found: 'x'.repeat(201) } }), ['$.payload.found: longer than 200']);
  assert.deepEqual(declarationProblems({ ...decl, spec: { ...decl.spec, platforms: ['win32'] } }), ['$.spec.platforms[0]: "win32", not one of "linux", "wsl", "darwin"']);
});

test('a broken result is refused, each problem named', () => {
  // protects: a result the factory could not trust never reads as one that holds
  const result = fixture('tests', 'result');
  const without = (drop) => Object.fromEntries(Object.entries(result).filter(([k]) => k !== drop));
  assert.deepEqual(resultProblems(without('state')), ['$.state: missing']);
  assert.deepEqual(resultProblems({ ...result, source: { tree: result.source.tree } }), ['$.source.commit: missing']);
  assert.deepEqual(resultProblems({ ...result, contract: 2 }), ['$.contract: 2, not one of 1']);
  const theirs = resultProblems({ ...fixture('static', 'result'), payload: result.payload });
  assert.ok(theirs.includes('$.payload.rules: missing') && theirs.includes('$.payload.exit: not in the contract'), theirs.join('\n'));
  assert.deepEqual(resultProblems({ ...result, state: 'unavailable' }), ['$.reason: missing, and the state unavailable says why', '$.payload: the state unavailable ran nothing, so it carries none']);
  assert.deepEqual(resultProblems({ ...without('payload'), state: 'passed' }), ["$.payload: missing, and the state passed carries the seam's"]);
  assert.deepEqual(resultProblems({ ...without('payload'), state: 'absent' }), []);
  assert.deepEqual(resultProblems({ ...result, raw: '../outside.xml' }).length, 1);
});

test('a broken declaration is refused, and the command lists every problem with exit 1', () => {
  // protects: an adapter the factory would run is checked before it runs
  const decl = fixture('checks', 'declaration');
  assert.deepEqual(declarationProblems({ ...decl, contract: 2 }), ['$.contract: 2, not one of 1']);
  assert.deepEqual(declarationProblems({ ...decl, seam: 'deploy' }), ['$.seam: "deploy", not one of "runner", "prepare", "tests", "static", "checks", "doctor"']);
  assert.ok(declarationProblems({ ...decl, seam: 'tests' }).includes('$.spec.report: missing'));
  const r = validate(declared('checks', [], { enforcement: 'sometimes' }));
  assert.equal(r.status, 1);
  assert.match(r.stderr, /\$\.invoke\.argv: fewer than 1 items/);
  assert.match(r.stderr, /\$\.enforcement: "sometimes", not one of "enforce", "report"/);
});

test('a dry run refuses a result that does not answer its invocation', () => {
  // protects: an adapter is trusted only on the commit, the seam and the folder it was asked about
  const another = validate(declared('tests', standIn('tests', '--another-commit')));
  assert.equal(another.status, 1);
  assert.match(another.stderr, /\$\.source: .*not the invocation's/);
  assert.match(validate(declared('tests', standIn('static'))).stderr, /\$\.seam: "static", not the invocation's "tests"/);
  const nothing = validate(declared('tests', standIn('tests', '--write-nothing')));
  assert.match(nothing.stderr, /wrote no result to RT_SEAM_RESULT \(exit 3: the stand-in wrote nothing\)/);
  assert.match(validate(declared('tests', ['/no/such/adapter'])).stderr, /wrote no result to RT_SEAM_RESULT \(spawnSync \/no\/such\/adapter ENOENT\)/);
});

test('[1832-c7feeb] a dry run whose adapter wrote a valid result but timed out or was killed is a problem naming why', () => {
  // protects: an adapter cut short by the dry run's timeout or a signal read as holding because its result file was there
  const file = declared('tests', standIn('tests', '--hang'));
  assert.deepEqual(dryRun(file, json(file), undefined, 4000), ['the adapter wrote a result but did not finish (timed out after 4 s): a run cut short holds nothing']);
  const killed = declared('tests', standIn('tests', '--killed'));
  assert.deepEqual(dryRun(killed, json(killed), undefined), ['the adapter wrote a result but did not finish (killed by SIGKILL): a run cut short holds nothing']);
});

test('a dry run takes an adapter that writes 2 MiB to each stream, as the stage does (L1)', () => {
  // protects: spawnSync's 1 MiB default never fails a noisy adapter the stage accepts with ENOBUFS
  const noisy = validate(declared('tests', standIn('tests', '--noisy')));
  assert.equal(noisy.status, 0, noisy.stderr.slice(-500));
});

test('usage errors exit 2, a declaration that is not JSON exits 1', () => {
  // protects: a caller tells a wrong call from a wrong declaration by the exit code
  assert.equal(validate().status, 2);
  assert.equal(validate('--strict', path.join(FIXTURES, 'tests', 'declaration.json')).status, 2);
  assert.equal(validate(path.join(tmp(), 'missing.json')).status, 2);
  assert.equal(validate(path.join(FIXTURES, 'tests', 'declaration.json'), '--tree', path.join(tmp(), 'missing')).status, 2);
  const bad = path.join(tmp(), 'declaration.json');
  fs.writeFileSync(bad, '{ "contract": ');
  assert.equal(validate(bad).status, 1);
});

test('the state matrix covers every state, and report-only softens only an executed failure', () => {
  // protects: absent removes a step, unavailable stays red, and report-only never hides an unexecuted state
  assert.deepEqual(Object.keys(STATES), json(path.join(LIB, 'envelope.schema.json')).$defs.state.enum);
  const { gates } = json(path.join(LIB, 'states.json'));
  for (const [name, state] of Object.entries(STATES)) {
    assert.ok(Object.hasOwn(gates, state.enforce.gate) && Object.hasOwn(gates, state.report.gate), name);
    if (!state.executed) assert.deepEqual(state.report, state.enforce, name);
  }
  assert.deepEqual(Object.keys(STATES).filter((s) => STATES[s].enforce.gate === 'no-step'), ['absent']);
  assert.deepEqual([STATES.failed.enforce.gate, STATES.failed.report.gate], ['fail', 'pass']);
  assert.deepEqual([STATES.unavailable.report.gate, STATES.unavailable.report.render], ['fail', 'red']);
  assert.deepEqual([STATES.disabled.enforce.gate, STATES.disabled.executed], ['pass', false]);
});
