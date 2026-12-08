// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { costOf, requireCodexLogin, reviewPr } from '../codex-train.mjs';
import { finishTrain, runTrain } from '../lib/train-run.mjs';
import { modelStats, renderTrain, totalsOf } from '../car-report.mjs';
import { reviewRunRows } from '../../quality/reviews.mjs';
import { readTrainReviews, recordTrainReview, recordTrainVerdicts, trainRows, trainSection } from '../../quality/train-reviews.mjs';
import { renderCarSummary } from '../../quality/summary.mjs';
import { carFields } from '../../quality/project-fields.mjs';
import { codexOf } from '../../train/watch/train-status-brief.mjs';
import { assembleCars } from '../../quality/train-status.mjs';
import { renderStatus } from '../../quality/ride.mjs';

// Built at run time: written out whole, a key-shaped literal is what rational-trains/ci/lib.sh's upload scan refuses.
const KEY = ['sk', `${'fake'.repeat(8)}0290`].join('-');
const OTHER = ['sk', `${'other'.repeat(7)}0290`].join('-');
const RATES = { 'gpt-6.1-sol': { input: 2, cached_input: 0.1, cache_write: 2.5, output: 10 } };
const USAGE = { input_tokens: 100_000, cached_input_tokens: 40_000, output_tokens: 5_000 };
const tmp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const CODEX_SAYS = { chatgpt: 'Logged in using ChatGPT\n', 'api key': `Logged in using an API key - sk-proj-***${'x'.repeat(4)}\n` };

