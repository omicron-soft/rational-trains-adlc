import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { armB, runArmB } from '../../quality/bench/arm-b.mjs';
import { LEADERBOARD, taskEntry } from '../../quality/bench/rtb-set.mjs';
import { reviewLocal } from '../lib/local-review.mjs';

const HIDDEN = ['test_hidden_f2p', 'test_hidden_p2p', 'HINT-SECRET', 'HIDDEN-PATCH'];

const DOCKER = `const fs = require('node:fs');
const path = require('node:path');
const args = process.argv.slice(2);
fs.appendFileSync(cfg.log, JSON.stringify(args) + '\\n');
const mount = (name) => path.join(cfg.dir, 'mount-' + name);
if (args[0] === 'cp') fs.cpSync(cfg.src, args[2], { recursive: true });
if (args[0] === 'run') fs.writeFileSync(mount(args[args.indexOf('--name') + 1]), args[args.indexOf('-v') + 1].split(':')[0]);
if (args[0] === 'exec' && args.includes('bash')) {
  const cmd = args.at(-1);
  if (cmd.startsWith('-')) { process.stderr.write('bash: ' + cmd + ': invalid option'); process.exit(2); }
  const tree = fs.readFileSync(mount(args[args.indexOf('timeout') - 1]), 'utf8');
  const calc = fs.readFileSync(path.join(tree, 'calc.py'), 'utf8');
  if (cmd.includes('--leave')) { fs.mkdirSync(path.join(tree, 'out'), { recursive: true }); fs.writeFileSync(path.join(tree, 'out', 'report.xml'), '<x/>'); fs.appendFileSync(path.join(tree, 'README.md'), 'baseline\\n'); }
  process.stdout.write('ran: ' + cmd + '\\n');
  process.exit(calc.includes('raise') ? 1 : 0);
}
`;

const CLAUDE = `const fs = require('node:fs');
const args = process.argv.slice(2);
if (args[0] === '--version') { process.stdout.write('9.9.9 (stand-in)\\n'); process.exit(0); }
let prompt = '';
process.stdin.on('data', (d) => (prompt += d));
process.stdin.on('end', () => {
  fs.appendFileSync(cfg.log, JSON.stringify({ args, prompt, cwd: process.cwd() }) + '\\n');
  const say = (e) => process.stdout.write(JSON.stringify(e) + '\\n');
  const done = (result) => say({ type: 'result', subtype: 'success', is_error: false, result, total_cost_usd: 0.25, usage: { input_tokens: 100, output_tokens: 20 } });
  if (prompt.startsWith('## 3. Triage')) return done([...prompt.matchAll(/^### (\\w+) /gm)].map((m) => m[1] + '=real:read at the cited line').join('\\n'));
  say({ type: 'system', subtype: 'init', mcp_servers: [{ name: 'container', status: 'connected' }] });
  const kind = prompt.slice(prompt.indexOf('<issue>')).match(/[A-Z][A-Z0-9]{3,}/)[0];
  const fixing = prompt.includes('<findings>');
  const body = { CLEAN: 'return a + b', P2ONCE: fixing ? 'return a + b' : 'return a + b if b else 0  # BUG P2', P1ALWAYS: 'return a + b if a else 0  # BUG P1', BREAK: 'raise NotImplementedError', DOWN: 'return a + b  # DOWN' }[kind];
  fs.writeFileSync('calc.py', 'def add(a, b):\\n    ' + body + '\\n');
  done('done');
});
`;

