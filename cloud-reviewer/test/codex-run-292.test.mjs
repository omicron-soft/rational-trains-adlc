// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { codexRun } from '../codex-run.mjs';
import { costOf } from '../codex-train.mjs';
import { fixtureJournal } from '../../quality/check-views/sqlite.mjs';
import { codexCash, planOf, planShare, weekDays } from '../../quality/plan-share.mjs';
import { REGISTRY } from '../../lib/settings.mjs';

process.env.RT_GCP_PROJECT = 'none';
process.env.RT_TIME_ZONE = 'Europe/Berlin';

const here = path.dirname(fileURLToPath(import.meta.url));
// Built at run time: written out whole, a key-shaped literal is what rational-trains/ci/lib.sh's upload scan refuses.
const KEY = ['sk', `${'fake'.repeat(8)}0292`].join('-');
const RATES = { 'gpt-6.1-sol': { input: 2, cached_input: 0.1, cache_write: 2.5, output: 10 } };
const USAGE = { input_tokens: 100_000, cached_input_tokens: 40_000, output_tokens: 5_000 };
const PLAN_USAGE = { input_tokens: 20_000, cached_input_tokens: 0, output_tokens: 1_000 };
const price = (u) => costOf({ input: u.input_tokens, cached: u.cached_input_tokens, output: u.output_tokens }, 'gpt-6.1-sol', RATES);
const PLAN = Object.freeze({ kind: 'chatgpt', billing: 'subscription' });
const made = [];
const tmp = (prefix) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  made.push(dir);
  return dir;
};
after(() => {
  for (const d of made) fs.rmSync(d, { recursive: true, force: true });
});
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

const STAND_IN = String.raw`
const fs = require('node:fs');
const path = require('node:path');
const mode = JSON.parse(fs.readFileSync(path.join(__dirname, 'mode.json'), 'utf8'));
const args = process.argv.slice(2);
if (args[0] === 'login') {
  process.stdout.write('Logged in using ChatGPT\n');
  process.exit(0);
}
fs.readFileSync(0, 'utf8');
const say = (e) => process.stdout.write(JSON.stringify(e) + '\n');
if (mode.limit && !process.env.CODEX_API_KEY) {
  say({ type: 'turn.completed', usage: mode.planTokens });
  say({ type: 'turn.failed', error: { message: 'limit', codex_error_info: 'usage_limit_reached' } });
  process.exit(1);
}
if (!mode.blind) say({ type: 'item.completed', item: { type: 'command_execution', command: "bash -lc 'cat plan.md'", aggregated_output: 'the plan', exit_code: 0 } });
if (mode.looked) say({ type: 'item.completed', item: { type: 'command_execution', command: mode.looked, aggregated_output: '.', exit_code: 0 } });
fs.writeFileSync(args[args.indexOf('-o') + 1], 'GO WITH CHANGES');
say({ type: 'turn.completed', usage: mode.tokens });
`;

