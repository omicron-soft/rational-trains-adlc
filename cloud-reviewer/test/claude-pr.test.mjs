import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readClaudeEvents, claudeArgs, DEEPSEEK_ENDPOINT, gateRun, runClaude, timeoutOf, TOOLS, triesOf } from '../claude-pr.mjs';
import { pollUntil, running } from '../../lib/supervise.mjs';

const ROOT = '/tmp/review/checkout';
const ev = (o) => JSON.stringify(o);
const use = (id, name, input) => ev({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input }] } });
const res = (id, isError = false) => ev({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, is_error: isError, content: 'x' }] } });
const result = (o = {}) => ev({ type: 'result', subtype: 'success', is_error: false, result: '### [P2] x', total_cost_usd: 0.41234, num_turns: 9, usage: { input_tokens: 10, cache_creation_input_tokens: 2000, cache_read_input_tokens: 50000, output_tokens: 3000 }, ...o });

test('the files a Sonnet run read are its successful Reads and Greps on one file', () => {
  const text = [
    ev({ type: 'system', subtype: 'init', tools: TOOLS }),
    use('a', 'Read', { file_path: `${ROOT}/tools/a.mjs` }),
    use('b', 'Read', { file_path: `${ROOT}/tools/missing.mjs` }),
    use('c', 'Grep', { pattern: 'x', path: `${ROOT}/rational-trains/ci/report.mjs`, output_mode: 'content' }),
    use('d', 'Glob', { pattern: '**/*.mjs', path: ROOT }),
    use('e', 'Read', { file_path: '/etc/passwd' }),
    use('f', 'Read', { file_path: `${ROOT}/never-answered.mjs` }),
    res('a'),
    res('b', true),
    res('c'),
    res('d'),
    res('e'),
    result(),
  ].join('\n');
  const r = readClaudeEvents(text, ROOT);
  assert.deepEqual(r.read.sort(), ['rational-trains/ci/report.mjs', 'tools/a.mjs']);
  assert.equal(r.calls, 6);
  assert.equal(r.succeeded, 4);
  assert.equal(r.answer, '### [P2] x');
  assert.equal(r.error, null);
  assert.deepEqual(r.usage, { input: 52010, cached: 50000, cacheWrite: 2000, output: 3000 });
  assert.equal(r.costUsd, 0.412);
  assert.equal(r.turns, 9);
});

test('an error result or a missing one is a failed run', () => {
  const failed = readClaudeEvents(result({ subtype: 'error_max_turns', is_error: true, result: undefined }), ROOT);
  assert.equal(failed.error, 'error_max_turns');
  const killed = readClaudeEvents([use('a', 'Read', { file_path: `${ROOT}/a.js` }), res('a'), ev({ type: 'assistant', message: { content: [{ type: 'text', text: 'half an answer' }] } })].join('\n'), ROOT);
  assert.equal(killed.error, 'no result event');
  assert.equal(killed.answer, 'half an answer');
  assert.deepEqual(killed.read, ['a.js']);
  const gate = gateRun({ run: { code: null, signal: 'SIGKILL' }, ev: killed, answer: killed.answer, readable: ['a.js'], read: ['a.js'], checkout: ROOT, allFiles: [], baseFiles: [] });
  assert.match(gate.gate, /^FAIL \(killed by SIGKILL\)$/);
  const errored = gateRun({ run: { code: 1 }, ev: failed, answer: '', readable: [], read: [], checkout: ROOT, allFiles: [], baseFiles: [] });
  assert.match(errored.gate, /^FAIL \(exit 1, result: error_max_turns, empty answer\)$/);
});

test('a Sonnet review that read none of the changed files fails', () => {
  const r = gateRun({ run: { code: 0 }, ev: { error: null, succeeded: 3 }, answer: 'No findings.', readable: ['a.js', 'b.js'], read: [], checkout: ROOT, allFiles: ['a.js', 'b.js'], baseFiles: [] });
  assert.match(r.gate, /^FAIL \((read none of the 2 changed files|reviewed without reading any file)\)$/);
});

test('the claude command line keeps the reviewer read-only and bare', () => {
  const args = claudeArgs({ model: 'claude-sonnet-5-5', effort: 'high' });
  for (const flag of ['-p', '--safe-mode', '--restricted', '--strict-mcp-config', '--no-session-persistence']) assert.ok(args.includes(flag), flag);
  assert.equal(args[args.indexOf('--tools') + 1], 'Read,Grep,Glob');
  assert.equal(args[args.indexOf('--model') + 1], 'claude-sonnet-5-5');
  assert.equal(args[args.indexOf('--effort') + 1], 'high');
  assert.equal(args[args.indexOf('--output-format') + 1], 'stream-json');
  assert.ok(!args.some((a) => /dangerously|bypass|allowedTools|add-dir/i.test(a)));
});

