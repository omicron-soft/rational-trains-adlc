import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { EXIT, launch as launcher, waitFor } from '../../train/wait-for.mjs';

const OPTIONS = { timeoutMs: 5000, everyMs: 10 };
const CAR_SUCCESS = "== no announcement to send: PR #1594 is a car merged into train/0.5.81, and the train's status comment carries it; only a release into main is announced (#779)";
const STOPPED = '== release stopped at reviews: PR #1594 has an unresolved P1';
const CHILD = `
  printf '%s' "$1"
  printf '%s' "$2" >&2
  printf ready >&3
  IFS= read -r finish
  if [ -n "$4" ]; then kill -s "$4" "$$"; else exit "$3"; fi
`;

// The launcher owns the child; only its close event publishes a run-bound terminal record, by atomic rename.
async function launch(t, { exitCode = 0, stdout = '', stderr = '', signal = null, record = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wait-for-2198-'));
  const result = path.join(dir, 'completion.json');
  const runId = randomUUID();
  const child = spawn('/bin/sh', ['-c', CHILD, 'queue-fixture', stdout, stderr, String(exitCode), signal?.replace(/^SIG/, '') ?? ''], { stdio: ['pipe', 'pipe', 'pipe', 'pipe'] });
  const ready = once(child.stdio[3], 'data');
  let out = '';
  let err = '';
  child.stdout.setEncoding('utf8').on('data', (text) => { out += text; });
  child.stderr.setEncoding('utf8').on('data', (text) => { err += text; });
  const done = once(child, 'close').then(([code, endedBy]) => {
    const completion = {
      runId, pid: child.pid,
      exitCode: code ?? 128 + os.constants.signals[endedBy],
      signal: endedBy, stdout: out, stderr: err,
    };
    if (record) {
      fs.writeFileSync(`${result}.tmp`, JSON.stringify(completion));
      fs.renameSync(`${result}.tmp`, result);
    }
    return completion;
  });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await done;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  assert.equal(String((await ready)[0]), 'ready');
  return {
    target: { kind: 'pid', pid: child.pid, result, runId },
    finish: () => child.stdin.end('finish\n'),
    done,
  };
}

test('[2198-0a1823] a refused queue run returns its recorded status and quotes the captured stderr reason', async (t) => {
  const run = await launch(t, {
    exitCode: 1,
    stdout: '== checking PR #1594\n',
    stderr: `${STOPPED}\n== nothing was merged; fix the finding and retry\n`,
  });
  const waiting = waitFor(run.target, OPTIONS);
  run.finish();
  const result = await waiting;
  const completion = await run.done;
  assert.equal(completion.exitCode, 1);
  assert.ok(completion.stderr.includes(STOPPED));
  assert.equal(result.exit, completion.exitCode, result.line);
  assert.ok(result.line.includes(STOPPED), result.line);
});

test('[2198-886b30] a successful car run quotes its actual success output without a Released line', async (t) => {
  const run = await launch(t, { stdout: `${CAR_SUCCESS}\n` });
  const waiting = waitFor(run.target, OPTIONS);
  run.finish();
  const result = await waiting;
  const completion = await run.done;
  assert.equal(completion.exitCode, 0);
  assert.doesNotMatch(completion.stdout, /Released/);
  assert.equal(result.exit, 0, result.line);
  assert.ok(result.line.includes(CAR_SUCCESS), result.line);
});

for (const sample of [
  { name: 'Authority hold', exitCode: 3, stdout: '== Authority is not granted; the car is held\n' },
  { name: 'lock refusal', exitCode: 75, stdout: '== the release lock was not free in time; nothing was released\n' },
  { name: 'process termination', signal: 'SIGTERM', stderr: '== queue interrupted before its merge\n' },
]) {
  test(`[2198-0f65e5] ${sample.name} reports the recorded outcome`, async (t) => {
    const run = await launch(t, sample);
    const waiting = waitFor(run.target, OPTIONS);
    run.finish();
    const result = await waiting;
    const completion = await run.done;
    assert.equal(completion.exitCode, sample.signal ? 128 + os.constants.signals[sample.signal] : sample.exitCode);
    assert.equal(result.exit, completion.exitCode, result.line);
    assert.ok(result.line.includes((sample.stdout ?? sample.stderr).trim()), result.line);
  });
}

for (const exitCode of [0, 1, 3, 75]) {
  test(`[2198-0f65e5] an already-ended PID still reports its recorded status ${exitCode}`, async (t) => {
    const run = await launch(t, { exitCode, stdout: '== completed queue run\n' });
    run.finish();
    const completion = await run.done;
    const result = await waitFor(run.target, OPTIONS);
    assert.equal(result.exit, completion.exitCode, result.line);
    assert.ok(result.line.includes('== completed queue run'), result.line);
  });
}

test('[2198-0a1823] a successful-looking output line cannot override a recorded refusal', async (t) => {
  const run = await launch(t, { exitCode: 1, stdout: `${CAR_SUCCESS}\nReleased an earlier car\n`, stderr: `${STOPPED}\n` });
  const waiting = waitFor(run.target, OPTIONS);
  run.finish();
  const result = await waiting;
  await run.done;
  assert.equal(result.exit, 1, result.line);
  assert.ok(result.line.includes(STOPPED), result.line);
});

const INVALID = [
  ['missing', () => null],
  ['truncated', () => '{"exitCode":0,'],
  ['incomplete', (r) => JSON.stringify({ pid: r.pid, runId: r.runId, stdout: `${CAR_SUCCESS}\n`, stderr: '' })],
  ['another PID', (r) => JSON.stringify({ ...r, pid: r.pid + 1 })],
  ['another run of the same PID', (r) => JSON.stringify({ ...r, runId: randomUUID() })],
  ['null terminal status', (r) => JSON.stringify({ ...r, exitCode: null })],
];

for (const [name, contents] of INVALID) {
  for (const alreadyEnded of [false, true]) {
    test(`[2198-0f65e5] ${name} completion record is unknown when the PID ${alreadyEnded ? 'has already ended' : 'ends during the wait'}`, async (t) => {
      const run = await launch(t, { record: false, stdout: `${CAR_SUCCESS}\n` });
      const data = contents({ pid: run.target.pid, runId: run.target.runId, exitCode: 0, signal: null, stdout: `${CAR_SUCCESS}\n`, stderr: '' });
      if (data !== null) fs.writeFileSync(run.target.result, data);
      let waiting;
      if (!alreadyEnded) waiting = waitFor(run.target, OPTIONS);
      run.finish();
      await run.done;
      const result = await (waiting ?? waitFor(run.target, OPTIONS));
      assert.ok(Number.isInteger(result.exit) && result.exit > 0, result.line);
      assert.ok(![EXIT.error, EXIT.failed, EXIT.missing, EXIT.usage, EXIT.timeout, 75, 143].includes(result.exit), `unknown-result status must be distinct: ${result.exit}: ${result.line}`);
      assert.match(result.line, /unknown|incomplete|mismatch|no.*result/i);
    });
  }
}

const sinks = () => {
  const sink = () => {
    const s = Object.assign(new EventEmitter(), { text: '' });
    s.write = (t) => ((s.text += t), true);
    return s;
  };
  return { stdout: sink(), stderr: sink() };
};

async function launched(t, command, { before, prior } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wait-for-2267-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const record = path.join(dir, 'completion.json');
  if (prior) fs.writeFileSync(record, prior);
  const streams = sinks();
  const printed = [];
  const running = launcher(record, command, { print: (line) => printed.push(line), streams });
  before?.(streams);
  const status = await running;
  return { status, rec: JSON.parse(fs.readFileSync(record, 'utf8')), streams, printed, dir };
}

test('[2267-d696ed] the launcher records a normal exit, passes its output through and names its pid', async (t) => {
  const r = await launched(t, ['/bin/sh', '-c', 'printf out; printf err >&2; exit 3']);
  assert.equal(r.status, 3);
  assert.deepEqual([r.rec.exitCode, r.rec.signal, r.rec.stdout, r.rec.stderr], [3, null, 'out', 'err']);
  assert.deepEqual([r.streams.stdout.text, r.streams.stderr.text], ['out', 'err']);
  assert.match(r.printed[0], new RegExp(`run ${r.rec.runId} launched as pid ${r.rec.pid}`));
});

test('[2267-d696ed] the launcher records a signal exit as 128 plus its number', async (t) => {
  const r = await launched(t, ['/bin/sh', '-c', 'kill -s TERM $$']);
  assert.equal(r.status, 128 + os.constants.signals.SIGTERM);
  assert.deepEqual([r.rec.exitCode, r.rec.signal], [r.status, 'SIGTERM']);
});

test('[2267-d696ed] a command that cannot start is recorded as 127 with its error, and no pid is printed', async (t) => {
  const r = await launched(t, [path.join(os.tmpdir(), `no-such-command-${randomUUID()}`)]);
  assert.equal(r.status, 127);
  assert.deepEqual([r.rec.exitCode, r.rec.pid], [127, null]);
  assert.match(r.rec.stderr, /ENOENT/);
  assert.deepEqual(r.printed, []);
});

test('[2267-d696ed] a closed reader (EPIPE) ends the pass-through, never the record', async (t) => {
  const epipe = Object.assign(new Error('write EPIPE'), { code: 'EPIPE' });
  const closeBoth = (s) => {
    s.stdout.emit('error', epipe);
    s.stderr.emit('error', epipe);
  };
  const r = await launched(t, ['/bin/sh', '-c', 'printf kept; printf also >&2'], { before: closeBoth });
  assert.equal(r.status, 0);
  assert.deepEqual([r.streams.stdout.text, r.streams.stderr.text], ['', '']);
  assert.deepEqual([r.rec.stdout, r.rec.stderr], ['kept', 'also']);
});

test('[2267-d696ed] the record replaces an earlier run\'s by rename, and waitFor reads it as the run\'s result', async (t) => {
  const r = await launched(t, ['/bin/sh', '-c', 'echo "== queue done"; exit 75'], { prior: JSON.stringify({ runId: 'earlier', pid: 1, exitCode: 0, stdout: '', stderr: '' }) });
  assert.deepEqual(fs.readdirSync(r.dir), ['completion.json']);
  assert.notEqual(r.rec.runId, 'earlier');
  const result = await waitFor({ kind: 'pid', pid: r.rec.pid, result: path.join(r.dir, 'completion.json'), runId: r.rec.runId }, OPTIONS);
  assert.equal(result.exit, 75, result.line);
  assert.ok(result.line.includes('== queue done'), result.line);
});

test('[2267-33b815] the CLI launcher keeps its exit codes: the run\'s status, 64 on a bad usage', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wait-for-2267-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const script = new URL('../../train/wait-for.mjs', import.meta.url).pathname;
  const run = (args) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', timeout: 30_000 });
  assert.equal(run(['--launch', path.join(dir, 'r.json'), '--', '/bin/sh', '-c', 'exit 5']).status, 5);
  assert.equal(run(['--launch', path.join(dir, 'r.json'), '--pid', '1']).status, EXIT.usage);
});
