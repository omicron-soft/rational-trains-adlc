// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { failingBlock, failingTests } from '../../train/lane-exec.mjs';
import { promptText } from '../../lib/prompts.mjs';

const LANE = ['✔ a test that passed (1ms)', '✖ failing tests:', '', 'test at cloud-reviewer/test/setup-proof.test.mjs:137:1', '✖ #207 the filed train from the real template lints clean (21ms)', '  AssertionError [ERR_ASSERTION]: <n>', '    actual: false,'].join('\n');
const LOG = ['== FAILED: tests 4770/4907 passed, 1 failed', '   FAILED GATES reviewer', '== report: https://storage.cloud.google.com/bucket-x/2026-11-29T14-34-01Z_run/report.html'].join('\n');

// protects: [1851-4ad4f8] a next turn told only "1 fail" and a report it cannot open, which blocks a car its executor could mend
test('[1851-4ad4f8] a failed suite names its failing tests and errors, read from the failed lanes\' logs in the report', () => {
  const asked = [];
  const text = failingTests(LOG, { cat: (url) => (asked.push(url), LANE) });
  assert.deepEqual(asked, ['gs://bucket-x/2026-11-29T14-34-01Z_run/reviewer.txt']);
  assert.match(text, /^== reviewer lane\n✖ failing tests:/);
  assert.match(text, /setup-proof\.test\.mjs:137/);
  assert.match(text, /AssertionError/);
  assert.doesNotMatch(text, /a test that passed/);
});

// protects: [1851-d02241] a local run's report, or a lane log that cannot be read, losing the whole failed input
test('[1851-d02241] a local report is read from disk, an unreadable lane says so, and a log with no report or failed gate gives nothing', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-1851-'));
  fs.writeFileSync(path.join(dir, 'ci.txt'), LANE);
  fs.writeFileSync(path.join(dir, 'lane-qa.txt'), LANE);
  const local = failingTests(['   FAILED GATES ci, reviewer, product:qa', `== report: ${pathToFileURL(dir).href}/report.html`].join('\n'), { cat: () => { throw new Error('no cloud'); } });
  assert.match(local, /== product:qa lane\n✖ failing tests:/);
  assert.match(local, /== ci lane\n✖ failing tests:/);
  assert.match(local, /== reviewer lane: its log could not be read/);
  assert.equal(failingTests('== PASSED: tests 10/10'), '');
  assert.equal(failingTests('   FAILED GATES static'.concat('\n'), { cat: () => LANE }), '');
  assert.equal(failingBlock('x'.repeat(10)), '');
  assert.equal(failingBlock(`✖ failing tests:${'y'.repeat(5000)}`).length, 3000);
  fs.rmSync(dir, { recursive: true, force: true });
});

// protects: [1851-46613c] an executor that never looks at the failing tests it is handed
test('[1851-46613c] the prompt tells the executor that failed.tests lists the failing tests and their errors', () => {
  assert.match(promptText('lane/exec'), /tests, the failing tests with their errors as the failed lanes' logs list them, start there/);
});
