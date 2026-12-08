// #1327: the Gemini job died out of memory on PR #1326 and PR #1330 before it
// read a file. Gemini CLI read every `@param` and `@type` of the diff in the
// prompt as a file reference and globbed the checkout for each one; 927 of them
// filled its 1 GB heap in 25 s. Measured on #1326's prompt with the CLI 0.62 the
// job runs, at the job's heap: 28.7 s and 1.19 GB resident with the search on,
// 1.6 s and 261 MB with it off. These tests hold the setting that turns it off,
// and an out-of-memory death named as such in the gate.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { heapOutOfMemory } from '../lib/stream.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const REVIEW = path.join(here, '..', 'review.mjs');

// What V8 printed in a job's run, trimmed.
const OOM_STDERR = `Warning: 256-color support not detected. Using a terminal with at least 256-color support is recommended for a better visual experience.
<--- Last few GCs --->
[192:0x31416000]    24291 ms: Mark-Compact 999.1 (1040.7) -> 991.4 (1032.8) MB, pooled: 1 MB, 900.51 / 0.00 ms  (average mu = 0.061, current mu = 0.005) allocation failure; scavenge might not succeed
[192:0x31416000]    25277 ms: Mark-Compact 999.0 (1040.6) -> 991.5 (1032.8) MB, pooled: 1 MB, 981.37 / 0.00 ms  (average mu = 0.032, current mu = 0.005) allocation failure; scavenge might not succeed
<--- JS stacktrace --->
FATAL ERROR: Ineffective mark-compacts near heap limit Allocation failed - JavaScript heap out of memory
----- Native stack trace -----
${Array.from({ length: 17 }, (_, i) => ` ${i + 1}: 0x${(0xe46bbe + i).toString(16)} node::Frame${i}() [node]`).join('\n')}
`;

test("the job's Gemini settings turn the CLI's recursive @-file search off", () => {
  const settings = JSON.parse(fs.readFileSync(path.join(here, '..', 'gemini-settings.json'), 'utf8'));
  assert.equal(settings.context?.fileFiltering?.enableRecursiveFileSearch, false);
});

test('heapOutOfMemory reads V8 running out, and nothing else', () => {
  assert.deepEqual(heapOutOfMemory(OOM_STDERR), { heapMb: 1041 });
  assert.deepEqual(heapOutOfMemory('FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory'), { heapMb: null });
  assert.equal(heapOutOfMemory('ApiError: 429 RESOURCE_EXHAUSTED'), null);
  assert.equal(heapOutOfMemory(''), null);
  assert.equal(heapOutOfMemory(undefined), null);
});

const repo = () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'review-repo-'));
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { cwd, encoding: 'utf8' }).trim();
  git('init', '-q');
  fs.writeFileSync(path.join(cwd, 'a.js'), 'const rate = 1;\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'base');
  fs.writeFileSync(path.join(cwd, 'a.js'), '/** @param {number} r */\nconst rate = (r) => r;\n');
  git('commit', '-qam', 'head');
  return cwd;
};

test('a run whose heap ran out fails as out of memory, with the reason in its tail', () => {
  const cwd = repo();
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'fake-gemini-'));
  fs.writeFileSync(
    path.join(bin, 'gemini'),
    `#!/usr/bin/env node
if (process.argv.includes('--version')) { console.log('0.62.0'); process.exit(0); }
process.stdin.resume();
process.stdin.on('end', () => { require('fs').writeSync(2, ${JSON.stringify(OOM_STDERR)}); process.kill(process.pid, 'SIGABRT'); });
`,
    { mode: 0o755 },
  );
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'review-out-'));
  const r = spawnSync(process.execPath, [REVIEW, '--repo', cwd, '--base', 'HEAD~1', '--head', 'HEAD', '--out', out], {
    encoding: 'utf8',
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
  });
  const result = JSON.parse(r.stdout.trim().split('\n').pop());
  assert.equal(result.gate, "FAIL (out of memory: Gemini CLI's Node heap ran out at 1041 MB, killed by SIGABRT, no result event, empty answer)");
  // A killed run is not retried: the same prompt would die the same way.
  assert.equal(result.attempts, 1);
  assert.match(result.stderrTail, /FATAL ERROR: Ineffective mark-compacts near heap limit/);
  assert.doesNotMatch(result.stderrTail, /0x[0-9a-f]+ node::Frame/);
});
