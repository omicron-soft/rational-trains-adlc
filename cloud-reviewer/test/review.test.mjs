import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REVIEW = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'review.mjs');

const repo = () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'review-repo-'));
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { cwd, encoding: 'utf8' }).trim();
  git('init', '-q');
  fs.writeFileSync(path.join(cwd, 'a.js'), 'const rate = 1;\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'base');
  fs.writeFileSync(path.join(cwd, 'a.js'), 'const rate = latestRate ?? 0;\n');
  git('commit', '-qam', 'head');
  return { cwd, git };
};

// A stand-in gemini: a version, or its environment recorded and the given events streamed; `hang` ignores SIGTERM and
// waits.
const fakeGemini = ({ version = '0.62.0', answer = 'NO FINDINGS', calls = [['read_file', { file_path: 'a.js' }]], hang = false } = {}) => {
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'fake-gemini-'));
  const envFile = path.join(bin, 'env.json');
  const events = [
    ...calls.flatMap(([name, params], i) => [
      { type: 'tool_use', tool_id: `t${i}`, tool_name: name, parameters: params },
      { type: 'tool_result', tool_id: `t${i}`, status: 'success' },
    ]),
    { type: 'message', role: 'assistant', content: answer, delta: true },
    { type: 'result', status: 'success', stats: { total_tokens: 30, input_tokens: 10, input: 10, cached: 0 } },
  ];
  const json = events.map((e) => JSON.stringify(e)).join('\n') + '\n';
  fs.writeFileSync(
    path.join(bin, 'gemini'),
    `#!/usr/bin/env node
if (process.argv.includes('--version')) { console.log(${JSON.stringify(version)}); process.exit(0); }
require('fs').writeFileSync(${JSON.stringify(envFile)}, JSON.stringify(process.env));
${hang ? "process.on('SIGTERM', () => {}); setTimeout(() => {}, 60000); return;" : ''}
process.stdin.resume(); process.stdin.on('end', () => process.stdout.write(${JSON.stringify(json)}));
`,
    { mode: 0o755 }
  );
  return { bin, envFile };
};

const runReview = (cwd, bin, extraEnv = {}, args = []) => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'review-out-'));
  const t0 = Date.now();
  const r = spawnSync(process.execPath, [REVIEW, '--repo', cwd, '--base', 'HEAD~1', '--head', 'HEAD', '--out', out, ...args], {
    encoding: 'utf8',
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, ...extraEnv },
  });
  return { status: r.status, result: JSON.parse(r.stdout.trim().split('\n').pop()), ms: Date.now() - t0, out };
};