function world(mode) {
  const bin = tmp('codex-292-bin-');
  fs.writeFileSync(path.join(bin, 'codex'), `#!${process.execPath}\n${STAND_IN}`, { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'mode.json'), JSON.stringify({ tokens: USAGE, planTokens: PLAN_USAGE, ...mode }));
  const repo = tmp('codex-292-repo-');
  git(repo, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(repo, 'plan.md'), 'the plan\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'base');
  return { bin, repo, head: git(repo, 'rev-parse', 'HEAD') };
}

async function run(w, o) {
  const before = { PATH: process.env.PATH, OPENAI_API_KEY: process.env.OPENAI_API_KEY };
  process.env.PATH = `${w.bin}${path.delimiter}${before.PATH}`;
  delete process.env.OPENAI_API_KEY;
  const sent = [];
  const write = process.stderr.write;
  process.stderr.write = () => true;
  try {
    const done = await codexRun({ prompt: 'grill the plan', cwd: w.repo, out: tmp('codex-292-out-'), login: PLAN, rates: RATES, notice: async () => true, recordImpl: async (tables) => (sent.push(tables), { ok: true }), ...o });
    return { ...done, sent };
  } finally {
    process.stderr.write = write;
    process.env.PATH = before.PATH;
    if (before.OPENAI_API_KEY !== undefined) process.env.OPENAI_API_KEY = before.OPENAI_API_KEY;
  }
}

// protects: a grill or an ad-hoc review spending Codex's plan or key with no journal row, or two grills of one commit read as one
test('grills and ad-hoc reviews each write one row: no PR, no round, their own run, the train a grill read', async () => {
  const w = world({});
  const first = await run(w, { source: 'grill', train: 231 });
  const second = await run(w, { source: 'grill', train: 231 });
  const adHoc = await run(w, { source: 'review', train: 231 });
  assert.equal(first.answer, 'GO WITH CHANGES');
  assert.equal(first.failed, false);
  const rows = [first, second, adHoc].map((r) => {
    assert.equal(r.sent.length, 1);
    return r.sent[0].review_runs[0];
  });
  for (const row of rows) {
    assert.deepEqual([row.pr, row.round, row.reviewer, row.head, row.billing, row.gate], [null, null, 'codex', w.head, 'subscription', null]);
    assert.equal(Number(row.cost_usd), price(USAGE));
    assert.equal(row.tokens_input, USAGE.input_tokens);
  }
  assert.deepEqual(rows.map((r) => [r.source, r.train_issue]), [['grill', 231], ['grill', 231], ['review', null]]);
  assert.notEqual(rows[0].train_run_at, rows[1].train_run_at);

  const db = fixtureJournal({ rows: { review_runs: rows } });
  const facts = db.query('SELECT reviewer, reviewer_key, scope, train_issue, dated_by FROM review_runs_facts ORDER BY train_run_at');
  db.close();
  assert.deepEqual(
    facts.map((f) => [f.reviewer, f.reviewer_key, f.scope, f.train_issue == null ? null : Number(f.train_issue), f.dated_by]),
    [['codex grill', 'codex', 'planning', 231, 'run recorded'], ['codex grill', 'codex', 'planning', 231, 'run recorded'], ['codex ad-hoc', 'codex', 'planning', null, 'run recorded']],
  );
});

// protects: a grill that hit the plan's limit and ran on the key booked to the plan, or its plan attempt lost
test("a grill past the plan's limit runs once on the key and says so in its row", async () => {
  const w = world({ limit: true });
  const done = await run(w, { source: 'grill', train: 231, fallbackKey: () => KEY });
  const [row] = done.sent[0].review_runs;
  assert.deepEqual([row.billing, row.plan_limit_hit, row.fallback, Number(row.plan_cost_usd), Number(row.cost_usd)], ['platform key', true, true, price(PLAN_USAGE), price(USAGE)]);
  assert.ok(!JSON.stringify(done).includes(KEY));

  const stuck = await run(w, { source: 'grill', train: 231, fallbackKey: () => null });
  const [failed] = stuck.sent[0].review_runs;
  assert.equal(stuck.failed, true);
  assert.deepEqual([failed.billing, failed.plan_limit_hit, failed.fallback, failed.gate], ['subscription', true, false, "FAIL (the plan's limit is reached, no fallback key, empty answer)"]);
});

// protects: [2099-b2df23] a grill or a publish brief that read no file counted as a verdict, its row's gate null
test('[2099-b2df23] a grill whose Codex read no file fails: its row is FAIL (read no file), never null, and codex-run exits 1', async () => {
  for (const looked of [null, 'pwd', 'ls -la', 'git status --short']) {
    const w = world({ blind: true, looked });
    const done = await run(w, { source: 'grill', train: 231, sandbox: { remember: () => assert.fail('no sandbox refusal here') } });
    assert.deepEqual([done.failed, done.sent[0].review_runs[0].gate], [true, 'FAIL (read no file)'], String(looked));
  }
  const w = world({ blind: true });
  const cli = spawnSync(process.execPath, [path.join(here, '..', 'codex-run.mjs'), '--grill', '231', '--cwd', w.repo, '--out', tmp('codex-292-cli-')], { input: 'grill the plan', encoding: 'utf8', env: { ...process.env, PATH: `${w.bin}${path.delimiter}${process.env.PATH}`, RT_GCP_PROJECT: 'none' } });
  assert.equal(cli.status, 1, cli.stderr);
  assert.match(cli.stderr, /codex-run: FAIL \(read no file\); its events are in /);
});

// protects: a grill run with no train, or a review with two kinds named, reaching Codex at all
test('codex-run names one kind: --grill with a train issue, or --review', () => {
  const cli = (...args) => spawnSync(process.execPath, [path.join(here, '..', 'codex-run.mjs'), ...args], { input: 'x', encoding: 'utf8', env: { ...process.env, PATH: '/nonexistent' } });
  for (const args of [[], ['--grill', '231', '--review'], ['--grill', 'next']]) {
    const r = cli(...args);
    assert.equal(r.status, 1, args.join(' '));
    assert.match(r.stderr, /codex-run: (name one|--grill takes)[\s\S]*codex-run: no answer \(exit 1\)/);
  }
});

const ROWS = [
  { wk: '2026-W45', reviewer: 'codex close-out', key_usd: '0.40', key_unknown: '0' },
  { wk: '2026-W45', reviewer: 'codex grill', key_usd: '1.10', key_unknown: '1' },
  { wk: '2026-W45', reviewer: 'codex', key_usd: '0.50', key_unknown: '0' },
  { wk: '2026-W46', reviewer: 'codex close-out', key_usd: '0.40', key_unknown: '0' },
];
const PRO = { usd: 100, since: '2026-11-01', until: null };
const SHARE = 23.08;

// protects: the weekly Cash line paying the plan in a week it was off, missing it in one it was on, or dropping a key dollar
test('Cash is every key dollar, plus the plan\'s weekly share in each week it is active and in no other', () => {
  assert.deepEqual(weekDays('2026-W45'), { monday: '2026-11-02', sunday: '2026-11-08' });
  assert.deepEqual(weekDays('2026-W01'), { monday: '2025-12-29', sunday: '2026-01-04' });
  assert.throws(() => weekDays('2026-45'), /2026-W45/);

  assert.deepEqual(codexCash('2026-W45', ROWS, null), { week: '2026-W45', key_usd: 2, key_unknown: 1, plan_active: false, plan_share_usd: 0, cash_usd: 2 });
  assert.equal(codexCash('2026-W45', ROWS, PRO).cash_usd, 25.08);
  assert.equal(codexCash('2026-W46', ROWS, PRO).cash_usd, 23.48);
  assert.equal(codexCash('2026-W47', ROWS, PRO).cash_usd, SHARE);
  assert.deepEqual([planShare('2026-W44', PRO), planShare('2026-W43', PRO)], [{ active: true, usd: SHARE }, { active: false, usd: 0 }]);
  assert.deepEqual(planShare('2026-W45', { ...PRO, until: '2026-11-01' }), { active: false, usd: 0 });
  assert.equal(planShare('2026-W45', { ...PRO, until: '2026-11-02' }).active, true);
});

// protects: a plan read from a price alone, its dates guessed, or a refused date taken
test('the plan comes from settings: a price needs its first day, and the days are real ones', () => {
  const settings = (values) => ({ get: (k) => values[k] ?? null });
  assert.equal(planOf(settings({})), null);
  assert.deepEqual(planOf(settings({ codexPlanUsd: '100', codexPlanSince: '2026-11-01' })), PRO);
  assert.throws(() => planOf(settings({ codexPlanUsd: '100' })), /RT_CODEX_PLAN_SINCE/);
  assert.throws(() => planOf(settings({ codexPlanUsd: '100', codexPlanSince: '2026-11-01', codexPlanUntil: '2026-10-01' })), /before/);
  const valid = (variable, value) => {
    const { valid: v } = REGISTRY.find((e) => e.variable === variable);
    return v instanceof RegExp ? v.test(value) : v(value);
  };
  assert.deepEqual(['100', '19.99', '0', '1e3', '100.123'].map((v) => valid('RT_CODEX_PLAN_USD', v)), [true, true, false, false, false]);
  assert.deepEqual(['2026-11-01', '2026-02-30', '2026-11-1'].map((v) => valid('RT_CODEX_PLAN_SINCE', v)), [true, false, false]);
});