const reviewer = (cwd, who, seen) => async (prompt) => {
  seen.push({ who, prompt });
  if (who === 'deepseek' || fs.readFileSync(path.join(cwd, 'calc.py'), 'utf8').includes('# DOWN')) return { code: 1, signal: null, error: null, stdout: `${JSON.stringify({ type: 'result', subtype: 'error_during_execution', is_error: true, api_error_status: 402 })}\n`, stderr: 'API 402' };
  const file = path.join(cwd, 'calc.py');
  const text = fs.readFileSync(file, 'utf8');
  const bug = text.split('\n').find((l) => l.includes('# BUG'));
  const answer = bug ? [`### [${bug.match(/P\d/)[0]}] add() drops a value`, 'File: calc.py:2', 'Quote:', '```', bug, '```', 'Scenario: add(1, 0) -> 0.', 'Fix: return a + b.'].join('\n') : 'NO FINDINGS';
  const events = [
    { type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'Read', input: { file_path: file } }] } },
    { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: text }] } },
    { type: 'result', subtype: 'success', is_error: false, result: answer, num_turns: 2, total_cost_usd: 0.1, usage: { input_tokens: 10, output_tokens: 5 } },
  ];
  return { code: 0, signal: null, error: null, stdout: `${events.map((e) => JSON.stringify(e)).join('\n')}\n`, stderr: '' };
};

