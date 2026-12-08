import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

import { runArm, CONTAINER_TOOL } from '../../quality/bench/arm-a.mjs';
import { taskEntry, LEADERBOARD } from '../../quality/bench/rtb-set.mjs';

const CONTAINER_CLI = fileURLToPath(new URL('../../quality/bench/container.mjs', import.meta.url));
const HIDDEN = ['test_hidden_f2p', 'test_hidden_p2p', 'HINT-SECRET', 'HIDDEN-PATCH'];

const DOCKER = `const fs = require('node:fs');
const args = process.argv.slice(2);
fs.appendFileSync(cfg.log, JSON.stringify(args) + '\\n');
if (args[0] === 'pull' && cfg.failPull.some((s) => args.at(-1).includes(s))) { process.stderr.write('manifest unknown'); process.exit(1); }
if (args[0] === 'cp') fs.cpSync(cfg.src, args[2], { recursive: true });
if (args[0] === 'exec' && args.includes('bash')) { process.stdout.write('ran: ' + args.at(-1) + '\\n'); process.exit(args.at(-1) === 'false' ? 1 : 0); }
`;

const CLAUDE = `const fs = require('node:fs');
const { spawnSync } = require('node:child_process');
const git = (...a) => spawnSync('git', ['-c', 'safe.directory=*', ...a], { encoding: 'utf8' });
const args = process.argv.slice(2);
if (args[0] === '--version') { process.stdout.write('9.9.9 (stand-in)\\n'); process.exit(0); }
let prompt = '';
process.stdin.on('data', (d) => (prompt += d));
process.stdin.on('end', () => {
  const { HOME, CLAUDE_CONFIG_DIR } = process.env;
  const history = { log: git('log', '--all', '--format=%s').stdout.trim(), tags: git('tag').stdout.trim(), future: git('cat-file', '-t', cfg.future).status };
  fs.appendFileSync(cfg.log, JSON.stringify({ args, prompt, cwd: process.cwd(), HOME, CLAUDE_CONFIG_DIR, keys: Object.keys(process.env), history }) + '\\n');
  const say = (e) => process.stdout.write(JSON.stringify(e) + '\\n');
  say({ type: 'system', subtype: 'init', mcp_servers: [{ name: 'container', status: prompt.includes('NOMCP') ? 'failed' : 'connected' }] });
  if (prompt.includes('HANG')) return setTimeout(() => {}, 60000);
  if (prompt.includes('CRASH')) { process.stderr.write('boom'); process.exit(2); }
  if (prompt.includes('FIX')) { fs.writeFileSync('calc.py', 'def add(a, b):\\n    return a + b\\n'); fs.writeFileSync('new_file.py', 'x = 1\\n'); }
  if (prompt.includes('CFG')) fs.writeFileSync('setup.cfg', '[tool]\\nfixed = 1\\n');
  say({ type: 'result', subtype: 'success', is_error: false, total_cost_usd: 0.25, usage: { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 5 } });
});
`;

