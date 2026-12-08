import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderCarSummary, renderHistory, nowLine, bar, duration, costDays, stageTimes, SUMMARY_MARK, HISTORY_MARK } from '../../quality/summary.mjs';
import { refreshTrainStatus } from '../../quality/refresh.mjs';

const H1 = 'b6b5a8193dd98cfac1d2cbf2af03ab5771371eb1';
const H2 = '8502b2825b3ccdaa40e4564a4aaa048e50bb8b22';
const M = '2967a34d31733acd8073d902688b76b99a635db2';
const EVENTS = [
  { event_id: '549:issue_opened:488', stage: 'issue_opened', ts: '2026-10-05T19:57:33.000Z', detail: '#488' },
  { event_id: '549:issue_opened:481', stage: 'issue_opened', ts: '2026-10-05T18:30:55.000Z', detail: '#481' },
  { event_id: '549:pr_opened', stage: 'pr_opened', ts: '2026-10-07T08:50:47.000Z' },
  { event_id: `549:review_start:sonnet:${H1}:t1`, stage: 'review_start', reviewer: 'sonnet', head: H1, ts: '2026-10-07T08:51:09.000Z' },
  { event_id: 'r1:tests_start', stage: 'tests_start', head: 'b6b5a819', ts: '2026-10-07T08:51:17.000Z' },
  { event_id: 'r1:tests_end', stage: 'tests_end', head: 'b6b5a819', ts: '2026-10-07T08:54:41.000Z', detail: 'PASSED' },
  { event_id: `549:review_landed:sonnet:${H1}:t1`, stage: 'review_landed', reviewer: 'sonnet', head: H1, ts: '2026-10-07T08:57:35.000Z', detail: 'PASS' },
  { event_id: `549:round_recorded:${H1}`, stage: 'round_recorded', head: H1, ts: '2026-10-07T09:09:16.000Z', detail: 'round 1' },
  { event_id: '549:merged', stage: 'merged', head: M, ts: '2026-10-07T09:30:06.000Z' },
  { event_id: '549:live:acme-app', stage: 'live', head: M, ts: '2026-10-07T09:32:08.000Z', detail: 'acme-app' },
  { event_id: '549:production_verified:0.1.207', stage: 'production_verified', ts: '2026-10-07T09:32:30.000Z', detail: '0.1.207' },
];
const CAR = { pr: 549, car_issue: 488, train_issue: 485, version: '0.1.207', state: 'MERGED', merge_commit: M, opened_at: '2026-10-07T08:50:47.000Z', merged_at: '2026-10-07T09:30:06.000Z' };
const REVIEWS = [
  { round: '1', head: H1, reviewer: 'sonnet', effort: 'xhigh', gate: 'PASS', kept: '3', verified_real: '3', verified_false: '0', seconds: '387', cost_usd: '1.23', late: false },
  { round: '1', head: H1, reviewer: 'gemini', gate: 'PASS', kept: '1', verified_real: '1', verified_false: '0', seconds: '370', cost_usd: null, late: false },
];
const FINDINGS = [{ round: '1', finding_id: 'S1', reviewer: 'sonnet', severity: 'P2', title: 'a crash | loses the flag', place: 'rational-trains/quality/testRuns.mjs:85', verdict: 'real', note: 'fixed' }];
const TESTS = [{ run_id: 'r1', commit: 'b6b5a819', started_at: '2026-10-07T08:51:06.000Z', verdict: 'PASSED', wall_seconds: '214', cost_usd: '0.2', report_url: 'https://storage.cloud.google.com/b/r1/report.html', log_url: null }];

