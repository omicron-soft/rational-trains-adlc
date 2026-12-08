// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { HARNESS_LINE, LETTER, REVIEWER, reviewPr, SOURCE } from '../deepseek-train.mjs';
import { checkTrainArgs, closeoutOff, finishTrain, pricedAtText, runTrain, totalCost, trainFocus } from '../lib/train-run.mjs';
import { DEEPSEEK_ENDPOINT, PATHS } from '../claude-pr.mjs';
import { cleanWith, isPeak } from '../lib/deepseek.mjs';
import { buildCar, DUE_IN_ROUND_ONE, renderTrain } from '../car-report.mjs';
import { NOT_STARTED, STARTED_NO_RESULT } from '../lib/ladder.mjs';
import { readTrainReviews, recordTrainReview, trainRows, trainSection } from '../../quality/train-reviews.mjs';
import { failingReviewers, renderStatus, reviewerCell } from '../../quality/ride.mjs';
import { briefLines, codexOf, failingOf } from '../../train/watch/train-status-brief.mjs';
import { attemptsOf, gateRun, persistent429, readClaudeEvents } from '../claude-pr.mjs';
import { failureOf } from '../lib/ladder.mjs';
import { closeoutFailing } from '../../quality/train-reviews.mjs';
import { assembleCars } from '../../quality/train-status.mjs';
import { billingPushes, pushedFile } from '../../train/heartbeat.mjs';
import { reviewRunRows } from '../../quality/reviews.mjs';
import { carReviewerList, CAR_REVIEWER_KEYS, closeoutReviewerList } from '../../lib/settings.mjs';
import { NAMES, REVIEWER_KEYS } from '../../lib/reviewers.mjs';
import { modelStats } from '../lib/report-findings.mjs';
import { fixtureJournal } from '../../quality/check-views/sqlite.mjs';
import { productRoot, systemRoot } from '../../lib/system-root.mjs';

// Built at run time: written out whole, a key-shaped literal is what rational-trains/ci/lib.sh's upload scan refuses.
const KEY = ['sk', `${'fake'.repeat(8)}0987`].join('-');
const OAUTH = ['sk-ant-oat01', 'y'.repeat(40)].join('-');
const tmp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const RATES = {
  read: '2026-10-13',
  source: 'test',
  peak: { days: [1, 2, 3, 4, 5], utc: [['01:00', '04:00'], ['06:00', '10:00']] },
  models: { 'deepseek-v4-pro': { input_off_peak: 0.66, input_cache_hit_off_peak: 0.022, output_off_peak: 1.98, input_peak: 1.32, input_cache_hit_peak: 0.044, output_peak: 3.96 } },
};

function train() {
  const dir = tmp('deepseek-train-repo-');
  git(dir, 'init', '-q', '-b', 'main');
  fs.mkdirSync(path.join(dir, 'src'));
  fs.writeFileSync(path.join(dir, 'src', 'guard.js'), 'export const guard = (s) => s;\n');
  fs.writeFileSync(path.join(dir, 'src', 'auth.js'), 'export const signIn = () => true;\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'base');
  const from = git(dir, 'rev-parse', 'HEAD');
  const car = (branch, file, text, n) => {
    git(dir, 'checkout', '-q', '-b', branch);
    fs.writeFileSync(path.join(dir, 'src', file), text);
    git(dir, 'commit', '-qam', `${branch}`);
    git(dir, 'checkout', '-q', 'main');
    git(dir, 'merge', '-q', '--no-ff', '-m', `Merge pull request #${n} from o/${branch}`, branch);
    return git(dir, 'rev-parse', 'HEAD');
  };
  const m1 = car('feat/1', 'guard.js', 'export const guard = (session) => session.user.id;\n', 901);
  const m2 = car('feat/2', 'auth.js', 'export const signIn = () => true;\nexport const signOut = () => null;\n', 902);
  return { dir, from, to: m2, prs: [{ pr: 901, merge: m1, title: 'feat: a guard' }, { pr: 902, merge: m2, title: 'feat: sign-out' }], done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

function stream(cwd, files, answer) {
  const lines = [];
  files.forEach((f, i) => {
    lines.push({ type: 'assistant', message: { content: [{ type: 'tool_use', id: `t${i}`, name: 'Read', input: { file_path: path.join(cwd, f) } }] } });
    lines.push({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: `t${i}` }] } });
  });
  lines.push({ type: 'result', subtype: 'success', is_error: false, result: answer, num_turns: files.length + 1, total_cost_usd: 0.9, usage: { input_tokens: 1000, cache_read_input_tokens: 9000, cache_creation_input_tokens: 0, output_tokens: 500 }, modelUsage: { 'claude-opus-5-5': { inputTokens: 1000, cacheReadInputTokens: 9000, cacheCreationInputTokens: 0, outputTokens: 500 } } });
  return lines.map((l) => JSON.stringify(l)).join('\n');
}

