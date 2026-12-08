import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

import { releaseCar } from '../../train/release-queue.mjs';
import { recordStop, stopStep } from '../../train/queue-stop.mjs';

const QUEUE = fileURLToPath(new URL('../../train/release-queue.mjs', import.meta.url));

// protects: #956 G13 a step of the queue whose stop is counted as other in telemetry, its closed word missing
test('#956 every step the queue names maps to a closed word', () => {
  const text = fs.readFileSync(QUEUE, 'utf8');
  const named = [...text.matchAll(/\bstep\((?:`([^`]+)`|'([^']+)'|"([^"]+)")/g)].map((m) => m[1] ?? m[2] ?? m[3]);
  const steps = named.flatMap((n) => (n.includes('${localTests') ? ['tests', 'cloud tests'].map((w) => n.replace(/^\$\{[^}]+\}/, w)) : [n.replace('${target}', 'train/0.7.26')]));
  assert.ok(steps.length >= 13, steps.join('\n'));
  assert.deepEqual(steps.filter((s) => stopStep(s) === 'other'), []);
  assert.deepEqual([stopStep('start'), stopStep(undefined), stopStep('MARKER words')], ['start', 'other', 'other']);
});

// protects: #956 G13 a stop's message reaching the journal, or a failed write turning into the queue's error
test("#956 recordStop writes one queue_stopped event, the step's word as its detail; a write that throws changes nothing", async () => {
  const now = Date.parse('2026-11-12T10:00:00Z');
  const written = [];
  const error = Object.assign(new Error('cloud tests on the tree being merged: MARKER-MESSAGE'), { step: 'cloud tests on the tree being merged' });
  const row = await recordStop({ pr: 1040, error, now, recordImpl: async (t) => written.push(t) });
  assert.deepEqual(written, [{ car_events: [row] }]);
  assert.deepEqual([row.event_id, row.stage, row.pr, row.detail, row.source, row.ts], ['1040:queue_stopped:2026-11-12T10:00:00.000Z', 'queue_stopped', 1040, 'tests', 'release-queue', '2026-11-12T10:00:00.000Z']);
  assert.doesNotMatch(JSON.stringify(row), /MARKER/);
  const failed = await recordStop({ pr: 1040, error: new Error('x'), now, recordImpl: async () => Promise.reject(new Error('the journal did not answer')) });
  assert.equal(failed.detail, 'other');
});

// protects: #1051 a settings error while building the stop's row replacing the queue's own error and its merged status
test('#1051 recordStop whose row cannot be built (an invalid RT_PRODUCTION_URL) resolves to null and says so, never throws', () => {
  const script = `import { recordStop } from ${JSON.stringify(new URL('../../train/queue-stop.mjs', import.meta.url).href)};
const error = Object.assign(new Error('merged, then the preview failed'), { merged: true, step: "the train branch's preview serves the merge" });
process.stdout.write(JSON.stringify(await recordStop({ pr: 1051, error, recordImpl: async () => {} })));`;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8', env: { ...process.env, RT_GCP_PROJECT: 'none', RT_PRODUCTION_URL: 'https://example.com' } });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, 'null');
  assert.match(r.stderr, /^release-queue: the stop was not recorded \(.*RT_PRODUCTION_URL/m);
});

// protects: #956 G13 a queue that stops and leaves no fact of it, or a dry run that writes one
test('#956 releaseCar records its stop at its step, then throws the same error; a dry run records nothing', async () => {
  const sh = (cmd, args) => (cmd === 'git' && args.includes('MERGE_HEAD') ? 'abc1234\n' : '');
  for (const dryRun of [false, true]) {
    const written = [];
    const error = await releaseCar({ pr: 9, dryRun, sh, log: () => {}, recordImpl: async (t) => written.push(t) }).catch((e) => e);
    assert.equal(error?.step, 'start', String(error));
    assert.match(error.message, /a merge is in progress/);
    assert.deepEqual(written.map((t) => t.car_events.map((e) => [e.stage, e.pr, e.detail])), dryRun ? [] : [[['queue_stopped', 9, 'start']]]);
  }
});