test('an unverified Gemini CLI version is refused before anything runs', () => {
  const { cwd } = repo();
  const { bin, envFile } = fakeGemini({ version: '0.70.1' });
  const { result } = runReview(cwd, bin);
  assert.match(result.gate, /^FAIL \(Gemini CLI 0\.70\.1 is not the verified/);
  assert.equal(fs.existsSync(envFile), false);
});

test('a checkout with uncommitted changes is refused', () => {
  const { cwd } = repo();
  fs.writeFileSync(path.join(cwd, 'a.js'), 'const rate = 2;\n');
  const { bin } = fakeGemini();
  assert.equal(runReview(cwd, bin).result.gate, 'FAIL (the checkout has uncommitted changes)');
});

test('a tracked symlink named .gemini is refused', () => {
  const { cwd, git } = repo();
  fs.mkdirSync(path.join(cwd, 'cfg'));
  fs.writeFileSync(path.join(cwd, 'cfg', 'settings.json'), '{}\n');
  fs.symlinkSync('cfg', path.join(cwd, '.gemini'));
  git('add', '-A');
  git('commit', '-qm', 'link');
  const { bin, envFile } = fakeGemini();
  assert.match(runReview(cwd, bin).result.gate, /^FAIL \(Gemini workspace config would load: .*\.gemini/);
  assert.equal(fs.existsSync(envFile), false);
});

test('Gemini runs with an allowlisted environment and a private HOME', () => {
  const { cwd } = repo();
  const { bin, envFile } = fakeGemini();
  const { result } = runReview(cwd, bin, { SECRET_TOKEN: 'leak-me', GH_TOKEN: 'leak-me-too' });
  assert.equal(result.gate, 'PASS (no findings)');
  const seen = JSON.parse(fs.readFileSync(envFile, 'utf8'));
  assert.equal(seen.SECRET_TOKEN, undefined);
  assert.equal(seen.GH_TOKEN, undefined);
  assert.notEqual(seen.HOME, os.homedir());
  assert.equal(seen.GEMINI_CLI_NO_RELAUNCH, 'true');
  assert.equal(fs.existsSync(seen.HOME), false, 'the private HOME is removed after the run');
});

test('the timeout kills a run that ignores SIGTERM, and the run fails', () => {
  const { cwd } = repo();
  const { bin } = fakeGemini({ hang: true });
  const { result, ms } = runReview(cwd, bin, {}, ['--timeout', '1']);
  assert.match(result.gate, /^FAIL \((ETIMEDOUT|killed by SIGKILL)/);
  assert.ok(ms < 15000, `took ${ms} ms`);
});

test('a real finding is kept, and a forbidden tool fails the run', () => {
  const { cwd } = repo();
  const report = '### [P2] A missing rate counts as zero\nFile: a.js:1\nQuote:\n```\nconst rate = latestRate ?? 0;\n```\nScenario: no rate -> 0.\nFix: return null.\n';
  const ok = runReview(cwd, fakeGemini({ answer: report }).bin).result;
  assert.equal(ok.gate, 'PASS');
  assert.equal(ok.kept[0].where, 'a.js:1');
  const bad = runReview(cwd, fakeGemini({ answer: report, calls: [['read_file', { file_path: 'a.js' }], ['run_shell_command', { command: 'id' }]] }).bin).result;
  assert.match(bad.gate, /^FAIL \(used a tool outside the read allowlist: run_shell_command\)/);
});

test('a checkout that is not --head is refused, unless a replay says so; a bad ref is refused too', () => {
  const { cwd, git } = repo();
  const head = git('rev-parse', 'HEAD');
  git('checkout', '-q', 'HEAD~1');
  const { bin } = fakeGemini();
  assert.match(runReview(cwd, bin).result.gate, /^FAIL \(--base HEAD~1 is not a commit/);
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'review-out-'));
  const r = spawnSync(process.execPath, [REVIEW, '--repo', cwd, '--base', `${head}~1`, '--head', head, '--out', out], { encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } });
  assert.match(JSON.parse(r.stdout.trim().split('\n').pop()).gate, /^FAIL \(the checkout is not --head/);
  const replay = spawnSync(process.execPath, [REVIEW, '--repo', cwd, '--base', `${head}~1`, '--head', head, '--out', out, '--allow-other-checkout'], { encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } });
  assert.doesNotMatch(JSON.parse(replay.stdout.trim().split('\n').pop()).gate, /not --head/);
});

test('a run that read none of the changed files fails', () => {
  const { cwd, git } = repo();
  fs.writeFileSync(path.join(cwd, 'other.js'), 'const other = 1;\n');
  git('add', '-A');
  git('commit', '-qm', 'other');
  const { bin } = fakeGemini({ calls: [['read_file', { file_path: 'a.js' }]] });
  const { result } = runReview(cwd, bin);
  assert.match(result.gate, /^FAIL \(read none of the 1 changed file\)/);
});

test('an empty answer is retried once, and a second one fails', () => {
  const { cwd } = repo();
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'fake-gemini-'));
  const counter = path.join(bin, 'runs');
  const answered = JSON.stringify({ type: 'message', role: 'assistant', content: 'NO FINDINGS', delta: true });
  const done = JSON.stringify({ type: 'result', status: 'success', stats: { total_tokens: 3, input_tokens: 1, input: 1, cached: 0 } });
  const read = [JSON.stringify({ type: 'tool_use', tool_id: 'r', tool_name: 'read_file', parameters: { file_path: 'a.js' } }), JSON.stringify({ type: 'tool_result', tool_id: 'r', status: 'success' })].join('\n');
  const script = (emptyRuns) => `#!/usr/bin/env node
const fs = require('fs');
if (process.argv.includes('--version')) { console.log('0.62.0'); process.exit(0); }
const n = (fs.existsSync(${JSON.stringify(counter)}) ? Number(fs.readFileSync(${JSON.stringify(counter)}, 'utf8')) : 0) + 1;
fs.writeFileSync(${JSON.stringify(counter)}, String(n));
process.stdin.resume(); process.stdin.on('end', () => process.stdout.write(${JSON.stringify(read)} + '\\n' + (n > ${emptyRuns} ? ${JSON.stringify(answered)} + '\\n' : '') + ${JSON.stringify(done)} + '\\n'));
`;
  fs.writeFileSync(path.join(bin, 'gemini'), script(1), { mode: 0o755 });
  const { result: retried, out } = runReview(cwd, bin);
  assert.equal(retried.gate, 'PASS (no findings)');
  assert.equal(retried.attempts, 2);
  assert.equal(retried.tokens.total, 6);
  assert.equal(fs.existsSync(path.join(out, 'raw.attempt1.jsonl')), true);
  fs.rmSync(counter);
  fs.writeFileSync(path.join(bin, 'gemini'), script(5), { mode: 0o755 });
  assert.equal(runReview(cwd, bin).result.gate, 'FAIL (empty answer, after 2 attempts)');
});

