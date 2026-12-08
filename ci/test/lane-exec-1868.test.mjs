import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { failingTests, laneFile, runSuite } from '../../train/lane-exec.mjs';

const failure = (name) => `✖ failing tests:\ntest at ${name}.test.mjs:1:1\n✖ ${name}\n  AssertionError: ${name}\n`;
const report = (dir, gates) => `   FAILED GATES ${gates}\n== report: ${pathToFileURL(dir).href}/report.html\n`;
const vitestFailure = ' FAIL  src/example.test.ts > saves a record\nAssertionError: expected false to be true\n ❯ src/example.test.ts:12:5\n';
const crashFailure = "Error [ERR_MODULE_NOT_FOUND]: Cannot find package 'vitest'\n";
const smokeFailure = "FAILED  settings import (exit 1: Error [ERR_MODULE_NOT_FOUND]: Cannot find package 'missing')\nsystem smoke: FAILED, 1 of 8 checks\n";
const copyFailure = 'copy integrity: FAILED, rational-trains/ differs from its record (1 files from source at abc): 1 changed, 0 added, 0 missing\n   changed rational-trains/lib/settings.mjs\n';

test('[1868-9883ee] each failed gate reads its own output file in local and cloud reports', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-1868-gates-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const gates = [['tests', 'vitest', vitestFailure], ['suite-crash', 'vitest', crashFailure], ['system-smoke', 'smoke', smokeFailure], ['copy-integrity', 'copy', copyFailure], ['product:qa', 'lane-qa', failure('qa')], ['reviewer', 'reviewer', failure('reviewer')], ['ci', 'ci', failure('ci')]];
  for (const [gate, file, output] of gates) {
    fs.writeFileSync(path.join(dir, `${file}.txt`), output);
    const expected = `== ${gate} lane\n${output.trimEnd()}`;
    assert.equal(failingTests(report(dir, gate)), expected);
    const asked = [];
    assert.equal(failingTests(`== report: https://storage.cloud.google.com/bucket/run/report.html\n   FAILED GATES ${gate}\n`, {
      cat: (url) => (asked.push(url), output),
    }), expected);
    assert.deepEqual(asked, [`gs://bucket/run/${file}.txt`]);
  }
});

test('[1868-9883ee] logs without a Node failure list hand off a bounded tail including the error', () => {
  for (const [gate, output] of [['tests', vitestFailure], ['suite-crash', crashFailure], ['system-smoke', smokeFailure], ['copy-integrity', copyFailure]]) {
    const log = `earlier output\n${'x'.repeat(5000)}\n${output}`;
    assert.equal(failingTests(report('/report', gate), { read: () => log }), `== ${gate} lane\n${log.slice(-3000).trimEnd()}`);
  }
});

test('[1868-c08911] the last report and last failed-gates line each win over earlier lines', () => {
  const lines = [
    '== report: gs://bucket/old/report.html',
    '   FAILED GATES reviewer',
    '== report: gs://bucket/current/report.html',
    '   FAILED GATES ci, product:qa',
    'suite ended',
  ];
  for (const log of [lines.join('\n'), [lines[1], lines[3], lines[0], lines[2], lines[4]].join('\n')]) {
    const asked = [];
    const text = failingTests(log, { cat: (url) => (asked.push(url), failure('current')) });
    assert.deepEqual(asked, ['gs://bucket/current/ci.txt', 'gs://bucket/current/lane-qa.txt']);
    assert.equal(text, ['ci', 'product:qa'].map((gate) => `== ${gate} lane\n${failure('current').trimEnd()}`).join('\n\n'));
  }
});

test('[1868-a1ac2a] every suite step removes a previous ride or executor-written log before running', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-1868-suite-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const log = laneFile(dir, 1, 'suite.log');
  fs.mkdirSync(path.dirname(log), { recursive: true });
  fs.writeFileSync(path.join(dir, 'ci.txt'), failure('current'));
  for (const [code, current] of [[1, report(dir, 'ci')], [1, 'suite crashed before writing a report\n'], [0, 'suite passed\n']]) {
    fs.writeFileSync(log, '== report: gs://bucket/stale/report.html\n   FAILED GATES reviewer\n');
    const result = await runSuite({ car: 1868, worktree: dir, env: {}, log }, {
      run: async (_cmd, _args, options) => {
        assert.equal(fs.existsSync(options.log), false, 'the log is removed before the suite starts');
        fs.appendFileSync(options.log, current);
        return { code, signal: null, error: null, seconds: 1 };
      },
    });
    assert.equal(result.ok, code === 0);
    assert.equal(result.tail, current);
    assert.equal(result.tests, current.includes('FAILED GATES') ? `== ci lane\n${failure('current').trimEnd()}` : '');
    assert.equal(fs.readFileSync(log, 'utf8'), current);
  }
});
