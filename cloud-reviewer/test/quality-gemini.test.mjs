import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runRow, readRuns, syncGeminiRuns } from '../../quality/gemini-runs.mjs';
import { geminiDays, renderHistory } from '../../quality/summary.mjs';
import { updateHistory } from '../../quality/history.mjs';
import { keepVerdict, withEarlierRuns } from '../cloud-run.mjs';

const VERDICT = {
  kind: 'gemini-review',
  prLine: 'PR #570: v0.1.218.0 feat: Train Guard follows a train live (#569)',
  head: 'cc97ee2997f26aeebaa4ee7877e5448c5f3e7cd1',
  model: 'gemini-3.1-pro-preview',
  gate: 'FAIL (1 critical finding)',
  attempts: 1,
  tokens: { input: 235457, cached: 177937, output: 30836, total: 444230 },
  costUsd: 0.877,
  seconds: 287,
};

test('a logged verdict becomes a gemini_runs row', () => {
  const row = runRow({ execution: 'gemini-reviewer-5cblm', payload: VERDICT, finishedAt: '2026-10-07T15:57:40Z', recordedAt: '2026-10-07T16:00:00Z' });
  assert.deepEqual(row, {
    execution: 'gemini-reviewer-5cblm',
    recorded_at: '2026-10-07T16:00:00Z',
    source: 'cloud-logging',
    finished_at: '2026-10-07T15:57:40Z',
    pr: 570,
    head: VERDICT.head,
    model: 'gemini-3.1-pro-preview',
    gate: 'FAIL (1 critical finding)',
    attempts: 1,
    input_tokens: 235457,
    cached_tokens: 177937,
    output_tokens: 30836,
    cost_usd: 0.877,
    seconds: 287,
  });
  assert.equal(runRow({ execution: null, payload: VERDICT }), null);
  assert.equal(runRow({ execution: 'x', payload: { kind: 'gemini-review-comment' } }), null);
  assert.equal(runRow({ execution: 'r', payload: { kind: 'gemini-review', gate: 'FAIL (unverified Gemini CLI)', prLine: 'PR #1: x' } }).cost_usd, 0);
  assert.equal(runRow({ execution: 'u', payload: { ...VERDICT, costUsd: undefined } }).cost_usd, null);
  assert.equal(runRow({ execution: 'x', payload: VERDICT, source: 'cloud-run', recordedAt: '2026-10-07T16:00:00Z' }).finished_at, '2026-10-07T16:00:00Z');

  const calls = [];
  const run = (cmd, args) => {
    calls.push(args);
    return JSON.stringify([
      { timestamp: '2026-10-07T15:57:40Z', labels: { 'run.googleapis.com/execution_name': 'gemini-reviewer-5cblm' }, jsonPayload: VERDICT },
      { timestamp: '2026-10-07T15:57:41Z', labels: {}, jsonPayload: VERDICT },
    ]);
  };
  const rows = readRuns({ since: '2026-10-04T16:00:00.000Z', run });
  assert.equal(rows.length, 1);
  assert.match(calls[0][2], /jsonPayload\.kind="gemini-review" AND timestamp>="2026-10-04T16:00:00\.000Z"/);
});

test('the sync writes the runs, and never throws', async () => {
  const written = [];
  let since;
  const r = await syncGeminiRuns({ days: 3, now: new Date('2026-10-07T16:00:00Z'), readImpl: (o) => ((since = o.since), [{ row: { execution: 'a' }, version: null }, { row: { execution: 'b' }, version: null }]), recordImpl: async (t) => written.push(t) });
  assert.deepEqual(r, { ok: true, runs: 2 });
  assert.equal(since, '2026-10-04T16:00:00.000Z');
  assert.deepEqual(written, [{ gemini_runs: [{ execution: 'a' }, { execution: 'b' }] }]);
  const failed = await syncGeminiRuns({ readImpl: () => { throw new Error('PERMISSION_DENIED: logging.entries.list'); }, recordImpl: async () => assert.fail('nothing to write') });
  assert.equal(failed.ok, false);
  assert.match(failed.error, /PERMISSION_DENIED/);
  const refused = await syncGeminiRuns({ readImpl: () => [{ row: { execution: 'a' }, version: null }], recordImpl: async () => ({ ok: false, error: 'no such field: seconds' }) });
  assert.equal(refused.ok, false);
  assert.match(refused.error, /gemini_runs not written \(no such field: seconds\)/);
});