function bench(t, { issues, failPull = [], drift = [] }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rtb-arm-a-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const src = path.join(dir, 'src');
  fs.mkdirSync(src);
  fs.writeFileSync(path.join(src, 'calc.py'), 'def add(a, b):\n    return a - b\n');
  fs.writeFileSync(path.join(src, '.gitignore'), '*.cfg\n');
  fs.writeFileSync(path.join(src, 'setup.cfg'), '[tool]\nfixed = 0\n');
  const git = (...args) => execFileSync('git', ['-C', src, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { encoding: 'utf8' }).trim();
  git('init', '-q');
  git('add', '-A');
  git('add', '-f', 'setup.cfg');
  git('commit', '-q', '-m', 'base');
  const base = git('rev-parse', 'HEAD');
  git('tag', 'v-base');
  git('commit', '-q', '--allow-empty', '-m', 'future fix');
  const future = git('rev-parse', 'HEAD');
  git('tag', 'v-future');
  git('branch', 'future');
  git('reset', '-q', '--hard', base);
  for (const [k, v] of [['diff.noprefix', 'true'], ['color.ui', 'always'], ['diff.external', 'false']]) git('config', k, v);
  const stand = (name, body, cfg) => {
    const file = path.join(dir, name);
    fs.writeFileSync(file, `#!${process.execPath}\nconst cfg = ${JSON.stringify(cfg)};\n${body}`, { mode: 0o755 });
    return file;
  };
  const log = { docker: path.join(dir, 'docker.log'), claude: path.join(dir, 'claude.log') };
  const rows = issues.map((issue, i) => ({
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
    install_config: { test_cmd: 'pytest -rA tests/test_calc.py' },
  }));
  const manifest = { set: 'RTB-1', source: { dataset: LEADERBOARD, revision: 'rev1', splits: ['2026_04'] }, window: { from: '2026-03-01', to: '2026-05-31' }, tasks: rows.map((r, i) => taskEntry(r, `sha256:digest${i + 1}`)) };
  const manifestPath = path.join(dir, 'stand-in-set.json');
  fs.writeFileSync(manifestPath, JSON.stringify(manifest));
  const served = rows.map((r) => (drift.includes(r.instance_id) ? { ...r, FAIL_TO_PASS: '["tests/test_calc.py::test_other"]' } : r));
  const get = async (url) => {
    const u = new URL(url);
    if (u.hostname === 'huggingface.co') return { sha: 'rev1' };
    if (u.pathname === '/splits') return { splits: [{ split: '2026_04' }] };
    return { num_rows_total: served.length, rows: served.map((row) => ({ row })) };
  };
  const scratchRoot = path.join(dir, 'scratch');
  fs.mkdirSync(scratchRoot);
  const options = {
    manifestPath, model: 'claude-opus-5-5', effort: 'high', out: path.join(dir, 'out'), get, scratchRoot,
    docker: stand('docker', DOCKER, { log: log.docker, src, failPull }),
    claude: stand('claude', CLAUDE, { log: log.claude, future }),
  };
  const lines = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
  return { options, scratchRoot, base, docker: () => lines(log.docker), claude: () => lines(log.claude), lines };
}

// protects: two tasks, two repetitions: one prediction per instance per repetition, a trajectory per task, distinct run ids, every step priced
test('a run on 2 tasks writes predictions, trajectories and a versioned run manifest', async (t) => {
  const b = bench(t, { issues: ['FIX: add() subtracts', 'Nothing to change here'] });
  const run = await runArm({ ...b.options, runs: 2, now: () => new Date('2026-11-09T12:00:00.123Z') });
  const out = b.options.out;
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(out, 'run.json'), 'utf8')), run);
  assert.equal(run.schema, 'rtb-run/1');
  assert.equal(run.arm, 'A');
  assert.deepEqual(run.tasks, ['org__calc-1', 'org__calc-2']);
  assert.equal(run.versions.claude, '9.9.9 (stand-in)');
  assert.match(run.versions.rt_version, /^\d+\.\d+\.\d+/);
  assert.deepEqual(run.repetitions.map((r) => r.run_id), ['rtb-1-a-r1-20261109T120000Z', 'rtb-1-a-r2-20261109T120000Z']);
  for (const rep of run.repetitions) {
    const predictions = b.lines(path.join(out, rep.predictions));
    assert.equal(predictions.length, 1);
    assert.deepEqual(Object.keys(predictions[0]), ['instance_id', 'model_name_or_path', 'model_patch']);
    assert.equal(predictions[0].instance_id, 'org__calc-1');
    assert.match(predictions[0].model_patch, /\+    return a \+ b/);
    assert.match(predictions[0].model_patch, /new_file\.py/);
    const [fixed, untouched] = rep.tasks;
    assert.equal(fixed.status, 'predicted');
    assert.deepEqual(fixed.steps.map((s) => s.step), ['container', 'history', 'agent', 'patch', 'cleanup']);
    assert.ok(fixed.steps.every((s) => typeof s.seconds === 'number'));
    assert.deepEqual([fixed.cost_usd, fixed.tokens], [0.25, 125]);
    assert.deepEqual([untouched.status, untouched.reason], ['abstained', 'the agent left the working tree unchanged']);
    for (const task of rep.tasks) assert.match(b.lines(path.join(out, task.trajectory)).at(-1).type, /result/);
  }
  assert.deepEqual(fs.readdirSync(b.scratchRoot), [], 'every scratch worktree is removed');
  const docker = b.docker();
  const started = docker.filter((a) => a[0] === 'run').map((a) => a[a.indexOf('--name') + 1]);
  assert.equal(started.length, 4);
  for (const name of started) assert.ok(docker.some((a) => a.join(' ') === `rm -f ${name}`), `${name} is removed`);
  assert.ok(docker.filter((a) => a[0] === 'run').every((a) => a.join(' ').includes('--network none')));
  assert.ok(docker.some((a) => a.join(' ') === 'pull -q swerebench/sweb.eval.x86_64.org_1776_calc-1@sha256:digest1'), 'pulled by digest');
});

