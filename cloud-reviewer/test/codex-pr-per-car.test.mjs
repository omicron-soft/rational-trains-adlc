// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { planLogin, reviewPr } from '../codex-train.mjs';
import { carContext, reviewIn } from '../codex-pr.mjs';
import { buildCar, readyToDeploy } from '../car-report.mjs';
import { execution, recordAuthor } from '../../lib/execution-identity.mjs';
import { countsOnLadder, failureOf, NO_PLAN_LOGIN, NOT_RUN_BY_RULE, NOT_STARTED, PLAN_LIMIT, reviewsHold, ruledOut } from '../lib/ladder.mjs';
import { reviewsDir } from '../../lib/reviewers.mjs';
import { refusedLine, sandboxVerdict } from '../lib/codex-sandbox.mjs';

const H1 = '1'.repeat(40);
const H2 = '2'.repeat(40);
const PLAN = Object.freeze({ kind: 'chatgpt', billing: 'subscription' });
const CAR = Object.freeze({ keys: ['sonnet', 'codex'], level: 'project', error: null, due: ['codex'] });
const tmp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const row = (body, name) => body.split('\n').find((l) => l.startsWith(`| ${name} |`));

// A stand-in codex: `login status` says what mode.json names; `exec` hits the plan's limit. Every call is logged.
const STAND_IN = String.raw`
const fs = require('node:fs');
const path = require('node:path');
const mode = JSON.parse(fs.readFileSync(path.join(__dirname, 'mode.json'), 'utf8'));
const args = process.argv.slice(2);
fs.appendFileSync(path.join(__dirname, 'calls.jsonl'), JSON.stringify({ args, key: Boolean(process.env.CODEX_API_KEY || process.env.OPENAI_API_KEY) }) + '\n');
if (args[0] === 'login') {
  if (mode.status == null) process.exit(1);
  process.stdout.write(mode.status + '\n');
  process.exit(0);
}
fs.readFileSync(0, 'utf8');
process.stdout.write(JSON.stringify({ type: 'turn.failed', error: { message: 'You have hit your usage limit.', codex_error_info: 'usage_limit_reached', resets_at: 1795000000 } }) + '\n');
process.exit(1);
`;

function standIn(status) {
  const dir = tmp('codex-1567-bin-');
  fs.writeFileSync(path.join(dir, 'codex'), `#!${process.execPath}\n${STAND_IN}`, { mode: 0o755 });
  fs.writeFileSync(path.join(dir, 'mode.json'), JSON.stringify({ status }));
  const file = path.join(dir, 'calls.jsonl');
  return { dir, calls: () => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []) };
}

async function withEnv(vars, fn) {
  const before = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  const put = (k, v) => (v === undefined ? delete process.env[k] : (process.env[k] = v));
  for (const [k, v] of Object.entries(vars)) put(k, v);
  try {
    return await fn();
  } finally {
    for (const [k, v] of Object.entries(before)) put(k, v);
  }
}

async function quiet(fn) {
  const write = process.stderr.write;
  process.stderr.write = () => true;
  try {
    return await fn();
  } finally {
    process.stderr.write = write;
  }
}