test('a re-run on the same commit adds to its cost', () => {
  const first = JSON.stringify({ execution: 'e1', head: 'H', costUsd: 0.301 });
  const second = JSON.stringify({ execution: 'e2', head: 'H', costUsd: 1.24 });
  const merged = JSON.parse(withEarlierRuns(second, JSON.parse(first)));
  assert.deepEqual(merged.earlierRuns, [{ execution: 'e1', costUsd: 0.301, costEffectiveUsd: 0.301 }]);
  assert.equal(merged.headCostEffectiveUsd, 1.541);
  assert.equal(merged.headCostUsd, 1.541);
  assert.equal(merged.costUsd, 1.24);
  const third = JSON.parse(withEarlierRuns(JSON.stringify({ execution: 'e3', head: 'H', costUsd: 0.5 }), merged));
  assert.deepEqual(third.earlierRuns.map((r) => r.execution), ['e1', 'e2']);
  assert.equal(third.headCostUsd, 2.041);
  assert.equal(withEarlierRuns(second, JSON.parse(second)), second);
  const rewaited = JSON.parse(withEarlierRuns(second, merged));
  assert.deepEqual(rewaited.earlierRuns, [{ execution: 'e1', costUsd: 0.301, costEffectiveUsd: 0.301 }]);
  assert.equal(rewaited.headCostUsd, 1.541);
  assert.equal(JSON.parse(withEarlierRuns(second, { execution: 'e0', costUsd: null })).headCostUsd, null);
  assert.equal(withEarlierRuns(second, null), second);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reviews-559-'));
  keepVerdict(507, 'e1', { head: 'H' }, first, dir);
  keepVerdict(507, 'e2', { head: 'H' }, second, dir);
  const kept = JSON.parse(fs.readFileSync(path.join(dir, 'gemini-507-H.json'), 'utf8'));
  assert.equal(kept.headCostUsd, 1.541);
  keepVerdict(507, 'e2', { head: 'H' }, second, dir);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'gemini-507-H.json'), 'utf8')).headCostUsd, 1.541);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'gemini-507.json'), 'utf8')).headCostUsd, 1.541);
  fs.rmSync(dir, { recursive: true, force: true });
});

// Made-up rows, never the first product's bill (#1972).
const RECONCILE = [
  { day: '2026-10-05', runs: '30', estimate_usd: '40', unknown_runs: '0', billed_usd: '80', final: true },
  { day: '2026-10-06', runs: '10', estimate_usd: '8', unknown_runs: '0', billed_usd: '8', final: false },
  { day: '2026-10-07', runs: '20', estimate_usd: '15', unknown_runs: '1', billed_usd: '10', final: 'false' },
  { day: '2026-10-04', runs: '0', estimate_usd: null, unknown_runs: '0', billed_usd: '0.25', final: true },
  { day: '2026-10-03', runs: '20', estimate_usd: '6', unknown_runs: '1', billed_usd: '7', final: true },
];

test('the reconciliation: a difference only for a final day', () => {
  const days = geminiDays(RECONCILE);
  assert.deepEqual(days.map((d) => [d.day, d.final, d.difference]), [
    ['2026-10-07', false, null],
    ['2026-10-06', false, null],
    ['2026-10-05', true, -50],
    ['2026-10-04', true, null],
    ['2026-10-03', true, null],
  ]);
  const body = renderHistory({ gemini: RECONCILE, updated: '2026-10-07T16:00:00Z' });
  assert.match(body, /## Gemini: our estimate against the bill \(USD\)/);
  assert.match(body, /\| 2026-10-07 \| 20 \| \$15\.00 \+ 1 unknown \| \$10\.00 \| not final \|/);
  assert.match(body, /\| 2026-10-05 \| 30 \| \$40\.00 \| \$80\.00 \| -50% \|/);
  assert.match(body, /\| 2026-10-04 \| 0 \| – \| \$0\.25 \| – \|/);
  assert.match(body, /\| 2026-10-03 \| 20 \| \$6\.00 \+ 1 unknown \| \$7\.00 \| incomplete \|/);
  assert.match(renderHistory({ gemini: RECONCILE, geminiSynced: false }), /\*\*The runs could not be synced from Cloud Logging at this refresh:\*\*/);
  assert.doesNotMatch(body, /could not be synced/);
});

test('a dry run of the history never syncs runs', async () => {
  const synced = [];
  const queryImpl = async () => [];
  const dry = await updateHistory({ token: 't', queryImpl, syncImpl: async (o) => synced.push(o) });
  assert.equal(dry.ok, true);
  assert.deepEqual(synced, []);
  assert.match(dry.body, /## Gemini: our estimate against the bill/);
});