// protects: a tracked file .gitignore matches left out of the patch (or the task read as abstained), or the image's git config shaping the patch
test('#865 the patch keeps a tracked file .gitignore matches, in plain a/ b/ form whatever the image configures', async (t) => {
  const b = bench(t, { issues: ['CFG: the config is wrong', 'FIX: add() subtracts CFG'] });
  const run = await runArm({ ...b.options, runs: 1 });
  assert.deepEqual(run.repetitions[0].tasks.map((x) => x.status), ['predicted', 'predicted']);
  const [cfgOnly, both] = b.lines(path.join(b.options.out, run.repetitions[0].predictions)).map((p) => p.model_patch);
  assert.match(cfgOnly, /^diff --git a\/setup\.cfg b\/setup\.cfg\n[\s\S]*^-fixed = 0\n\+fixed = 1\n/m);
  assert.match(both, /^diff --git a\/calc\.py b\/calc\.py$/m);
  assert.match(both, /^\+\+\+ b\/setup\.cfg$/m);
  assert.ok(!both.includes('\x1b['), 'no colour codes');
});

// protects: the agent's prompt carries the issue text and never the hints, the test patch, FAIL_TO_PASS or PASS_TO_PASS
test('the hidden-test lists never reach the prompt, and each session has its own config', async (t) => {
  const b = bench(t, { issues: ['FIX: add() subtracts', 'Nothing to change here'] });
  await runArm({ ...b.options, runs: 1 });
  const calls = b.claude();
  assert.equal(calls.length, 2);
  for (const call of calls) {
    assert.match(call.prompt, /<issue>\n(FIX: add\(\) subtracts|Nothing to change here)\n<\/issue>/);
    for (const secret of HIDDEN) assert.ok(!call.prompt.includes(secret), `the prompt carries ${secret}`);
    assert.ok(!call.args.join(' ').includes('test_hidden'));
    assert.equal(call.CLAUDE_CONFIG_DIR, path.join(call.HOME, '.claude'));
    assert.ok(call.HOME.startsWith(b.scratchRoot), 'never the operator home');
    for (const flag of ['--restricted', '--strict-mcp-config', '--no-session-persistence']) assert.ok(call.args.includes(flag), flag);
    assert.equal(call.args[call.args.indexOf('--allowedTools') + 1], CONTAINER_TOOL);
    assert.ok(!call.args.includes('Bash') && !call.args[call.args.indexOf('--tools') + 1].includes('Bash'));
    assert.ok(!call.keys.some((k) => k.startsWith('GIT_') || k === 'GH_TOKEN'));
    assert.deepEqual(call.history, { log: 'base', tags: 'v-base', future: 128 }, 'no commit after the base is left to read');
  }
  assert.notEqual(calls[0].CLAUDE_CONFIG_DIR, calls[1].CLAUDE_CONFIG_DIR);
});