// protects: a car's Codex started on an API-key, unknown or unreadable login, which bills the Platform key
test('#1567 a login that is not a ChatGPT plan spawns no review: its result says so, and the car report reads it', async () => {
  const logins = [
    ['an API key', 'Logged in using an API key - (masked)', /API key/],
    ['an unknown login', 'Logged in somehow', /names no ChatGPT plan/],
    ['no login', null, /not installed or its login could not be read/],
  ];
  for (const [what, status, why] of logins) {
    const codex = standIn(status);
    const cache = tmp('codex-1567-cache-');
    await withEnv({ PATH: `${codex.dir}${path.delimiter}${process.env.PATH}`, XDG_CACHE_HOME: cache }, async () => {
      const dir = reviewsDir();
      const checkedOut = { repo: cache, view: { headRefOid: H1, title: 'x (#1567)' }, base: 'b'.repeat(40), out: path.join(dir, 'codex-1567'), checkout: cache, allFiles: ['a.js'] };
      const done = await reviewIn({ pr: 1567 }, checkedOut, { review: () => assert.fail(`${what}: no review`), dir, journal: false });
      assert.deepEqual(codex.calls().map((c) => c.args.join(' ')), ['login status'], `${what}: only the login was asked`);
      assert.ok(done.result.gate.startsWith(`FAIL (Codex: ${NO_PLAN_LOGIN}; `), done.result.gate);
      assert.match(done.result.gate, why);
      assert.deepEqual([failureOf(done.result.gate), ruledOut(done.result.gate)], ['error', true]);
      const saved = JSON.parse(fs.readFileSync(path.join(dir, 'codex-1567', 'pr-1567', 'result.json'), 'utf8'));
      assert.equal(saved.head, H1);
      assert.ok(fs.existsSync(path.join(dir, `codex-1567-${H1}.json`)), 'its per-head copy, for a later round');
      const sonnet = path.join(cache, 'sonnet.json');
      fs.writeFileSync(sonnet, JSON.stringify({ kind: 'claude-review', model: 'claude-sonnet-5-5', head: H1, gate: 'PASS (no findings)', kept: [], dropped: [], stray: [], changedRead: 1, readable: 1, seconds: 60 }));
      const car = buildCar({ pr: 1567, view: { headRefName: 'feat/1567-x', headRefOid: H1, title: 'x (#1567)', commits: [{ oid: H1 }] }, a: { sonnet, tests: path.join(cache, 'none.json') }, car: CAR });
      assert.match(row(car.body, 'gate'), new RegExp(`\\| ✗ error: .*${NO_PLAN_LOGIN}`));
      assert.equal(readyToDeploy({ rounds: car.rounds, testsPassed: true, head: H1 }), true, `${what}: it never holds the car`);
    });
  }
  assert.deepEqual(planLogin({ status: () => 'Logged in using ChatGPT' }), { login: PLAN, skip: null });
});

// protects: [2099-41408f] a car's Codex review spent on a host whose sandbox is known refused, or skipped without its cure
test("[2099-41408f] a cached refused sandbox spends no Codex run: review_landed carries the cure, and the gate is the not run that sends the car on Sonnet's round", async () => {
  const LINE = 'bwrap: loopback: Failed RTM_NEWADDR';
  const proc = () => '1\n';
  const cacheFile = path.join(tmp('codex-2100-cache-'), 'codex-sandbox.json');
  const run = (/** @type {string} */ cmd, /** @type {string[]} */ args) => (cmd === 'codex' && args[0] === '--version' ? { status: 0, stdout: 'codex-cli 0.166.0\n', stderr: '' } : assert.fail(`no Codex run: ${cmd} ${args.join(' ')}`));
  const at = { cache: cacheFile, run, read: proc, kernel: '6.8.0-49-generic' };
  sandboxVerdict({ ...at, probe: () => ({ state: 'refused', refusal: LINE }) });
  const sandbox = () => sandboxVerdict({ ...at, probe: () => assert.fail('the kept verdict is read, no probe') });
  const cache = tmp('codex-2100-out-');
  /** @type {any[]} */
  const events = [];
  await withEnv({ XDG_CACHE_HOME: cache, RT_QUALITY_OFF: '1' }, async () => {
    const dir = reviewsDir();
    const checkedOut = { repo: cache, view: { headRefOid: H1, title: 'x (#2100)' }, base: 'b'.repeat(40), out: path.join(dir, 'codex-2100'), checkout: cache, allFiles: ['a.js'] };
    const done = await reviewIn({ pr: 2100 }, checkedOut, { login: () => ({ login: PLAN, skip: null }), sandbox, review: () => assert.fail('no review'), dir, write: async (t) => void events.push(...t.car_events) });
    const gate = `not run (${refusedLine(LINE, { read: proc })})`;
    assert.equal(done.result.gate, gate);
    assert.ok(gate.length <= 200 && gate.includes('AppArmor userns profile'), gate);
    assert.deepEqual(events.map((e) => [e.stage, e.detail]), [['review_landed', gate]]);
    assert.ok(String(done.result.gate).includes('not run'), "codex-pr's main exits 1: the car goes on Sonnet's round");
    assert.equal(failureOf(done.result.gate), 'error');
  });
});