test('a deletion-only change is reviewed from its diff, not failed as unread', () => {
  const { cwd, git } = repo();
  fs.writeFileSync(path.join(cwd, 'b.js'), 'export const legacy = () => 1;\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'add b');
  git('rm', '-q', 'b.js');
  git('commit', '-q', '-m', 'delete b');
  const { result } = runReview(cwd, fakeGemini().bin);
  assert.equal(result.gate, 'PASS (no findings)');
  assert.equal(result.diffFiles, 1);
  assert.deepEqual(result.unreadChanged, []);
});

test('no retry when too little of the time budget is left', () => {
  const { cwd } = repo();
  const { result } = runReview(cwd, fakeGemini({ answer: '' }).bin, {}, ['--timeout', '30']);
  assert.equal(result.gate, 'FAIL (empty answer)');
  assert.equal(result.attempts, 1);
});

test('a time budget spent in preflight ends as a timeout, not a crash', () => {
  const { cwd } = repo();
  const { status, result } = runReview(cwd, fakeGemini().bin, {}, ['--timeout', '0.001']);
  assert.equal(status, 0);
  assert.match(result.gate, /^FAIL \(ETIMEDOUT/);
});

test("a failed run carries the tail of Gemini CLI's stderr, and a good one does not", () => {
  const { cwd } = repo();
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'fake-gemini-'));
  fs.writeFileSync(
    path.join(bin, 'gemini'),
    `#!/usr/bin/env node
if (process.argv.includes('--version')) { console.log('0.62.0'); process.exit(0); }
process.stdin.resume(); process.stdin.on('end', () => { console.error('True color (24-bit) support not detected'); console.error('ApiError: 429 RESOURCE_EXHAUSTED'); process.exit(1); });
`,
    { mode: 0o755 },
  );
  const failed = runReview(cwd, bin).result;
  assert.equal(failed.gate, 'FAIL (exit 1, no result event, empty answer, after 2 attempts)');
  assert.equal(failed.stderrTail, 'attempt 1:\nApiError: 429 RESOURCE_EXHAUSTED\nattempt 2:\nApiError: 429 RESOURCE_EXHAUSTED');
  assert.equal(runReview(cwd, fakeGemini().bin).result.stderrTail, undefined);
});