function bench(t, issues) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rtb-arm-b-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const src = path.join(dir, 'src');
  fs.mkdirSync(src);
  fs.writeFileSync(path.join(src, 'calc.py'), 'def add(a, b):\n    return a - b\n');
  fs.writeFileSync(path.join(src, 'README.md'), 'calc\n');
  const git = (...args) => execFileSync('git', ['-C', src, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' }).trim();
  git('init', '-q');
  git('add', '-A');
  git('commit', '-q', '-m', 'base');
  const base = git('rev-parse', 'HEAD');
  const stand = (name, body, cfg) => {
    const file = path.join(dir, name);
    fs.writeFileSync(file, `#!${process.execPath}\nconst cfg = ${JSON.stringify(cfg)};\n${body}`, { mode: 0o755 });
    return file;
  };
  const log = { docker: path.join(dir, 'docker.log'), claude: path.join(dir, 'claude.log') };
  const rows = issues.map(([issue, testCmd = 'pytest -rA tests/test_calc.py'], i) => ({
    instance_id: `org__calc-${i + 1}`,
    repo: 'org/calc',
    base_commit: base,
    created_at: '2026-04-20 10:00:00',
    docker_image: `swerebench/sweb.eval.x86_64.org_1776_calc-${i + 1}:latest`,
    problem_statement: issue,
    hints_text: 'HINT-SECRET: change the minus',
    test_patch: '+++ b/tests/test_calc.py\n+def test_hidden_f2p(): HIDDEN-PATCH\n',
    FAIL_TO_PASS: JSON.stringify(['tests/test_calc.py::test_hidden_f2p']),
    PASS_TO_PASS: ['tests/test_calc.py::test_hidden_p2p'],
    install_config: { test_cmd: testCmd },
  }));
  const manifest = { set: 'RTB-1', source: { dataset: LEADERBOARD, revision: 'rev1', splits: ['2026_04'] }, window: { from: '2026-03-01', to: '2026-05-31' }, tasks: rows.map((r, i) => taskEntry(r, `sha256:digest${i + 1}`)) };
  const manifestPath = path.join(dir, 'stand-in-set.json');
  fs.writeFileSync(manifestPath, JSON.stringify(manifest));
  const get = async (url) => {
    const u = new URL(url);
    if (u.hostname === 'huggingface.co') return { sha: 'rev1' };
    if (u.pathname === '/splits') return { splits: [{ split: '2026_04' }] };
    return { num_rows_total: rows.length, rows: rows.map((row) => ({ row })) };
  };
  const scratchRoot = path.join(dir, 'scratch');
  fs.mkdirSync(scratchRoot);
  const seen = [];
  const options = {
    manifestPath, model: 'claude-opus-5-5', effort: 'high', out: path.join(dir, 'out'), get, scratchRoot, runs: 1,
    docker: stand('docker', DOCKER, { log: log.docker, src, dir }),
    claude: stand('claude', CLAUDE, { log: log.claude }),
    review: (o) => reviewLocal({ ...o, run: reviewer(o.cwd, o.reviewer, seen) }),
  };
  const lines = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
  return { options, scratchRoot, seen, docker: () => lines(log.docker), claude: () => lines(log.claude), lines };
}

// protects: a clean pass and a fix after a verified P2 each end in one prediction, every round's findings and verdicts kept, a failed non-gating reviewer blocking nothing
test('a 2-task run: a clean pass, and a fix after a verified P2', async (t) => {
  const b = bench(t, [['CLEAN: add() subtracts'], ['P2ONCE: add() subtracts']]);
  const run = await runArmB({ ...b.options, reviewers: ['sonnet', 'deepseek_agentic'], now: () => new Date('2026-11-09T12:00:00Z') });
  assert.equal(run.arm, 'B');
  assert.deepEqual(run.config.reviewers, ['sonnet', 'deepseek_agentic']);
  assert.equal(run.config.verification, 'skills/train-review/SKILL.md#triage');
  const [rep] = run.repetitions;
  assert.equal(rep.run_id, 'rtb-1-b-r1-20261109T120000Z');
  const [clean, fixed] = rep.tasks;
  assert.deepEqual([clean.status, fixed.status], ['predicted', 'predicted']);
  assert.deepEqual(clean.steps.map((s) => s.step), ['container', 'history', 'baseline', 'agent', 'patch', 'review:r1:sonnet', 'review:r1:deepseek_agentic', 'gate', 'cleanup']);
  assert.equal(clean.rounds.length, 1);
  assert.deepEqual(clean.rounds[0].findings, []);
  assert.equal(clean.rounds[0].reviews.deepseek_agentic.failure, 'balance');
  assert.equal(clean.rounds[0].hold, null);
  assert.deepEqual([clean.baseline.exit, clean.gate.exit, clean.gate.command], [0, 0, 'pytest -rA']);
  assert.equal(clean.cost_usd, null, 'a review that reported no cost leaves the task unknown, never $0');

  assert.deepEqual(fixed.rounds.map((r) => Object.keys(r.reviews)), [['sonnet', 'deepseek_agentic'], ['sonnet']]);
  const [r1, r2] = fixed.rounds;
  assert.deepEqual(r1.findings.map((f) => [f.id, f.kind, f.severity, f.verdict]), [['S1', 'kept', 'P2', 'real']]);
  assert.match(r1.hold, /round 1 has a verified real blocking finding: R1S1/);
  assert.deepEqual([r2.findings, r2.hold], [[], null]);
  assert.notEqual(r1.head, r2.head);
  assert.ok(fixed.steps.some((s) => s.step === 'verify:r1') && fixed.steps.some((s) => s.step === 'fix:r1'));
  assert.ok(!fixed.steps.some((s) => s.step === 'verify:r2'), 'nothing to verify in a clean round');

  const predictions = b.lines(path.join(b.options.out, rep.predictions));
  assert.deepEqual(predictions.map((p) => [p.instance_id, p.model_name_or_path]), [['org__calc-1', 'rt-arm-b__claude-opus-5-5__high'], ['org__calc-2', 'rt-arm-b__claude-opus-5-5__high']]);
  assert.match(predictions[1].model_patch, /\+    return a \+ b\n/);
  assert.doesNotMatch(predictions[1].model_patch, /BUG/);
  assert.deepEqual(fs.readdirSync(b.scratchRoot), [], 'every scratch worktree, review checkouts included, is removed');

  const sessions = b.claude();
  const verify = sessions.find((c) => c.prompt.startsWith('## 3. Triage'));
  assert.ok(verify.args.includes('--restricted') && verify.args[verify.args.indexOf('--tools') + 1] === 'Read,Grep,Glob');
  const fix = sessions.find((c) => c.prompt.includes('<issue>') && c.prompt.includes('<findings>'));
  assert.match(fix.prompt, /<issue>\nP2ONCE: add\(\) subtracts\n<\/issue>[\s\S]*### S1 \[P2\] add\(\) drops a value/);
  assert.deepEqual(b.seen.map((s) => s.who), ['sonnet', 'deepseek', 'sonnet', 'deepseek', 'sonnet']);
  for (const prompt of [...sessions.map((c) => c.prompt), ...b.seen.map((s) => s.prompt)]) {
    for (const secret of HIDDEN) assert.ok(!prompt.includes(secret), `a prompt carries ${secret}`);
  }
});

// protects: a patch the factory would not ship (its last round still blocks, its own tests fail, no working recipe) is abstained with its reason, never predicted or failed
test('the abstentions: the last round still blocks, the own tests fail, a broken recipe, no recipe', async (t) => {
  const b = bench(t, [['P1ALWAYS: add() subtracts'], ['BREAK: add() subtracts'], ['CLEAN: add()', 'tox/bin/pytest -rA tests/test_calc.py'], ['CLEAN: add()', '']]);
  const run = await runArmB({ ...b.options, reviewers: ['sonnet'] });
  const [blocks, breaks, broken, none] = run.repetitions[0].tasks;
  assert.deepEqual(run.repetitions[0].tasks.map((x) => x.status), ['abstained', 'abstained', 'abstained', 'abstained']);
  assert.match(blocks.reason, /^round 2, the last, still blocks: round 2, the last, has a verified real P1 not yet fixed: R2S1$/);
  assert.equal(blocks.rounds.length, 2);
  assert.equal(blocks.gate, null, 'no gate for a patch the ladder holds');
  assert.equal(breaks.reason, "the repository's own tests fail with the patch (exit 1)");
  assert.match(broken.reason, /^the public recipe fails at the base commit \(exit 2\)/);
  assert.equal(broken.baseline.command, '-rA');
  assert.ok(!broken.steps.some((s) => s.step === 'agent'), 'no session is paid for a task the gate cannot judge');
  assert.equal(none.reason, 'no public test recipe: no public test command in install_config');
  assert.deepEqual(none.steps, []);
  assert.equal(fs.readFileSync(path.join(b.options.out, run.repetitions[0].predictions), 'utf8'), '');
  assert.equal(b.docker().filter((a) => a[0] === 'run').length, 3);
  assert.equal(b.claude().filter((c) => c.prompt.includes('<issue>')).length, 3);
});

// protects: the baseline run's new files and edits to tracked files riding in the developer's patch
test("#865 the baseline's leftovers are put back before the developer's session", async (t) => {
  const b = bench(t, [['CLEAN: add() subtracts', 'pytest -rA --leave tests/test_calc.py']]);
  const run = await runArmB({ ...b.options, reviewers: ['sonnet'] });
  const [task] = run.repetitions[0].tasks;
  assert.deepEqual([task.status, task.baseline.command], ['predicted', 'pytest -rA --leave']);
  const [prediction] = b.lines(path.join(b.options.out, run.repetitions[0].predictions));
  assert.deepEqual([...prediction.model_patch.matchAll(/^diff --git a\/(\S+)/gm)].map((m) => m[1]), ['calc.py']);
  assert.ok(b.docker().some((a) => a[0] === 'exec' && a.includes('chown')), 'the container gives its files back before the restore');
});

// protects: Sonnet's review not happening is the evaluator's failure, never the factory's abstention, and the round it reached stays recorded
test("a round whose Sonnet review did not happen fails the task, its round kept", async (t) => {
  const b = bench(t, [['DOWN: add() subtracts']]);
  const [task] = (await runArmB({ ...b.options, reviewers: ['sonnet'] })).repetitions[0].tasks;
  assert.equal(task.status, 'failed');
  assert.match(task.reason, /^round 1: sonnet's review did not happen \(balance\): FAIL/);
  assert.equal(task.rounds.length, 1);
  assert.equal(task.rounds[0].reviews.sonnet.failure, 'balance');
  assert.ok(task.steps.at(-1).step === 'cleanup' && !task.steps.some((s) => s.step.startsWith('verify')));
});

// protects: arm B run without the gating reviewer, or with one reviewLocal cannot run, so its rounds would not be the ladder's
test('arm B refuses reviewers the ladder cannot count', () => {
  assert.throws(() => armB({ model: 'm', effort: 'high', reviewers: ['deepseek_agentic'] }), /name sonnet/);
  assert.throws(() => armB({ model: 'm', effort: 'high', reviewers: ['sonnet', 'codex'] }), /not codex$/);
});