function repo() {
  const dir = tmp('codex-290-repo-');
  git(dir, 'init', '-q', '-b', 'main');
  fs.mkdirSync(path.join(dir, 'src'));
  fs.writeFileSync(path.join(dir, 'src', 'guard.js'), 'export const guard = (s) => s;\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'base');
  git(dir, 'checkout', '-q', '-b', 'feat/1');
  fs.writeFileSync(path.join(dir, 'src', 'guard.js'), 'export const guard = (session) => session?.user ?? null;\n');
  git(dir, 'commit', '-qam', 'feat/1');
  git(dir, 'checkout', '-q', 'main');
  git(dir, 'merge', '-q', '--no-ff', '-m', 'Merge pull request #901 from o/feat/1', 'feat/1');
  return { dir, to: git(dir, 'rev-parse', 'HEAD') };
}

// A stand-in `codex` ahead of the stubs: it records its argv and environment, reads the changed file and answers.
function standIn(dir, said = null) {
  const bin = path.join(dir, 'bin');
  const record = path.join(dir, 'calls.jsonl');
  fs.mkdirSync(bin, { recursive: true });
  const body = [
    `#!${process.execPath}`,
    "const fs = require('node:fs');",
    'const args = process.argv.slice(2);',
    `if (args[0] === 'login') { process.stderr.write(${JSON.stringify(said ?? '')}); process.exit(${said ? 0 : 1}); }`,
    `fs.appendFileSync(${JSON.stringify(record)}, JSON.stringify({ args, env: process.env }) + '\\n');`,
    "fs.writeFileSync(args[args.indexOf('-o') + 1], 'NO FINDINGS');",
    `const events = [{ type: 'item.completed', item: { type: 'command_execution', command: 'cat src/guard.js', exit_code: 0 } }, { type: 'turn.completed', usage: ${JSON.stringify(USAGE)} }];`,
    "process.stdout.write(events.map((e) => JSON.stringify(e)).join('\\n') + '\\n');",
  ].join('\n');
  fs.writeFileSync(path.join(bin, 'codex'), body, { mode: 0o755 });
  return { bin, calls: () => fs.readFileSync(record, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) };
}

async function withEnv(vars, fn) {
  const before = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  Object.assign(process.env, vars);
  try {
    return await fn();
  } finally {
    for (const [k, v] of Object.entries(before)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

const quiet = () => {};

test('the login is read for its kind: ChatGPT is subscription, an API key or anything else is platform key', () => {
  const said = [];
  const warn = (line) => said.push(line);
  assert.deepEqual(requireCodexLogin({ status: () => CODEX_SAYS['api key'], warn }), { kind: 'api key', billing: 'platform key' });
  assert.deepEqual(said, [], 'the key path says nothing new');
  assert.deepEqual(requireCodexLogin({ status: () => CODEX_SAYS.chatgpt, warn }), { kind: 'chatgpt', billing: 'subscription' });
  assert.deepEqual(requireCodexLogin({ status: () => 'Logged in using workload identity\n', warn }), { kind: 'unknown', billing: 'platform key' });
  assert.match(said.at(-1), /neither a ChatGPT plan nor an API key, so this run is recorded as platform key/);
  assert.ok(!said.join('\n').includes('sk-proj'), 'what the status said about the key is never printed');
  assert.throws(() => requireCodexLogin({ status: () => null, warn }), /`codex login` for a ChatGPT plan, or `codex login --with-api-key` with the OpenAI Platform key/);
});

test('the login status is read from the CLI, its stderr included', async () => {
  const dir = tmp('codex-290-status-');
  try {
    await withEnv({ PATH: `${standIn(dir, CODEX_SAYS.chatgpt).bin}${path.delimiter}${process.env.PATH}` }, () => {
      assert.equal(requireCodexLogin({ warn: quiet }).kind, 'chatgpt');
    });
    const other = tmp('codex-290-out-');
    await withEnv({ PATH: `${standIn(other).bin}${path.delimiter}${process.env.PATH}` }, () => {
      assert.throws(() => requireCodexLogin({ warn: quiet }), /not installed or not logged in/);
    });
    fs.rmSync(other, { recursive: true, force: true });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('an API-key login runs as before; a ChatGPT login gets no key and records subscription at the API price', async () => {
  const r = repo();
  const out = tmp('codex-290-run-');
  const codex = standIn(out);
  try {
    const results = {};
    await withEnv({ PATH: `${codex.bin}${path.delimiter}${process.env.PATH}`, OPENAI_API_KEY: KEY, CODEX_API_KEY: OTHER, CODEX_ACCESS_TOKEN: OTHER }, async () => {
      for (const kind of ['api key', 'chatgpt']) {
        const login = requireCodexLogin({ status: () => CODEX_SAYS[kind], warn: quiet });
        const train = [{ pr: 901, merge: r.to, title: 'feat: a guard' }];
        [results[kind]] = await runTrain({ repo: r.dir, to: r.to, train, out: path.join(out, kind.replace(' ', '-')), parallel: 1, review: reviewPr, extra: { model: 'gpt-6.1-sol', effort: 'high', timeoutMs: 30_000, rates: RATES, login } });
      }
    });
    const [keyed, plan] = codex.calls();
    const command = (call) => call.args.map((a) => a.replace(/\/[^ ]*codex-290-run-[^/]+\/(api-key|chatgpt)\//, '<out>/'));
    assert.deepEqual(command(keyed).slice(0, 3), ['exec', '-s', 'read-only']);
    assert.deepEqual(command(keyed), command(plan), 'the same command whatever the login');
    assert.deepEqual(command(keyed).slice(5), ['--json', '-o', '<out>/pr-901/answer.md', '-c', 'model="gpt-6.1-sol"', '-c', 'model_reasoning_effort="high"', '-c', 'shell_environment_policy.exclude=["*KEY*"]', '-']);
    assert.equal(keyed.env.OPENAI_API_KEY, KEY, 'the key path keeps its key');
    for (const env of [keyed.env, plan.env]) assert.ok(!('CODEX_API_KEY' in env) && !('CODEX_ACCESS_TOKEN' in env));
    assert.ok(!Object.values(plan.env).some((v) => v === KEY || v === OTHER), 'a ChatGPT login hands Codex no OpenAI key');
    assert.deepEqual(Object.keys(plan.env).sort(), Object.keys(keyed.env).filter((k) => k !== 'OPENAI_API_KEY').sort());

    const price = costOf({ input: USAGE.input_tokens, cached: USAGE.cached_input_tokens, output: USAGE.output_tokens }, 'gpt-6.1-sol', RATES);
    assert.deepEqual([results['api key'].billing, results['api key'].costUsd], ['platform key', price]);
    assert.deepEqual([results.chatgpt.billing, results.chatgpt.costUsd], ['subscription', price], 'cost_usd stays the API-price figure');

    const rows = (result) => reviewRunRows({ pr: 901, rounds: [{ head: r.to, codex: modelStats(result, [], 'Codex') }] })[0];
    assert.deepEqual([rows(results['api key']).billing, rows(results['api key']).cost_usd], ['platform key', price.toFixed(3)]);
    assert.deepEqual([rows(results.chatgpt).billing, rows(results.chatgpt).cost_usd], ['subscription', price.toFixed(3)]);
    const { billing, ...legacy } = results.chatgpt;
    assert.equal(billing, 'subscription');
    assert.equal(rows(legacy).billing, 'platform key', 'a result from before keeps the registry default');
  } finally {
    fs.rmSync(r.dir, { recursive: true, force: true });
    fs.rmSync(out, { recursive: true, force: true });
  }
});

const HEAD = (c) => c.repeat(40);
const result = (o) => ({ pr: 901, merge: HEAD('a'), head: HEAD('a'), title: 't', gate: 'PASS', kept: [], dropped: [], stray: [], readable: 1, changedRead: 1, seconds: 60, usage: { input: 10, cached: 5, output: 2 }, costUsd: 1.25, ...o });

test("a mixed history keeps each run's billing in the car report and the close-out, with both subtotals", async () => {
  const rounds = [{ head: HEAD('a'), codex: modelStats(result({ billing: 'subscription' }), [], 'Codex') }, { head: HEAD('b'), codex: modelStats(result({ head: HEAD('b'), costUsd: 2.25, billing: 'platform key' }), [], 'Codex') }];
  assert.deepEqual(reviewRunRows({ pr: 901, rounds }).map((x) => x.billing), ['subscription', 'platform key']);
  const report = renderTrain([{ pr: 901, totals: totalsOf(rounds) }]);
  assert.match(report, /\| cost \| \$3\.50 \(subscription \$1\.25, platform key \$2\.25\) \|/);
  const legacy = { pr: 902, totals: { codex: { ran: true, rounds: 1, costUsd: 0.5 } } };
  assert.match(renderTrain([legacy]), /\$0\.50 \(platform key\) \|/, 'a car posted before this keeps the registry label');

  const dir = tmp('codex-290-record-');
  const file = path.join(dir, 'train-231.json');
  const written = [];
  const recordImpl = async (rows) => {
    written.push(rows);
    return {};
  };
  try {
    const briefs = [result({ billing: 'subscription', kept: [{ severity: 'P2', title: 'x', where: 'src/a.js:1' }] }), result({ pr: 902, merge: HEAD('b'), costUsd: 2.25, billing: 'platform key' })];
    await recordTrainReview({ train: 231, reviewer: 'codex', results: briefs, model: 'gpt-6.1-sol', effort: 'high', to: HEAD('b'), source: 'codex-train', file, recordImpl });
    await recordTrainVerdicts({ train: 231, given: [['C1', { verdict: 'real', note: 'fixed' }]], file, recordImpl });
    const store = readTrainReviews(231, { file });
    assert.deepEqual(written.at(-1).review_runs.map((x) => [x.pr, x.billing, x.cost_usd]), [[901, 'subscription', '1.250'], [902, 'platform key', '2.250']], 're-triaged, each brief keeps its billing');
    assert.deepEqual(trainRows(store).findings.map((f) => f.verdict), ['real']);
    assert.match(trainSection(store), /\| cost \| \$3\.50 \(subscription \$1\.25, platform key \$2\.25\) \|/);
    const old = { train: 231, runs: [{ ...store.runs[0], prs: store.runs[0].prs.map(({ billing: _, ...p }) => p) }] };
    assert.deepEqual(trainRows(old).review_runs.map((x) => x.billing), ['platform key', 'platform key']);
    assert.match(trainSection(old), /\| cost \| \$3\.50 \(platform key\) \|/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the posted close-out head reads ~$N (<billing>), and the status brief still takes ~$N as the total', async () => {
  const out = tmp('codex-290-head-');
  const record = async () => ({ run: null, file: null });
  const head = async (results) => {
    await finishTrain({ results, to: HEAD('b'), trainIssue: 231, reviewer: 'codex', source: 'codex-train', model: 'gpt-6.1-sol', effort: 'high', title: 'Codex train review (gpt-6.1-sol, high)', letter: 'C', harnessLine: null, out, started: Date.now(), record });
    return fs.readFileSync(path.join(out, 'report.md'), 'utf8');
  };
  try {
    const plan = await head([result({ billing: 'subscription' }), result({ pr: 902, costUsd: 2.25, billing: 'subscription' })]);
    assert.match(plan, /Kept findings: [^\n]* · ~\$3\.5 \(subscription\)\n/);
    assert.match(plan, /#### PR #901: [^\n]*\n\n[^\n]* · ~\$1\.25 \(subscription\)\n/);
    assert.equal(codexOf(plan, 231).cost, '3.5');
    const mixed = await head([result({ billing: 'subscription' }), result({ pr: 902, costUsd: 2.25, billing: 'platform key' })]);
    assert.match(mixed, /~\$3\.5 \(subscription \$1\.25, platform key \$2\.25\)/);
    assert.equal(codexOf(mixed, 231).cost, '3.5');
    const part = await head([result({ billing: 'subscription' }), result({ pr: 902, costUsd: null, billing: 'subscription' })]);
    assert.match(part, /~\$1\.25 \+ 1 PR unpriced \(subscription\)/);
    assert.equal(codexOf(part, 231).cost, '1.25 + 1 PR unpriced');
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
  }
});

test('a subscription row is not To Pay in the car summary or on the board', () => {
  const car = { pr: 901, car_issue: 290, train_issue: 231, version: '0.7.12', state: 'OPEN' };
  const reviews = [
    { round: '1', head: HEAD('a'), reviewer: 'sonnet', billing: 'subscription', gate: 'PASS', kept: '0', cost_usd: '1.00' },
    { round: null, head: HEAD('a'), reviewer: 'codex', source: 'codex-train', billing: 'subscription', gate: 'PASS', kept: '0', cost_usd: '0.40' },
    { round: null, head: HEAD('b'), reviewer: 'codex', source: 'codex-train', billing: 'platform key', gate: 'PASS', kept: '0', cost_usd: '0.30' },
  ];
  const body = renderCarSummary({ car, reviews: reviews.slice(0, 2) });
  assert.match(body, /\*\*to pay \$0\.00\*\*/);
  assert.match(body, /Codex \$0\.40, subscription, at API prices/);
  const mixed = renderCarSummary({ car, reviews });
  assert.match(mixed, /\*\*to pay \$0\.30\*\*/);
  assert.match(mixed, /Codex \$0\.70, subscription \$0\.40, platform key \$0\.30/);
  assert.equal(carFields({ car, reviews: reviews.slice(0, 2) })['To Pay (USD)'], 0);
  assert.equal(carFields({ car, reviews })['To Pay (USD)'], 0.3);
});

// protects: the train status's cost line names each run's billing, not the registry's
test("the train status's cost line labels Codex by its rows' billing", () => {
  const row = (billing, cost) => ({ pr: '322', reviewer: 'codex', rounds: '1', kept: '0', real: '0', false_: '0', cost, cost_unknown: '0', billing });
  const status = (reviews) => {
    const cars = assembleCars([{ number: 290, title: 'billing', state: 'OPEN' }], { prOf: new Map([[290, { pr: '322', state: 'OPEN' }]]), reviews, events: [], tests: [] });
    return renderStatus({ train: 231, repoUrl: 'https://github.com/o/r', updated: '2026-11-03T18:00:00Z', cars });
  };
  assert.match(status([row('subscription', '1.25')]), /\*\*Cost so far:\*\* Codex \$1\.25 \(subscription, at API prices\)/);
  const mixed = status([row('subscription', '1.25'), row('platform key', '2.25')]);
  assert.match(mixed, /\*\*Cost so far:\*\* Codex \$3\.50 \(subscription \$1\.25, platform key \$2\.25\)/);
  assert.match(mixed, /\| 0 \/ 0 \/ 0 \|/, 'the two billing rows are one reviewer column');
});