// protects: an evaluator failure (no image, a crashed session, a drifted row, no container tool) stays in the accounting, its container removed, the run going on
test('a failed task keeps its place and reason, and the run goes on', async (t) => {
  const b = bench(t, { issues: ['FIX: add()', 'CRASH please', 'FIX: add()', 'FIX: add() NOMCP'], failPull: ['digest1'], drift: ['org__calc-3'] });
  const run = await runArm({ ...b.options, runs: 1 });
  const [pull, crash, drift, nomcp] = run.repetitions[0].tasks;
  assert.deepEqual([pull.status, crash.status, drift.status, nomcp.status], ['failed', 'failed', 'failed', 'failed']);
  assert.equal(nomcp.reason, 'the container tool did not connect (failed)');
  assert.match(pull.reason, /docker pull failed \(exit 1\): manifest unknown/);
  assert.match(crash.reason, /claude exited 2: .*boom/s);
  assert.match(drift.reason, /no issue text: its hidden lists drifted/);
  assert.equal(fs.readFileSync(path.join(b.options.out, run.repetitions[0].predictions), 'utf8'), '');
  assert.equal(b.claude().length, 2);
  const docker = b.docker();
  assert.equal(docker.filter((a) => a[0] === 'rm').length, 5, 'both started containers, their copies and the one that never pulled');
});

// protects: a session past its timeout is stopped, its trajectory kept, and the task failed, never left running
test('a session past its timeout is stopped and the task fails', async (t) => {
  const b = bench(t, { issues: ['HANG forever'] });
  const run = await runArm({ ...b.options, runs: 1, timeoutSec: 1 });
  const [task] = run.repetitions[0].tasks;
  assert.equal(task.status, 'failed');
  assert.match(task.reason, /ran past 1s/);
  assert.equal(b.lines(path.join(b.options.out, task.trajectory))[0].subtype, 'init');
});

// protects: an earlier run is never written over, and an unknown --tasks id refuses before any container starts
test('a run refuses an existing run.json and an unknown task', async (t) => {
  const b = bench(t, { issues: ['FIX: add()'] });
  await assert.rejects(runArm({ ...b.options, runs: 1, ids: ['org__nope-9'] }), /org__nope-9 is not in/);
  await runArm({ ...b.options, runs: 1 });
  await assert.rejects(runArm({ ...b.options, runs: 1 }), /run\.json exists/);
  assert.equal(b.docker().filter((a) => a[0] === 'run').length, 1);
});

// protects: the agent's one command tool reaches the task's container by docker exec, over MCP on stdio
test('the container tool serves run over MCP', async (t) => {
  const b = bench(t, { issues: ['x'] });
  const child = spawn(process.execPath, [CONTAINER_CLI, '--serve', 'rtb-a-ctr', '--docker', b.options.docker, '--timeout', '30'], { stdio: ['pipe', 'pipe', 'inherit'] });
  const replies = new Map();
  const got = new Promise((resolve) => {
    readline.createInterface({ input: child.stdout }).on('line', (line) => {
      const msg = JSON.parse(line);
      replies.set(msg.id, msg);
      if (replies.size === 4) resolve();
    });
  });
  const send = (msg) => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...msg })}\n`);
  send({ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } });
  send({ method: 'notifications/initialized' });
  send({ id: 2, method: 'tools/list' });
  send({ id: 3, method: 'tools/call', params: { name: 'run', arguments: { command: 'python -m pytest -q' } } });
  send({ id: 4, method: 'tools/call', params: { name: 'run', arguments: { command: 'false' } } });
  await got;
  child.stdin.end();
  assert.equal(replies.get(1).result.protocolVersion, '2025-06-18');
  assert.deepEqual(replies.get(2).result.tools.map((x) => x.name), ['run']);
  assert.deepEqual(replies.get(3).result, { content: [{ type: 'text', text: 'ran: python -m pytest -q\n\n[exit 0]' }], isError: false });
  assert.equal(replies.get(4).result.isError, true);
  assert.ok(b.docker().some((a) => JSON.stringify(a) === JSON.stringify(['exec', '-w', '/testbed', 'rtb-a-ctr', 'timeout', '-k', '10', '30', 'bash', '-lc', 'python -m pytest -q'])));
});