// protects: a per-car plan limit retried on the Platform key, or said as a key that is missing
test('#1567 a ChatGPT plan limit on a car starts no Platform-key retry, whatever key the settings hold', async () => {
  const codex = standIn('Logged in using ChatGPT');
  const repo = tmp('codex-1567-repo-');
  git(repo, 'init', '-q', '-b', 'main');
  fs.mkdirSync(path.join(repo, 'src'));
  fs.writeFileSync(path.join(repo, 'src', 'a.js'), 'export const a = 1;\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'base');
  const base = git(repo, 'rev-parse', 'HEAD');
  fs.writeFileSync(path.join(repo, 'src', 'a.js'), 'export const a = 2;\n');
  git(repo, 'commit', '-qam', 'change');
  const head = git(repo, 'rev-parse', 'HEAD');
  const out = tmp('codex-1567-out-');
  const ctx = carContext({ repo, checkout: repo, to: head, out, model: 'gpt-6.1-sol', effort: 'high', timeoutMs: 30_000, rates: null, allFiles: ['src/a.js'], login: PLAN, fallbackKey: () => assert.fail('a car never reads the fallback key'), notice: () => assert.fail('nothing to push') });
  const summary = await withEnv({ PATH: `${codex.dir}${path.delimiter}${process.env.PATH}`, OPENAI_API_KEY: 'a-platform-key', CODEX_API_KEY: undefined }, () => quiet(() => reviewPr({ pr: 1567, merge: head, base, title: 'x', open: true }, ctx)));
  const runs = codex.calls().filter((c) => c.args[0] === 'exec');
  assert.equal(runs.length, 1, 'one attempt, no retry');
  assert.equal(runs[0].key, false, 'no key reached the plan run');
  assert.equal(summary.planLimitHit, true);
  assert.equal(summary.fallback, false);
  assert.equal(summary.billing, 'subscription');
  assert.match(summary.gate, new RegExp(`^FAIL \\(Codex: ${PLAN_LIMIT}; it resets `));
  assert.deepEqual([failureOf(summary.gate), ruledOut(summary.gate)], ['error', true]);
});

// protects: a configured Codex hidden until it lands, a failed or timed-out one holding the car, or one in round 2
test('#1567 the car report: Codex due in round 1 shows before its result, its failure never holds, round 2 reads the rule', () => {
  const cache = tmp('codex-1567-report-');
  const before = process.env.XDG_CACHE_HOME;
  process.env.XDG_CACHE_HOME = cache;
  try {
    const dir = reviewsDir();
    fs.mkdirSync(dir, { recursive: true });
    const put = (name, value) => (fs.writeFileSync(path.join(cache, name), JSON.stringify(value)), path.join(cache, name));
    const none = path.join(cache, 'none.json');
    const sonnet = (head) => put(`sonnet-${head[0]}.json`, { kind: 'claude-review', model: 'claude-sonnet-5-5', head, gate: 'PASS (no findings)', kept: [], dropped: [], stray: [], changedRead: 1, readable: 1, seconds: 60 });
    const view = (head) => ({ headRefName: 'feat/1567-x', headRefOid: head, title: 'x (#1567)', commits: [{ oid: H1 }, ...(head === H2 ? [{ oid: H2 }] : [])] });
    const at = '2026-11-23T10:00:00.000Z';

    const codexCell = (car) => {
      const cells = row(car.body, 'gate').split('|').map((c) => c.trim());
      assert.equal(car.body.split('\n').find((l) => l.startsWith('| | ')).split('|')[3].trim(), 'Codex', 'its column is second, beside Sonnet');
      return cells[3];
    };
    assert.equal(codexCell(buildCar({ pr: 1567, view: view(H1), a: { sonnet: sonnet(H1), codex: none, tests: none }, at, car: CAR })), NOT_STARTED);
    fs.writeFileSync(path.join(dir, 'codex-1567.start.json'), JSON.stringify({ head: H1, startedAt: '2026-11-23T09:58:00.000Z', timeoutSeconds: 1800, pid: 1 }));
    assert.equal(codexCell(buildCar({ pr: 1567, view: view(H1), a: { sonnet: sonnet(H1), codex: none, tests: none }, at, car: CAR })), 'running (not blocking)');

    const timedOut = put('codex-out.json', { kind: 'codex-review', merge: H1, head: H1, gate: 'FAIL (killed by SIGKILL, empty answer)', kept: [], dropped: [], stray: [], readable: 1, changedRead: 0, seconds: 1800 });
    const first = buildCar({ pr: 1567, view: view(H1), a: { sonnet: sonnet(H1), codex: timedOut, tests: none }, at, car: CAR });
    assert.match(codexCell(first), /^✗ error: /);
    assert.equal(readyToDeploy({ rounds: first.rounds, testsPassed: true, head: H1 }), true, 'a timed-out Codex never holds the car');

    const alone = buildCar({ pr: 1567, view: view(H1), a: { sonnet: none, codex: put('codex-pass.json', { kind: 'codex-review', merge: H1, head: H1, gate: 'PASS (no findings)', kept: [], dropped: [], stray: [], readable: 1, changedRead: 1 }), tests: none }, at, car: CAR });
    assert.equal(countsOnLadder(alone.rounds[0]), false, "a Codex review alone is no round: Sonnet's is");
    assert.equal(readyToDeploy({ rounds: alone.rounds, testsPassed: true, head: H1 }), false);

    fs.writeFileSync(first.files.rounds, JSON.stringify(first.rounds));
    fs.rmSync(path.join(dir, 'codex-1567.start.json'));
    const second = buildCar({ pr: 1567, view: view(H2), a: { sonnet: sonnet(H2), codex: timedOut, tests: none }, at, car: CAR });
    assert.equal(codexCell(second), NOT_RUN_BY_RULE);
    assert.match(second.body, /_Codex reviews round 1 only \(#1567\): rounds 2 and 3 are Sonnet's alone/);
  } finally {
    if (before === undefined) delete process.env.XDG_CACHE_HOME;
    else process.env.XDG_CACHE_HOME = before;
    fs.rmSync(cache, { recursive: true, force: true });
  }
});

// protects: a Codex P1 that lands after the head moved on, judged real, while the queue still lets the car merge
test("#1567 a late Codex review's verified real finding holds the merge, as the round's own would", () => {
  const cache = tmp('codex-1567-late-');
  const before = process.env.XDG_CACHE_HOME;
  process.env.XDG_CACHE_HOME = cache;
  try {
    const dir = reviewsDir();
    fs.mkdirSync(dir, { recursive: true });
    const none = path.join(cache, 'none.json');
    const sonnet = path.join(cache, 'sonnet.json');
    fs.writeFileSync(sonnet, JSON.stringify({ kind: 'claude-review', model: 'claude-sonnet-5-5', head: H1, gate: 'PASS (no findings)', kept: [], dropped: [], stray: [], changedRead: 1, readable: 1, seconds: 60 }));
    const view = (head) => ({ headRefName: 'feat/1567-x', headRefOid: head, title: 'x (#1567)', commits: [{ oid: H1 }, ...(head === H2 ? [{ oid: H2 }] : [])] });
    const first = buildCar({ pr: 1567, view: view(H1), a: { sonnet, codex: none, tests: none }, car: CAR });
    fs.writeFileSync(first.files.rounds, JSON.stringify(first.rounds));
    fs.writeFileSync(path.join(dir, `codex-1567-${H1}.json`), JSON.stringify({ kind: 'codex-review', merge: H1, head: H1, gate: 'FAIL (1 critical finding)', kept: [{ severity: 'P1', title: 'the guard is gone', where: 'a.js:1' }], dropped: [], stray: [], readable: 1, changedRead: 1 }));
    recordAuthor(1567, execution('claude-code', 'developer-session'), { dir });
    const judge = (verdict) => buildCar({ pr: 1567, view: view(H2), a: { sonnet: none, codex: none, tests: none, verdict: verdict ? [verdict] : [], by: execution('claude-code', 'verifier-session') }, car: CAR });
    const pending = judge(null);
    assert.equal(pending.late.length, 1, 'a late review of round 1');
    assert.match(String(reviewsHold({ rounds: pending.rounds, head: H2 })), /waits for its verdict: R1C1/);
    const real = judge('R1C1=real:the guard is restored in the next commit');
    assert.match(String(reviewsHold({ rounds: real.rounds, head: H2 })), /round 1 has a verified real blocking finding: R1C1/);
    assert.equal(real.rounds[0].lateFindings[0].by.session, 'verifier-session', "a late review's verdict keeps its verifier");
    assert.equal(readyToDeploy({ rounds: real.rounds, testsPassed: true, head: H2 }), false);
    assert.equal(readyToDeploy({ rounds: judge('R1C1=false:the guard moved').rounds, testsPassed: true, head: H2 }), true, 'a false one holds nothing');
  } finally {
    if (before === undefined) delete process.env.XDG_CACHE_HOME;
    else process.env.XDG_CACHE_HOME = before;
    fs.rmSync(cache, { recursive: true, force: true });
  }
});