const FINDING = ['### [P1] the guard throws once the session is signed out', 'File: src/guard.js:1', 'Quote:', '```', 'export const guard = (session) => session.user.id;', '```', 'Scenario: car 902 signs out, session.user is null, the guard throws.', 'Fix: return null without a user.'].join('\n');

test('a train is one agentic brief per PR at its end state, priced by the rates file', async () => {
  const t = train();
  const out = tmp('deepseek-train-out-');
  const seen = [];
  const before = process.env.CLAUDE_CODE_OAUTH_TOKEN;
  process.env.CLAUDE_CODE_OAUTH_TOKEN = OAUTH;
  try {
    const fake = async (prompt, o) => {
      seen.push({ prompt, ...o });
      const car1 = prompt.includes('PR #901');
      return { code: 0, signal: null, error: null, stderr: '', stdout: stream(o.cwd, car1 ? ['src/guard.js', 'src/auth.js'] : ['src/auth.js'], car1 ? FINDING : 'NO FINDINGS') };
    };
    const results = await runTrain({ repo: t.dir, to: t.to, train: t.prs, out, parallel: 2, review: (pr, ctx) => reviewPr(pr, ctx, { run: fake }), extra: { key: KEY, alias: PATHS.deepseek.model, served: 'deepseek-v4-pro', effort: 'high', timeoutMs: 1000, rates: RATES, clean: cleanWith(KEY) } });
    assert.equal(seen.length, 2, 'one brief per PR, never the train in one prompt');
    for (const s of seen) {
      assert.match(s.prompt, new RegExp(trainFocus(t.to).slice(0, 60).replace(/[()]/g, '\\$&')));
      assert.equal(s.reviewer, 'deepseek');
      assert.equal(s.env.ANTHROPIC_BASE_URL, DEEPSEEK_ENDPOINT);
      assert.equal(s.env.ANTHROPIC_AUTH_TOKEN, KEY);
      assert.ok(!Object.values(s.env).includes(OAUTH), "the subscription's token never reaches DeepSeek");
      assert.ok(s.args.includes('--safe-mode') && s.args.includes('--restricted') && s.args.join(' ').includes('Read,Grep,Glob'));
      assert.ok(!fs.existsSync(s.env.HOME), 'its own empty home, removed after the run');
    }
    assert.ok(!fs.existsSync(path.join(out, 'checkout')), 'the end-state worktree is removed');
    const [r1, r2] = results;
    assert.deepEqual([r1.pr, r2.pr], [901, 902]);
    assert.equal(r1.reviewer, 'deepseek_agentic');
    assert.equal(r1.harness, 'agentic');
    assert.equal(r1.model, 'deepseek-v4-pro');
    assert.equal(r1.alias, 'claude-opus-5-5');
    assert.match(r1.gate, /FAIL \(1 critical finding\)/);
    assert.equal(r1.kept.length, 1);
    assert.equal(r1.changedRead, 1);
    assert.equal(r1.otherFilesRead, 1, "car 902's file, opened from car 901's brief");
    assert.match(r2.gate, /^PASS/);
    const window = isPeak(r1.startedAt, RATES.peak) ? 'peak' : 'off-peak';
    assert.equal(r1.pricedAt, window);
    const r = window === 'peak' ? { hit: 0.044, miss: 1.32, out: 3.96 } : { hit: 0.022, miss: 0.66, out: 1.98 };
    assert.equal(r1.costUsd, Math.round(((9000 * r.hit + 1000 * r.miss + 500 * r.out) / 1e6) * 1000) / 1000);
    assert.equal(r1.cliListCostUsd, 0.9, "the CLI's list price is kept beside, never as the cost");
    for (const f of ['prompt.txt', 'events.jsonl', 'answer.md', 'result.json']) assert.ok(!fs.readFileSync(path.join(out, 'pr-901', f), 'utf8').includes(KEY), f);
  } finally {
    if (before === undefined) delete process.env.CLAUDE_CODE_OAUTH_TOKEN;
    else process.env.CLAUDE_CODE_OAUTH_TOKEN = before;
    t.done();
    fs.rmSync(out, { recursive: true, force: true });
  }
});

const result = (o) => ({ pr: 901, merge: 'a'.repeat(40), title: 't', gate: 'PASS', kept: [], dropped: [], stray: [], readable: 1, changedRead: 1, seconds: 60, usage: { input: 10, cached: 5, output: 2 }, costUsd: 0.1, ...o });