test('the car summary: outcome, lead times, reviews, tests, cost and ride', () => {
  const body = renderCarSummary({ car: CAR, events: EVENTS, reviews: REVIEWS, findings: FINDINGS, tests: TESTS, rounds: [{ head: H1 }], updated: '2026-10-07T09:40:00.000Z' });
  assert.ok(body.startsWith(`${SUMMARY_MARK}\n### Car summary: [#488]`));
  assert.match(body, /PR #549\]\([^)]+\) · v0\.1\.207 · ✅ verified in production/);
  assert.match(body, /\*\*Lead times:\*\* issue → PR 1 d 13 h · PR → merged 39 min · merged → live 2 min · \*\*PR → live 41 min\*\*/);
  assert.match(body, /\*\*Reviews:\*\* 1 round · Sonnet 3 kept \/ 3 real \/ 0 false · Gemini 1 kept \/ 1 real \/ 0 false/);
  assert.match(body, /\*\*Tests in the cloud:\*\* 1 run, 1 passed/);
  assert.match(body, /\*\*total \$1\.43 \+ 1 unknown\*\*/);
  assert.match(body, /\*\*to pay \$0\.00\*\* \(real money/);
  const paid = renderCarSummary({ car: CAR, events: EVENTS, reviews: [...REVIEWS, { round: null, head: M, reviewer: 'codex', source: 'codex-train', billing: 'platform key', gate: 'PASS', kept: '0', cost_usd: '0.41' }], tests: TESTS, rounds: [{ head: H1 }] });
  assert.match(paid, /\*\*to pay \$0\.41\*\*/);
  assert.match(paid, /\| close-out \| `2967a34` \| Codex/);
  assert.match(paid, /\*\*Reviews:\*\* 1 round · Sonnet 3 kept \/ 3 real \/ 0 false · Gemini 1 kept \/ 1 real \/ 0 false · plus the train close-out by Codex/);
  assert.match(body, /\| 1 \| S1 \| Sonnet \| P2 \| `a crash loses the flag` \|/);
  assert.match(body, /```mermaid\ngantt/);
  assert.match(body, /section round 1 · b6b5a81/);
});

test('time spent sums finished spans, per kind', () => {
  const t = stageTimes(EVENTS);
  assert.deepEqual([...t.keys()].sort(), ['Sonnet', 'tests']);
  assert.equal(t.get('tests').seconds, 204);
  assert.equal(t.get('Sonnet').spans, 1);
  assert.equal(duration(37 * 3600 + 20 * 60), '1 d 13 h');
  assert.equal(duration(47 * 3600 + 45 * 60), '2 d 0 h');
});

const cars = (overrides) => [
  { issue: 486, pr: 544, state: 'MERGED', events: [{ stage: 'live', ts: '2026-10-07T06:58:59.000Z', detail: 'acme-app' }] },
  { issue: 487, pr: 545, state: 'OPEN', events: [], ...overrides },
  { issue: 488, pr: null, events: [] },
];
const NOW = '2026-10-07T09:40:00.000Z';

test('the Now line: what the running car is doing', () => {
  const running = cars({ events: [{ event_id: 'x:tests_start', stage: 'tests_start', ts: '2026-10-07T09:31:00.000Z' }, { event_id: `545:review_start:gemini:${H2}:e`, stage: 'review_start', reviewer: 'gemini', head: H2, ts: '2026-10-07T09:30:00.000Z' }] });
  assert.equal(nowLine(running, { now: NOW }), '**Now:** car 2, #487, PR #545: Gemini running for 10 min, tests running for 9 min.');
  const stuck = cars({ events: [{ event_id: 'x:tests_start', stage: 'tests_start', ts: '2026-10-07T08:30:00.000Z' }] });
  assert.match(nowLine(stuck, { now: NOW }), /tests running for 1 h 10 min \(no end recorded\)/);
  const idle = cars({ events: [{ event_id: '545:round_recorded:h', stage: 'round_recorded', ts: '2026-10-07T09:28:00.000Z', detail: 'round 1' }] });
  assert.equal(nowLine(idle, { now: NOW }), '**Now:** car 2, #487, PR #545: last, round 1 recorded 12 min ago.');
  assert.equal(nowLine(cars({ state: 'MERGED' }), { now: NOW }), '**Now:** car 2, #487, PR #545: merged, waiting for production.');
  assert.equal(nowLine(cars({ state: 'MERGED', events: [{ stage: 'live', ts: NOW, detail: 'acme-app' }] }), { now: NOW }), '**Now:** between cars. Next: car 3, #488, not started.');
  assert.equal(nowLine(cars({ state: 'MERGED', events: [{ stage: 'production_verified', ts: NOW }] }).slice(0, 2), { now: NOW }), '**Now:** done. All 2 cars have merged.');
});

test('the history: trains side by side, bars, and costs per day', () => {
  const body = renderHistory({
    trains: [
      { train_issue: '343', started_at: '2026-10-05T09:00:00.000Z', cars: '6', merged: '6', first_version: '0.1.187', last_version: '0.1.198', lead_time_hours: '17', median_pr_to_live_min: '5', rounds: '5', test_runs: '13', pass_rate: '0.923', findings_real: '3', findings_false: '0', review_cost_usd: '6', test_cost_usd: '2.7' },
      { train_issue: '485', started_at: '2026-10-06T23:46:00.000Z', cars: '9', merged: '9', first_version: '0.1.200', last_version: '0.1.209', lead_time_hours: '8.5', median_pr_to_live_min: '32', rounds: '14', test_runs: '27', pass_rate: '0.89', findings_real: '31', findings_false: '3', review_cost_usd: '22', test_cost_usd: '5.5', review_cost_unknown: '1' },
    ],
    titles: { 485: 'drawer, quality data' },
    costs: [
      { source: 'billing_export', day: '2026-10-07', item: 'Vertex AI', cost_usd: '20', credits_usd: '-25', net_usd: '0' },
      { source: 'billing_export', day: '2026-10-07', item: 'Cloud Build', cost_usd: '5', credits_usd: '0', net_usd: '0' },
      { source: 'review', day: '2026-10-07', item: 'Sonnet', cost_usd: '9' },
    ],
    updated: NOW,
  });
  assert.ok(body.startsWith(`${HISTORY_MARK}\n# Quality history`));
  const rows = body.split('\n').filter((l) => l.startsWith('| [#'));
  // Plain blocks, no code span and no shaded cells: GitHub's dark theme draws those as a grey box.
  assert.match(rows[0], /^\| \[#485\]\([^)]+\) drawer, quality data \| 9\/9 \| v0\.1\.200–v0\.1\.209 \| █████ 8\.5 h \| ██████████ 32 min \|/);
  assert.ok(!body.includes('░') && !/`█/.test(body));
  assert.match(rows[0], /\$27\.50 \+ 1 unknown \| \$0\.00 \| – \| – \|$/);
  assert.match(rows[1], /^\| \[#343\]/);
  assert.match(rows[1], /\| ██████████ 17\.0 h \|/);
  assert.deepEqual(costDays([{ source: 'billing_export', day: 'd', item: 'Vertex AI', cost_usd: '20', credits_usd: '-25', net_usd: '0' }]), [{ day: 'd', vertex: 20, build: 0, other: 0, credits: -25, net: 0 }]);
  assert.match(body, /\| 2026-10-07 \| \$20\.00 \| \$5\.00 \| \$0\.00 \| \$25\.00 \| \$0\.00 \|/);
  assert.equal(bar(5, 10), '█████');
  assert.equal(bar(50, 10), '██████████');
  assert.equal(bar(1, 0), '');
  assert.equal(bar(null, 10), '');
  assert.equal(bar('', 10), '');
  assert.equal(bar(0, 10), '');
});

test('the status refresh is detached and never throws', () => {
  const calls = [];
  const spawnImpl = (cmd, args, opts) => (calls.push([args.slice(1), opts.detached, opts.stdio]), { on() {}, unref() {} });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acme-refresh-'));
  assert.equal(refreshTrainStatus(549, { env: {}, spawnImpl, dir }), true);
  assert.deepEqual(calls[0].slice(1), [true, 'ignore']);
  assert.deepEqual(calls[0][0].slice(0, 4), ['--pr', '549', '--post', '--debounce']);
  assert.equal(refreshTrainStatus(null, { env: {}, spawnImpl, dir }), false);
  assert.equal(refreshTrainStatus(549, { env: { RT_QUALITY_OFF: '1' }, spawnImpl, dir }), false);
  assert.equal(refreshTrainStatus(549, { env: {}, spawnImpl: () => { throw new Error('ENOENT'); }, dir }), false);
  const file = path.join(dir, 'a-file');
  fs.writeFileSync(file, '');
  assert.equal(refreshTrainStatus(549, { env: {}, spawnImpl, dir: path.join(file, 'stamps') }), true);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('an untriaged close-out row shows dashes, not zeros', () => {
  const body = renderCarSummary({ car: { pr: 567, car_issue: 563, version: '0.1.216', state: 'MERGED' }, reviews: [{ source: 'codex-train', round: null, head: 'abcdef1234', reviewer: 'codex', gate: 'FAIL (1 critical finding)', kept: '3', verified_real: null, verified_false: null, seconds: '145', cost_usd: '0.528' }] });
  assert.match(body, /\| close-out \| `abcdef1` \| Codex \| `FAIL \(1 critical finding\)` \| 3 \/ – \/ – \|/);
});