test('a Grep reads a file only in content mode', () => {
  const text = [use('a', 'Grep', { pattern: 'x', path: `${ROOT}/a.js` }), use('b', 'Grep', { pattern: 'x', path: `${ROOT}/b.js`, output_mode: 'content' }), res('a'), res('b'), result()].join('\n');
  assert.deepEqual(readClaudeEvents(text, ROOT).read, ['b.js']);
});

const QUOTE = 'export const rate = latestRate ?? 0;';
const FINDING = ['### [P2] A missing rate falls back to 0', 'File: src/app.js:1', 'Quote:', '```', QUOTE, '```', 'Scenario: no rate -> every amount shows as 0.', 'Fix: return null.'].join('\n');
const TAIL = { stdout: 64 * 1024, stderr: 4096 };

/** A checkout with src/app.js and a stand-in `claude` running `body` (node) on PATH. @param {string} body */
function standIn(body) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-pr-1587-'));
  fs.mkdirSync(path.join(dir, 'src'));
  fs.writeFileSync(path.join(dir, 'src/app.js'), `${QUOTE}\n`);
  fs.mkdirSync(path.join(dir, 'bin'));
  fs.writeFileSync(path.join(dir, 'bin/claude'), `#!${process.execPath}\nconst root = process.cwd();\nconst out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');\n${body}\n`, { mode: 0o755 });
  const home = path.join(dir, 'home');
  const env = { PATH: `${path.join(dir, 'bin')}:/usr/bin:/bin`, HOME: home, CLAUDE_CONFIG_DIR: path.join(home, '.claude'), ANTHROPIC_BASE_URL: DEEPSEEK_ENDPOINT, ANTHROPIC_AUTH_TOKEN: 'a-key' };
  return { dir, env, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

// protects: a read made early in a stream that outgrows the kept tail still counts, so the gate passes a real review (G7)
test('#1587 runClaude keeps the evidence whole while the raw output is cut to its tail', async () => {
  const s = standIn(`
out({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'Read', input: { file_path: root + '/src/app.js' } }] } });
out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: ${JSON.stringify(QUOTE)} }] } });
out({ type: 'system', subtype: 'api_retry', attempt: 1, error_status: 529 });
for (let i = 0; i < 40; i++) out({ type: 'assistant', message: { content: [{ type: 'text', text: 'x'.repeat(16 * 1024) }] } });
out({ type: 'result', subtype: 'success', is_error: false, result: ${JSON.stringify(FINDING)}, num_turns: 3, usage: { input_tokens: 10, output_tokens: 5 } });
process.stdin.resume();`);
  try {
    const run = await runClaude('a prompt', { reviewer: 'deepseek', cwd: s.dir, args: ['-p'], env: s.env, timeoutMs: 20_000, tailBytes: TAIL });
    assert.equal(run.code, 0, run.stderr);
    assert.equal(run.capture.cut, true);
    assert.ok(run.capture.stdoutBytes > 640 * 1024 && Buffer.byteLength(run.stdout) <= TAIL.stdout, `${run.capture.stdoutBytes} / ${run.stdout.length}`);
    assert.deepEqual(readClaudeEvents(run.stdout, s.dir).read, [], 'the tail alone has lost the read');
    const ev = run.events;
    assert.deepEqual([ev.read, ev.succeeded, ev.answer, ev.error, ev.usage, ev.attempts.tries], [['src/app.js'], 1, FINDING, null, { input: 10, cached: 0, cacheWrite: 0, output: 5 }, [529, 200]]);
    const gate = gateRun({ run, ev, answer: ev.answer, readable: ['src/app.js'], read: ev.read, checkout: s.dir, allFiles: ['src/app.js'], baseFiles: ['src/app.js'], readBase: () => '' });
    assert.ok(!gate.gate.startsWith('FAIL'), gate.gate);
    assert.equal(gate.kept.length, 1);
  } finally {
    s.done();
  }
});

// protects: a reviewer that outlives its deadline is stopped with its whole group, its output still bounded
test('#1587 runClaude at its deadline: TERM to the group, KILL after the grace, the grandchild gone', async () => {
  const s = standIn(`
process.on('SIGTERM', () => {});
const child = require('child_process').spawn('sleep', ['60'], { stdio: 'ignore' });
require('fs').writeFileSync(root + '/grandchild', String(child.pid));
setInterval(() => out({ type: 'assistant', message: { content: [{ type: 'text', text: 'y'.repeat(32 * 1024) }] } }), 5);`);
  try {
    const started = Date.now();
    const run = await runClaude('a prompt', { reviewer: 'deepseek', cwd: s.dir, args: ['-p'], env: s.env, timeoutMs: 1000, graceMs: 300, tailBytes: TAIL });
    assert.ok(Date.now() - started < 15_000);
    assert.deepEqual([run.timedOut, run.signal], [true, 'SIGKILL']);
    assert.ok(Buffer.byteLength(run.stdout) <= TAIL.stdout && run.capture.cut);
    const grandchild = Number(fs.readFileSync(path.join(s.dir, 'grandchild'), 'utf8'));
    assert.equal((await pollUntil(() => (running(grandchild) ? null : true), { timeoutMs: 5000, everyMs: 50 })).timedOut, false, `sleep ${grandchild} outlived the review`);
    assert.match(gateRun({ run, ev: run.events, answer: '', readable: [], read: [], checkout: s.dir, allFiles: [], baseFiles: [] }).gate, /^FAIL \(timed out, killed by SIGKILL/);
  } finally {
    s.done();
  }
});

// protects: a model's usage with fields missing, or none at all, counts them as 0, never NaN (#1616)
test('#1616 byModel: a missing count is 0', () => {
  const r = readClaudeEvents(result({ modelUsage: { 'claude-sonnet-5-5': { inputTokens: 7, cacheReadInputTokens: 3, outputTokens: 5 }, 'claude-haiku-4-5': null } }), ROOT);
  assert.deepEqual(r.byModel, [{ alias: 'claude-sonnet-5-5', input: 10, cached: 3, cacheWrite: 0, output: 5 }, { alias: 'claude-haiku-4-5', input: 0, cached: 0, cacheWrite: 0, output: 0 }]);
  assert.deepEqual(readClaudeEvents(result(), ROOT).byModel, []);
});

// protects: a review always runs under a deadline: a --timeout of 0 or no number is refused before any review starts (#1616)
test('#1616 --timeout: seconds or a duration above 0, else refused', async () => {
  assert.deepEqual(['900', '90s', '10m', '1.5h'].map(timeoutOf), [900_000, 90_000, 600_000, 5_400_000]);
  for (const bad of ['0', 'abc', '', '-5', '30x', '9'.repeat(400)]) assert.throws(() => timeoutOf(bad), /--timeout is seconds or a duration above 0/, bad);
  const cli = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../claude-pr.mjs');
  for (const bad of ['0', 'abc']) {
    const r = spawnSync(process.execPath, [cli, '--pr', '1', '--timeout', bad], { encoding: 'utf8', timeout: 60_000 });
    assert.equal(r.status, 1, r.stderr);
    assert.match(r.stderr, /--timeout is seconds or a duration above 0 .*\nclaude-pr: no review ran \(exit 1\)/);
  }
  for (const timeoutMs of [Number.NaN, 0, -1, undefined, Infinity]) {
    await assert.rejects(runClaude('a prompt', { reviewer: 'deepseek', cwd: ROOT, args: ['-p'], env: {}, timeoutMs }), /timeoutMs is a number of milliseconds above 0/);
  }
});

// protects: a review's re-run journaling a second review_start under its tag, so one landed review reads as two starts
test('[1828-fca817] the tries of one review journal one review_start, each try run inside its own start marker', async () => {
  const [events, marks, runs] = [[], [], []];
  const run = async (prompt, o) => (runs.push([prompt, o.args[o.args.indexOf('--effort') + 1]]), { code: 0 });
  const timed = triesOf({ reviewer: 'sonnet', model: 'claude-sonnet-5-5', effort: 'high', key: null, cwd: ROOT, timeoutMs: 1000, event: async (stage, detail) => events.push([stage, detail]), mark: (state) => marks.push(Object.keys(state)[0]), run });
  assert.deepEqual([await timed('first'), await timed('again')], [{ code: 0 }, { code: 0 }]);
  assert.deepEqual(events, [['review_start', 'high']]);
  assert.deepEqual(runs, [['first', 'high'], ['again', 'high']]);
  assert.deepEqual(marks, ['pid', 'ended', 'pid', 'ended']);
});