test('a file list passed as JSON keeps a comma in a file name', () => {
  const { cwd, git } = repo();
  fs.writeFileSync(path.join(cwd, 'a,b.js'), 'export const x = 1;\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'comma');
  const { result } = runReview(cwd, fakeGemini({ calls: [['read_file', { file_path: 'a,b.js' }]] }).bin, {}, ['--paths-json', '["a,b.js"]']);
  assert.equal(result.gate, 'PASS (no findings)');
  assert.equal(result.diffFiles, 1);
  assert.equal(result.changedRead, 1);
  assert.match(runReview(cwd, fakeGemini().bin, {}, ['--paths-json', '"a,b.js"']).result.gate, /^FAIL \(--paths-json is not an array/);
});

test('a forbidden tool in an empty first attempt still fails the run', () => {
  const { cwd } = repo();
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'fake-gemini-'));
  const counter = path.join(bin, 'runs');
  const ev = (...e) => e.map((x) => JSON.stringify(x)).join('\n') + '\n';
  const done = { type: 'result', status: 'success', stats: { total_tokens: 3, input_tokens: 1, input: 1, cached: 0 } };
  const first = ev({ type: 'tool_use', tool_id: 's', tool_name: 'run_shell_command', parameters: { command: 'id' } }, { type: 'tool_result', tool_id: 's', status: 'success' }, done);
  const second = ev({ type: 'tool_use', tool_id: 'r', tool_name: 'read_file', parameters: { file_path: 'a.js' } }, { type: 'tool_result', tool_id: 'r', status: 'success' }, { type: 'message', role: 'assistant', content: 'NO FINDINGS', delta: true }, done);
  fs.writeFileSync(
    path.join(bin, 'gemini'),
    `#!/usr/bin/env node
const fs = require('fs');
if (process.argv.includes('--version')) { console.log('0.62.0'); process.exit(0); }
const n = (fs.existsSync(${JSON.stringify(counter)}) ? Number(fs.readFileSync(${JSON.stringify(counter)}, 'utf8')) : 0) + 1;
fs.writeFileSync(${JSON.stringify(counter)}, String(n));
process.stdin.resume(); process.stdin.on('end', () => process.stdout.write(n === 1 ? ${JSON.stringify(first)} : ${JSON.stringify(second)}));
`,
    { mode: 0o755 },
  );
  const { result } = runReview(cwd, bin);
  assert.equal(result.attempts, 2);
  assert.equal(result.gate, 'FAIL (used a tool outside the read allowlist: run_shell_command)');
  assert.deepEqual(result.toolCalls, { read_file: { success: 1 }, run_shell_command: { success: 1 } });
});

test('a refused forbidden tool is a warning; one that ran fails the review', () => {
  const { cwd } = repo();
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'fake-gemini-'));
  const ev = (...e) => e.map((x) => JSON.stringify(x)).join('\n') + '\n';
  const stream = (shellStatus) =>
    ev(
      { type: 'tool_use', tool_id: 's', tool_name: 'run_shell_command', parameters: { command: 'npm test' } },
      { type: 'tool_result', tool_id: 's', status: shellStatus, ...(shellStatus === 'error' ? { error: { type: 'tool_not_registered', message: 'Tool "run_shell_command" not found.' } } : {}) },
      { type: 'tool_use', tool_id: 'r', tool_name: 'read_file', parameters: { file_path: 'a.js' } },
      { type: 'tool_result', tool_id: 'r', status: 'success' },
      { type: 'message', role: 'assistant', content: 'NO FINDINGS', delta: true },
      { type: 'result', status: 'success', stats: { total_tokens: 3, input_tokens: 1, input: 1, cached: 0 } },
    );
  const write = (shellStatus) =>
    fs.writeFileSync(path.join(bin, 'gemini'), `#!/usr/bin/env node\nif (process.argv.includes('--version')) { console.log('0.62.0'); process.exit(0); }\nprocess.stdin.resume(); process.stdin.on('end', () => process.stdout.write(${JSON.stringify(stream(shellStatus))}));\n`, { mode: 0o755 });
  write('error');
  const refused = runReview(cwd, bin).result;
  assert.equal(refused.gate, 'PASS (no findings)');
  assert.deepEqual(refused.refusedTools, ['run_shell_command']);
  write('success');
  assert.equal(runReview(cwd, bin).result.gate, 'FAIL (used a tool outside the read allowlist: run_shell_command)');
});