test('the train record holds Codex and DeepSeek side by side, matched, each saying how it read', async () => {
  const dir = tmp('deepseek-train-record-');
  const out = tmp('deepseek-train-report-');
  const file = path.join(dir, 'train-988.json');
  const written = [];
  const recordImpl = async (rows) => {
    written.push(rows);
    return {};
  };
  const record = (args) => recordTrainReview({ ...args, file, recordImpl });
  try {
    const at = (f) => ({ severity: 'P1', title: 'the guard throws on sign-out', where: `src/guard.js:${f}`, text: 'x' });
    const codex = [result({ kept: [at(1)], costUsd: 1.2 }), result({ pr: 902, merge: 'b'.repeat(40), costUsd: 0.4 })];
    await finishTrain({ results: codex, to: 'b'.repeat(40), trainIssue: 988, reviewer: 'codex', source: 'codex-train', model: 'gpt-6.1-sol', effort: 'high', title: 'Codex train review (gpt-6.1-sol, high)', letter: 'C', harnessLine: '_Codex reads with a shell._', out, started: Date.now(), record });
    const codexReport = fs.readFileSync(path.join(out, 'report.md'), 'utf8');
    assert.ok(codexReport.startsWith('### Codex train review'));
    assert.deepEqual({ ...codexOf(codexReport, 1), byPr: undefined }, { kept: '1', critical: '1', cost: '1.6', byPr: undefined, closeOut: 1, briefs: 2, unread: [] }); // Its PR table read, both briefs answered

    const deepseek = [result({ kept: [at(3)], costUsd: 0.05, pricedAt: 'off-peak', harness: 'agentic', model: 'deepseek-v4-pro' }), result({ pr: 902, merge: 'b'.repeat(40), costUsd: 0.07, pricedAt: 'peak', harness: 'agentic', model: 'deepseek-v4-pro' })];
    const done = await finishTrain({ results: deepseek, to: 'b'.repeat(40), trainIssue: 988, reviewer: REVIEWER, source: SOURCE, model: 'deepseek-v4-pro', effort: 'high', title: 'DeepSeek train review (deepseek-v4-pro, sent as claude-opus-5-5, high)', letter: LETTER, harnessLine: HARNESS_LINE, out, started: Date.now(), record });
    assert.equal(done.pricedAt, 'off-peak ×1, peak ×1');
    assert.equal(done.costUsd, 0.12);
    const report = fs.readFileSync(path.join(out, 'report.md'), 'utf8');
    assert.match(report, /^### DeepSeek train review \(deepseek-v4-pro, sent as claude-opus-5-5, high\): 2 PRs/);
    assert.match(report, /priced at off-peak ×1, peak ×1/);
    assert.match(report, /Read, Grep and Glob \(harness `agentic`, no shell\)/);
    assert.match(report, /\*\*A1\*\* \*\*\[P1\]\*\*/);
    assert.match(report, /--verdict A1=real/);

    const store = readTrainReviews(988, { file });
    assert.deepEqual(store.runs.map((r) => [r.reviewer, r.source, r.harness]), [['codex', 'codex-train', 'agentic'], ['deepseek_agentic', 'deepseek-train', 'agentic']]);
    const [c1, a1] = [store.runs[0].findings[0], store.runs[1].findings[0]];
    assert.deepEqual([c1.id, c1.also, a1.id, a1.also], ['C1', ['A1'], 'A1', ['C1']], 'the same place on the same merge, matched both ways');
    const rows = trainRows(store);
    const mine = rows.review_runs.filter((r) => r.reviewer === 'deepseek_agentic');
    assert.deepEqual(mine.map((r) => [r.pr, r.harness, r.source, r.round, r.train_issue, r.billing]), [[901, 'agentic', 'deepseek-train', null, 988, 'platform key'], [902, 'agentic', 'deepseek-train', null, 988, 'platform key']]);

    const section = trainSection(store);
    assert.match(section, /\| how it read \| agentic \(a shell, read-only\) \| agentic \(Read, Grep and Glob, no shell\) \|/);
    assert.match(section, /\| priced at \| – \| off-peak 1, peak 1 \|/);
    assert.match(section, /\| A1 = C1 \| #901 \| DeepSeek agentic \| P1 \|/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(out, { recursive: true, force: true });
  }
});

test('the shared frame refuses a drifting range and never shows a part of a cost as the whole', () => {
  assert.throws(() => checkTrainArgs({ from: 'abc' }), /--to is required with --from/);
  assert.throws(() => checkTrainArgs({}), /give --from <sha> --to <sha>/);
  assert.throws(() => checkTrainArgs({ train: 'x', prs: '1' }), /--train is the train issue/);
  assert.equal(checkTrainArgs({ train: '988', prs: '1,2' }), 988);
  assert.equal(checkTrainArgs({ prs: '1' }), null);
  assert.deepEqual(totalCost([{ costUsd: 0.1 }, { costUsd: null }]), { usd: null, known: 0.1, unknown: 1 });
  assert.deepEqual(totalCost([{ costUsd: 0.1 }, { costUsd: 0.2 }]), { usd: 0.3, known: 0.3, unknown: 0 });
  assert.equal(pricedAtText([{ pricedAt: 'off-peak' }, { pricedAt: 'off-peak' }]), 'off-peak');
  assert.equal(pricedAtText([{ costUsd: 1 }]), null, 'Codex: one rate, no window');
  assert.equal(pricedAtText([{ pricedAt: 'peak' }, {}]), 'peak ×1, unpriced ×1');
});

const BEFORE_KIMI = { keys: ['sonnet', 'gemini', 'deepseek_agentic'], level: 'system', error: null, due: ['gemini', 'deepseek_agentic'] };

test('a non-gating reviewer nobody started says "not started", not a dash', () => {
  assert.ok(!DUE_IN_ROUND_ONE.includes('deepseek'), 'the retired toolless DeepSeek is never due, whatever the list');
  const dir = tmp('car-report-987-');
  const before = process.env.XDG_CACHE_HOME;
  process.env.XDG_CACHE_HOME = dir;
  const HEAD = 'e'.repeat(40);
  try {
    const reviews = path.join(dir, 'rt-reviews');
    fs.mkdirSync(reviews, { recursive: true });
    const none = path.join(dir, 'none.json');
    const sonnet = { kind: 'claude-review', reviewer: 'sonnet', head: HEAD, gate: 'PASS (no findings)', kept: [], dropped: [], readable: 1, changedRead: 1, seconds: 30, costUsd: 0.2, model: 'claude-sonnet-5-5' };
    fs.writeFileSync(path.join(dir, 's.json'), JSON.stringify(sonnet));
    const at = '2026-10-15T08:00:00.000Z';
    const a = { sonnet: path.join(dir, 's.json'), gemini: none, codex: none, deepseek: none, deepseek_agentic: none, tests: none };
    const view = { headRefName: 'feat/987-x', headRefOid: HEAD };
    const nobody = buildCar({ pr: 987, view, a, at, car: BEFORE_KIMI });
    assert.match(nobody.body, /^\| gate \| ` PASS \(no findings\) ` \| not started \| not started \|$/m);
    assert.match(nobody.body, /^\| findings kept \| 0 \| – \| – \|$/m, 'counts are dashes, never a 0 that reads as found nothing');
    const data = JSON.parse(nobody.body.match(/<!-- car-report-data (\{[\s\S]*?\}) -->/)[1]);
    assert.deepEqual(data.notStarted, ['gemini', 'deepseek_agentic']);
    assert.ok(!data.reviewers.includes('deepseek'), 'the retired toolless DeepSeek gets no column on a new car (#1049)');
    assert.match(renderTrain([data]), /\| cars reviewed \| 1 \| 0 \(not started on 1\) \| 0 \(not started on 1\) \|/);
    fs.writeFileSync(path.join(reviews, 'deepseek_agentic-987.start.json'), JSON.stringify({ execution: 'x', head: HEAD, startedAt: '2026-10-15T07:00:00.000Z', timeoutSeconds: 960 }));
    const uncollected = buildCar({ pr: 987, view, a, at, car: BEFORE_KIMI });
    assert.match(uncollected.body, new RegExp(`^\\| gate \\| \` PASS \\(no findings\\) \` \\| ${NOT_STARTED} \\| ${STARTED_NO_RESULT} \\|$`, 'm'));
    fs.writeFileSync(path.join(reviews, 'deepseek_agentic-987.start.json'), JSON.stringify({ execution: 'x', head: 'f'.repeat(40), startedAt: '2026-10-15T07:00:00.000Z', timeoutSeconds: 960 }));
    assert.match(buildCar({ pr: 987, view, a, at, car: BEFORE_KIMI }).body, /\| not started \| not started \|$/m);
  } finally {
    if (before === undefined) delete process.env.XDG_CACHE_HOME;
    else process.env.XDG_CACHE_HOME = before;
    fs.rmSync(dir, { recursive: true, force: true });
  }

  const reviewed = { sonnet: { rounds: 1, kept: 1, real: 1, false: 0 } };
  assert.equal(reviewerCell({ reviews: reviewed, events: [] }, 'deepseek'), NOT_STARTED);
  assert.equal(reviewerCell({ reviews: reviewed, events: [{ stage: 'review_start', reviewer: 'deepseek' }] }, 'deepseek'), 'running');
  assert.equal(reviewerCell({ reviews: reviewed, events: [{ stage: 'review_start', reviewer: 'deepseek' }, { stage: 'review_landed', reviewer: 'deepseek', detail: 'PASS (no findings)' }] }, 'deepseek'), 'landed, not reported');
  assert.equal(reviewerCell({ reviews: reviewed, events: [{ stage: 'review_start', reviewer: 'deepseek' }, { stage: 'review_landed', reviewer: 'deepseek', detail: 'FAIL (exit 1, result: success (API 402), empty answer)' }] }, 'deepseek'), '✗ balance');
  assert.equal(reviewerCell({ reviews: { ...reviewed, deepseek: { rounds: 1, kept: 2, real: 1, false: 1 } } }, 'deepseek'), '2 / 1 / 1');
  assert.equal(reviewerCell({ reviews: { ...reviewed, deepseek_agentic: { rounds: 0, kept: 0, real: 0, false: 0, cost: 0.3 } }, events: [] }, 'deepseek_agentic'), 'close-out');
  assert.equal(reviewerCell({ reviews: {}, events: [] }, 'deepseek'), '–', 'a car nobody has reviewed yet');
  assert.equal(reviewerCell({ reviews: reviewed, events: [] }, 'codex'), NOT_STARTED, 'Codex reviews round 1 (#1567): a car it never started on says so');
});

function standIns() {
  const dir = tmp('closeout-1705-');
  const log = path.join(dir, 'calls.log');
  const realGit = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
  const script = (name, body) => fs.writeFileSync(path.join(dir, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  script('git', `case "$*" in *worktree*|*fetch*) echo "git $*" >> '${log}'; exit 1;; esac\nexec '${realGit}' "$@"`);
  for (const name of ['gh', 'claude', 'codex']) script(name, `echo "${name} $*" >> '${log}'\nexit 1`);
  return { dir, calls: () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : ''), done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('#1705: a close-out reviewer the setting leaves out exits 0 before anything; the one it lists runs', () => {
  assert.equal(closeoutOff('deepseek', { value: 'codex' }), '== deepseek at the close-out: off by RT_CLOSEOUT_REVIEWERS (codex)');
  assert.equal(closeoutOff('codex', { value: 'codex' }), null);
  assert.equal(closeoutOff('codex', { value: 'codex,deepseek' }), null);
  assert.equal(closeoutOff('deepseek', { value: 'codex,deepseek' }), null);
  assert.throws(() => closeoutOff('codex', { value: 'gemini' }), /RT_CLOSEOUT_REVIEWERS is not a list/);
  const stand = standIns();
  try {
    const repo = productRoot();
    const run = (cli, value) =>
      spawnSync(process.execPath, [path.join(systemRoot(), 'cloud-reviewer', cli), '--train', '1739', '--from', 'aaaaaaa', '--to', 'bbbbbbb', '--post', '1740'], {
        cwd: repo,
        encoding: 'utf8',
        timeout: 60_000,
        env: { ...process.env, PATH: `${stand.dir}:${process.env.PATH}`, RT_CLOSEOUT_REVIEWERS: value, OPENAI_API_KEY: '', DEEPSEEK_API_KEY: '' },
      });
    const off = run('deepseek-train.mjs', 'codex');
    assert.equal(off.status, 0, off.stderr);
    assert.equal(off.stdout, '== deepseek at the close-out: off by RT_CLOSEOUT_REVIEWERS (codex)\n');
    assert.equal(stand.calls(), '', 'no worktree, fetch, request or post');
    const codexOff = run('codex-train.mjs', 'deepseek');
    assert.equal(codexOff.status, 0, codexOff.stderr);
    assert.equal(codexOff.stdout, '== codex at the close-out: off by RT_CLOSEOUT_REVIEWERS (deepseek)\n');
    assert.equal(stand.calls(), '');
    for (const [cli, value] of [['codex-train.mjs', 'codex'], ['deepseek-train.mjs', 'codex,deepseek']]) {
      const on = run(cli, value);
      assert.notEqual(on.status, 0, `${cli}: stopped by a stand-in, past the switch`);
      assert.doesNotMatch(on.stdout + on.stderr, /off by RT_CLOSEOUT_REVIEWERS/, cli);
    }
  } finally {
    stand.done();
  }
});

const PAID_OUT = 'FAIL (exit 1, result: success (API 402), empty answer)';
const streamOf = (events) => readClaudeEvents(events.map((e) => JSON.stringify(e)).join('\n'), os.tmpdir());
const retry = (attempt, status) => ({ type: 'system', subtype: 'api_retry', attempt, error_status: status });
const refused = (status) => ({ type: 'result', subtype: 'success', is_error: true, api_error_status: status, result: `API Error (${status})` });
const gateOf = (ev) => gateRun({ run: { code: 1 }, ev, answer: '', readable: [], read: [] }).gate;

// protects: a run called "quota" on its last 429 alone, when a try between said otherwise or the history has a gap
test('#736: quota only where every try is known to be a 429; a gap, another status or a retry that passed is not', () => {
  const all = streamOf([retry(1, 429), retry(2, 429), refused(429)]);
  assert.deepEqual(all.attempts, { status: 429, tries: [429, 429, 429], complete: true });
  assert.equal(gateOf(all), 'FAIL (exit 1, result: success (API 429), 429 on every try (3), empty answer)');
  assert.equal(failureOf(gateOf(all)), 'quota');
  const mixed = streamOf([retry(1, 429), retry(2, 500), refused(429)]);
  assert.deepEqual([persistent429(mixed.attempts), failureOf(gateOf(mixed))], [false, 'error']);
  for (const gap of [[retry(1, 429), retry(3, 429), refused(429)], [refused(429)], [retry(1, 429), retry(2, 429)]]) {
    const ev = streamOf(gap);
    assert.equal(ev.attempts.complete, false, JSON.stringify(gap));
    assert.notEqual(failureOf(gateOf(ev)), 'quota');
  }
  const passed = streamOf([retry(1, 429), { type: 'result', subtype: 'success', is_error: false, result: 'NO FINDINGS' }]);
  assert.deepEqual([passed.error, passed.attempts], [null, { status: null, tries: [429, 200], complete: true }]);
  assert.deepEqual(attemptsOf([], null), { status: null, tries: [], complete: false });
  assert.equal(failureOf(gateOf(streamOf([refused(402)]))), 'balance');
  assert.deepEqual(['PASS (no findings)', 'FAIL (1 critical finding)', null, 'FAIL (HTTP 402: payment required)', 'FAIL (read none of the 3 changed files)'].map((g) => failureOf(g)), [null, null, null, 'balance', 'error']);
});

const runRow = (reviewer, gate, o = {}) => ({ pr: 9736, head: 'a736', reviewer, recorded_at: '2026-11-08T00:00:00Z', source: 'fixture', round: 1, model: 'm', effort: 'high', gate, kept: 0, verified_real: 0, verified_false: 0, design: 0, pending: 0, real_critical: 0, dropped: 0, same_place: 0, changed_read: 1, changed_files: 1, seconds: 5, cost_usd: '0.010', billing: 'platform key', late: false, ...o });

// protects: the views counting a failed run as a review, or a review that ran changing its figures, or SQL and JS disagreeing
test('#736: review_runs_facts names each failed run as failureOf does, and the reviewer figures count only reviews that happened', () => {
  const gates = { sonnet: 'PASS (no findings)', deepseek_agentic: PAID_OUT, kimi_agentic: 'FAIL (exit 1, result: success (API 429), 429 on every try (11), empty answer)', gemini: 'FAIL (exit 1, result: success (API 429), empty answer)', codex: 'FAIL (1 critical finding)' };
  const db = fixtureJournal({ rows: { review_runs: Object.entries(gates).map(([reviewer, gate]) => runRow(reviewer, gate)) } });
  try {
    const facts = Object.fromEntries(db.query('SELECT reviewer_key, failed FROM review_runs_facts WHERE pr = 9736').map((r) => [r.reviewer_key, r.failed]));
    assert.deepEqual(facts, Object.fromEntries(Object.entries(gates).map(([key, gate]) => [key, failureOf(gate)])));
    const stats = Object.fromEntries(db.query('SELECT reviewer, reviews, cars, failed_runs, cost_usd FROM v_reviewer_stats').map((r) => [r.reviewer, [Number(r.reviews), Number(r.cars), Number(r.failed_runs), Number(r.cost_usd)]]));
    assert.deepEqual(stats.sonnet, [1, 1, 0, 0.01], 'a review that ran counts as before');
    assert.deepEqual(stats.deepseek_agentic, [0, 0, 1, 0.01], 'a failed run is no review, and its cost stays');
  } finally {
    db.close();
  }
});

// protects: the car report and the views disagreeing on a run whose counts differ (Gemini's deleted files, Codex's diffFiles)
test('#736: the car report\'s failure and the journal row\'s are one, read from the counts the row keeps', () => {
  const runs = {
    gemini: { head: 'c'.repeat(40), gate: 'FAIL (reviewed without reading any file)', kept: [], dropped: [], changedRead: 0, readable: 0, diffFiles: 3, seconds: 1, costUsd: 0.1 },
    codex: { head: 'c'.repeat(40), gate: 'FAIL (used a tool outside the read allowlist: run_shell_command)', kept: [], dropped: [], changedRead: 0, diffFiles: 2, seconds: 1, costUsd: 0.1 },
    sonnet: { head: 'c'.repeat(40), gate: 'FAIL (reviewed without reading any file)', kept: [], dropped: [], changedRead: 0, readable: 0, seconds: 1, costUsd: 0.1 },
    deepseek_agentic: { head: 'c'.repeat(40), gate: PAID_OUT, kept: [], dropped: [], changedRead: 0, readable: 2, seconds: 1, costUsd: 0 },
  };
  const stats = Object.fromEntries(Object.entries(runs).map(([key, r]) => [key, modelStats(r, [], NAMES[key])]));
  const db = fixtureJournal({ rows: { review_runs: reviewRunRows({ pr: 9737, rounds: [{ head: 'c'.repeat(40), ...stats }] }).map((r) => ({ ...r, source: 'fixture' })) } });
  try {
    const facts = Object.fromEntries(db.query('SELECT reviewer_key, failed FROM review_runs_facts WHERE pr = 9737').map((r) => [r.reviewer_key, r.failed]));
    assert.deepEqual(facts, Object.fromEntries(Object.keys(runs).map((key) => [key, stats[key].failed])));
    assert.deepEqual(facts, { gemini: 'error', codex: 'error', sonnet: null, deepseek_agentic: 'balance' });
  } finally {
    db.close();
  }
});

const H736 = 'b'.repeat(40);
const statusCar = (n, reviews, events = []) => ({ issue: 730 + n, title: `car ${n}`, pr: 830 + n, state: 'MERGED', opened: `2026-11-07T2${n}:00:00Z`, events, reviews, tests: [] });
const clean = { rounds: 1, kept: 0, real: 0, false: 0, cost: 0.5, costUnknown: 0 };
const broke = { rounds: 0, kept: 0, real: 0, false: 0, cost: 0, costUnknown: 0, failed: 'balance' };

// protects: a reviewer that failed on every car losing its column, a gating failure with no reason, or the line above the table missing
test('#736: the status keeps a failing reviewer\'s column, says why in each cell and once above the table, and the watch shows that line', () => {
  const landed = (n) => [{ stage: 'review_landed', reviewer: 'deepseek_agentic', ts: `2026-11-07T2${n}:43:00Z`, detail: PAID_OUT }];
  const cars = [1, 2, 3].map((n) => statusCar(n, { sonnet: clean, deepseek_agentic: broke }, landed(n)));
  cars.push(statusCar(4, { sonnet: { ...broke, failed: 'error' } }));
  assert.equal(reviewerCell(cars[0], 'deepseek_agentic'), '✗ balance');
  assert.equal(reviewerCell(cars[3], 'sonnet'), '✗ error', 'a gating reviewer failing before any review says why too');
  assert.equal(reviewerCell(statusCar(5, { sonnet: clean, deepseek_agentic: { ...clean, cost: 0 } }), 'deepseek_agentic'), '0 / 0 / 0');
  const failing = failingReviewers(cars);
  assert.deepEqual(failing.map((f) => [f.key, f.why, f.from, f.cars, f.at]), [['deepseek_agentic', 'balance', 1, 3, '2026-11-07T21:43:00Z']], "Sonnet's one failure after three reviews is no line yet");
  const body = renderStatus({ train: 691, repoUrl: 'https://github.com/o/r', cars, updated: '2026-11-08T00:00:00Z' });
  assert.match(body, /\| Sonnet k\/r\/f \| DeepSeek agentic k\/r\/f \|/);
  assert.match(body, /^\| 1 \| .* \| 0 \/ 0 \/ 0 \| ✗ balance \| 1 \| – \|$/m);
  assert.match(body, /^\| 4 \| .* \| ✗ error \| – \| – \| – \|$/m);
  assert.match(body, /^\*\*Reviewers failing:\*\* DeepSeek agentic: no balance since car 1 \(\d\d:43\)$/m);
  assert.ok(body.indexOf('**Reviewers failing:**') < body.indexOf('| # | car |'), 'above the car table');
  assert.equal(failingOf(body), `DeepSeek agentic: no balance since car 1 (${body.match(/\((\d\d:43)\)/)[1]})`);
  assert.ok(briefLines({ status: body, subs: [], readAt: '2026-11-08T00:00:00Z', carReviewers: ['sonnet'] }).includes(`FAILING\t${failingOf(body)}`));
  const watch = fs.readFileSync(path.join(systemRoot(), 'train', 'watch', 'train-watch'), 'utf8');
  assert.match(watch, /FAILING\) FAILINGLINE=\$REST/);
  assert.ok(watch.indexOf('FAILINGLINE}') < watch.indexOf("printf 'TABLE\\n'"), 'train-watch prints it above the car table');
});

// protects: the push repeated at every beat, sent for a one-off error, or lost when the channel failed once
test('#736: the heartbeat pushes once per train and reviewer, for billing three cars in a row, and asks a failed channel again', () => {
  const dir = tmp('push-736-');
  try {
    const sent = [];
    const ok = (m) => (sent.push(m), true);
    const f = { key: 'deepseek_agentic', why: 'balance', from: 1, cars: 3, gating: false };
    assert.deepEqual(billingPushes(691, [f, { ...f, key: 'kimi_agentic', why: 'error' }, { ...f, key: 'gemini', cars: 2 }], { dir, notify: ok }), ['deepseek_agentic']);
    assert.equal(sent[0], 'Train #691: DeepSeek agentic failed for billing on 3 cars in a row, since car 1 (no balance). Top its account up, or take it out of RT_CAR_REVIEWERS. It does not gate: its failures hold nothing.');
    assert.deepEqual(billingPushes(691, [{ ...f, cars: 4 }], { dir, notify: ok }), [], 'said once');
    assert.deepEqual(billingPushes(691, [{ key: 'sonnet', why: 'quota', from: 2, cars: 3, gating: true }], { dir, notify: () => false }), [], 'the channel failed');
    assert.deepEqual(billingPushes(691, [{ key: 'sonnet', why: 'quota', from: 2, cars: 3, gating: true }], { dir, notify: ok }), ['sonnet']);
    assert.match(sent[1], /Sonnet failed for billing .* \(over quota\)\. .* It gates: its cars wait for it\.$/);
    assert.deepEqual(billingPushes(691, [{ key: 'deepseek_agentic', closeOut: true, why: 'quota', cars: 3 }], { dir, notify: () => null }), ['deepseek_agentic close-out'], 'no channel by choice is an answer too');
    assert.deepEqual(JSON.parse(fs.readFileSync(pushedFile(691, dir), 'utf8')), ['deepseek_agentic', 'sonnet', 'deepseek_agentic close-out']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

const brief = (pr, gate, o = {}) => ({ pr, head: H736, title: `PR ${pr}`, gate, dropped: 0, changedRead: 1, changedFiles: 1, seconds: 3, costUsd: 0.01, billing: 'platform key', tokens: null, ...o });
const closeRun = (reviewer, prs) => ({ reviewer, runAt: `2026-11-08T0${reviewer === 'codex' ? 1 : 2}:00:00.000Z`, source: `${reviewer}-train`, model: 'm', effort: 'high', harness: 'agentic', to: null, prs, findings: [] });

// protects: a close-out brief that failed counted as a PR read, its cost lost, or the train report silent about it
test('#736: a failed close-out brief is attempted, never read; the train report says so and the heartbeat can push it', () => {
  const store = { train: 691, runs: [closeRun('codex', [brief(1, 'PASS (no findings)'), brief(2, 'FAIL (exit 1, empty answer)')]), closeRun('deepseek_agentic', [1, 2, 3].map((n) => brief(n, PAID_OUT, { changedRead: 0 })))] };
  const section = trainSection(store);
  assert.match(section, /^\| PRs read \| 1 of 2 \(✗ error on 1\) \| 0 of 3 \(✗ balance on 3\) \|$/m);
  assert.match(section, /^\*\*Close-out briefs that failed:\*\* Codex: ✗ error on 1 of 2 · DeepSeek agentic: ✗ balance on 3 of 3 \(no balance: it read no PR\)\./m);
  assert.match(section, /^\| cost \| \$0\.02 .* \| \$0\.03 .*\|$/m, 'every attempt is paid for');
  assert.deepEqual(closeoutFailing(store).map((f) => [f.key, f.why, f.cars, f.closeOut]), [['codex', 'error', 1, true], ['deepseek_agentic', 'balance', 3, true]]);
  assert.deepEqual(trainRows(store).review_runs.filter((r) => r.reviewer === 'deepseek_agentic').map((r) => [r.round, r.gate, r.cost_usd]), [1, 2, 3].map(() => [null, PAID_OUT, '0.010']));
});

// protects: a reviewer added by settings alone losing its name or its reason somewhere between the settings and the table
test('#736: a reviewer named only in a fixture\'s settings goes from the settings to the journal, its views and the status with its reason', () => {
  const known = [...CAR_REVIEWER_KEYS, 'acme_agentic'];
  assert.equal(carReviewerList('sonnet,acme_agentic'), null, 'the system refuses an adapter it does not have');
  assert.deepEqual(carReviewerList('sonnet,acme_agentic', known), ['sonnet', 'acme_agentic']);
  assert.equal(carReviewerList('acme_agentic', known), null, 'never without the gating reviewer');
  assert.deepEqual(closeoutReviewerList('codex,acme', ['codex', 'acme']), ['codex', 'acme']);
  const result = { ran: true, gate: PAID_OUT, kept: 0, changedRead: 0, changedFiles: 2, costUsd: 0.002, billing: 'platform key' };
  const rows = reviewRunRows({ pr: 836, rounds: [{ head: H736, sonnet: { ran: true, gate: 'PASS (no findings)', kept: 0, costUsd: 0.5 }, acme_agentic: result }], keys: [...REVIEWER_KEYS, 'acme_agentic'] });
  const acme = rows.find((r) => r.reviewer === 'acme_agentic');
  assert.deepEqual([acme.round, acme.gate, acme.cost_usd], [1, PAID_OUT, '0.002']);
  const db = fixtureJournal({ rows: { review_runs: rows.map((r) => ({ ...r, source: 'fixture' })) } });
  try {
    assert.deepEqual(db.query("SELECT failed FROM review_runs_facts WHERE reviewer_key = 'acme_agentic'").map((r) => r.failed), ['balance']);
  } finally {
    db.close();
  }
  const cars = assembleCars([{ number: 736, title: 'x' }], {
    prOf: new Map([[736, { pr: 836, car_issue: 736, opened_at: '1794100000' }]]),
    reviews: rows.map((r) => ({ pr: r.pr, reviewer: r.reviewer, rounds: 1, kept: r.kept, real: 0, false_: 0, cost: Number(r.cost_usd), cost_unknown: 0, billing: r.billing })),
    events: [],
    tests: [],
    failed: rows.filter((r) => r.gate.startsWith('FAIL')).map(({ pr, reviewer, head, gate, changed_read, changed_files }) => ({ pr, reviewer, head, gate, changed_read, changed_files })),
  });
  assert.deepEqual([cars[0].reviews.acme_agentic.rounds, cars[0].reviews.acme_agentic.failed, cars[0].reviews.sonnet.rounds], [0, 'balance', 1]);
  const body = renderStatus({ train: 691, repoUrl: 'https://github.com/o/r', cars, updated: '2026-11-08T00:00:00Z' });
  assert.match(body, /\| Sonnet k\/r\/f \| acme_agentic k\/r\/f \|/);
  assert.match(body, /\| 0 \/ 0 \/ 0 \| ✗ balance \|/);
  assert.match(body, /^\*\*Reviewers failing:\*\* acme_agentic: no balance since car 1/m);
});
