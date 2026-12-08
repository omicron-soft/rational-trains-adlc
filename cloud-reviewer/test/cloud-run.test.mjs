import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildBrief, executionLabel, verdictFrom } from '../cloud-run.mjs';

test('a PR brief reviews its pushed head from the merge base and comments on it', () => {
  assert.deepEqual(buildBrief({ pr: 471, title: 'car 2', head: 'h1', base: 'b1' }), { checkout: 'h1', base: 'b1', head: 'h1', prLine: 'PR #471: car 2', pr: 471, comment: true });
  assert.equal(buildBrief({ pr: 1, title: 't', head: 'h', base: 'b', focus: 'the gate' }).focus, 'the gate');
});

test('the console label carries no comma or tilde', () => {
  assert.equal(executionLabel(472, 'v0.1.179.0 feat: tests, linter ~ cloud'), 'PR 472 v0.1.179.0 feat: tests linter cloud');
  assert.ok(executionLabel(1, 'x'.repeat(500)).length <= 120);
});

test("the verdict is the execution's gemini-review line", () => {
  const entries = [{ jsonPayload: { kind: 'gemini-review-heartbeat' } }, { textPayload: 'x' }, { jsonPayload: { kind: 'gemini-review', gate: 'PASS' } }];
  assert.deepEqual(verdictFrom(entries), { kind: 'gemini-review', gate: 'PASS' });
  assert.equal(verdictFrom([{ jsonPayload: { kind: 'gemini-review-comment' } }]), null);
});

test('a late older verdict is kept by its commit, not as the current one; the marker ends', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const { keepVerdict, markEnded } = await import('../cloud-run.mjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reviews-'));
  fs.writeFileSync(path.join(dir, 'gemini-9.start.json'), JSON.stringify({ execution: 'e2', head: 'H2' }));
  keepVerdict(9, 'e2', { head: 'H2', gate: 'PASS' }, '{"head":"H2"}', dir);
  keepVerdict(9, 'e1', { head: 'H1', gate: 'FAIL' }, '{"head":"H1"}', dir);
  assert.equal(fs.readFileSync(path.join(dir, 'gemini-9.json'), 'utf8').trim(), '{"head":"H2"}');
  assert.equal(fs.readFileSync(path.join(dir, 'gemini-9-H1.json'), 'utf8').trim(), '{"head":"H1"}');
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'gemini-9.start.json'), 'utf8')).ended, 'verdict');
  fs.writeFileSync(path.join(dir, 'gemini-9.start.json'), JSON.stringify({ execution: 'e3', head: 'H3' }));
  markEnded(9, 'e3', 'no verdict', dir);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'gemini-9.start.json'), 'utf8')).ended, 'no verdict');
});
