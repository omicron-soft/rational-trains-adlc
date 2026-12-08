import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildCar, findingsOf, noReviewNote, postedData, readyToDeploy, renderCar, renderTrain, saveEarlierRounds } from '../car-report.mjs';
import { GEMINI_LAST_ROUND, leftOut, NOT_RUN_BY_RULE } from '../lib/ladder.mjs';
import { reviewRunRows } from '../../quality/reviews.mjs';
import { renderCarSummary, roundsByRule } from '../../quality/summary.mjs';
import { renderStatus } from '../../quality/ride.mjs';

const H1 = '1'.repeat(40);
const H2 = '2'.repeat(40);
const H3 = '3'.repeat(40);
const tests = { commit: H2.slice(0, 7), run: '2026_x_2222222_ff', verdict: 'PASSED', tests: { passed: 10, total: 10 }, files: { failed: 0, total: 2 }, lint: { errors: 0, warnings: 0 }, seconds: 10, wallSeconds: 20, costUsd: 0.1, report: 'https://storage.cloud.google.com/x/report.html' };
const sonnetAt = (head, extra = {}) => ({ kind: 'claude-review', model: 'claude-sonnet-5-5', effort: 'high', head, gate: 'PASS (no findings)', kept: [], dropped: [], stray: [], changedRead: 1, readable: 1, seconds: 60, costUsd: 0.2, ...extra });
const geminiAt = (head, extra = {}) => ({ head, gate: 'PASS', kept: [{ severity: 'P2', title: 'a gemini one', where: 'b.js:2' }], dropped: [], stray: [], changedRead: 1, diffFiles: 1, seconds: 300, costUsd: 0.9, ...extra });
const ran = (extra = {}) => ({ ran: true, gate: 'PASS', kept: 0, real: 0, false: 0, design: 0, pending: 0, realCritical: 0, both: 0, seconds: 60, costUsd: 0.2, ...extra });
const round1 = { head: H1, sonnet: ran(), gemini: ran({ kept: 1, real: 1, seconds: 300, costUsd: 0.9 }) };
const BAD = /did not run|stale: reviewed|running \(not blocking\)|pending|missing|failed/;
const row = (body, name) => body.split('\n').find((l) => l.startsWith(`| ${name} |`));

test('a round 2 or 3 with no Gemini review reads "not run (round 1 only)"', () => {
  assert.equal(NOT_RUN_BY_RULE, 'not run (round 1 only)');
  assert.equal(GEMINI_LAST_ROUND, 1);
  for (const gemini of [geminiAt(H1), null]) {
    const sonnet = sonnetAt(H2);
    const body = renderCar({ pr: 774, head: H2, tests, sonnet, gemini, rows: findingsOf({ sonnet, gemini }), version: null, earlier: [round1] });
    assert.match(body, /### Car report: PR #774 · round 2 \/ 3 · `2222222`/);
    assert.equal(row(body, 'gate'), '| gate | ` PASS (no findings) ` | not run (round 1 only) |');
    assert.equal(row(body, 'changed files read'), '| changed files read | 1/1 (100%) | not run (round 1 only) |');
    assert.match(body, /_Gemini reviews round 1 only \(#774\): rounds 2 and 3 are Sonnet's alone, so nothing is missing here\._/);
    // Its counts are dashes, not zeros: a 0 would read as a review that found nothing.
    assert.equal(row(body, 'findings kept'), '| findings kept | 0 | – |');
    assert.equal(row(body, 'verified real'), '| verified real | **0** | – |');
    assert.equal(row(body, 'not verified yet'), '| not verified yet | 0 | – |');
    assert.equal(row(body, 'cost'), '| cost | $0.20 (subscription) | – |');
    assert.doesNotMatch(body.slice(body.indexOf('| | Sonnet'), body.indexOf('_Gemini reviews round 1 only')), BAD);
    assert.doesNotMatch(body, /a gemini one/);
    const data = postedData(body);
    assert.deepEqual([data.gemini.ran, data.gemini.kept, data.gemini.pending, data.gemini.costUsd], [false, 0, 0, null]);
    assert.equal(data.totals.gemini.rounds, 1, 'round 1 is the only round Gemini is counted in');
  }
  const third = renderCar({ pr: 774, head: H3, tests: { ...tests, commit: H3.slice(0, 7) }, sonnet: sonnetAt(H3), gemini: geminiAt(H1), rows: [], version: null, earlier: [round1, { head: H2, sonnet: ran(), gemini: { ran: false, stale: 'reviewed 1111111' } }] });
  assert.match(third, /round 3 \/ 3/);
  assert.equal(row(third, 'gate'), '| gate | ` PASS (no findings) ` | not run (round 1 only) |');
});

test('round 1 without Gemini reads as before', () => {
  const sonnet = sonnetAt(H2);
  const base = { pr: 774, head: H2, tests, sonnet, version: null, due: ['gemini'] };
  const none = renderCar({ ...base, gemini: null, rows: [] });
  assert.equal(row(none, 'gate'), '| gate | ` PASS (no findings) ` | did not run |');
  const stale = renderCar({ ...base, gemini: geminiAt(H1), rows: [] });
  assert.equal(row(stale, 'gate'), '| gate | ` PASS (no findings) ` | stale: reviewed 1111111 |');
  const running = renderCar({ ...base, gemini: null, rows: [], geminiRunning: true });
  assert.equal(row(running, 'gate'), '| gate | ` PASS (no findings) ` | running (not blocking) |');
  const again = renderCar({ ...base, gemini: null, rows: [], earlier: [{ head: H1, sonnet: ran({ gate: 'FAIL (exit 1)' }) }] });
  assert.match(again, /round 1 \/ 3/);
  assert.equal(row(again, 'gate'), '| gate | ` PASS (no findings) ` | did not run |');
  for (const body of [none, stale, running, again]) assert.doesNotMatch(body, /round 1 only/);
  assert.equal(leftOut('gemini', 1), false);
  assert.equal(leftOut('gemini', null), false, 'a commit with no place on the ladder leaves nobody out');
  assert.equal(leftOut('sonnet', 3), false);
  assert.equal(leftOut('gemini', 2), true);
});

test('a Gemini review made by choice in round 2 is shown as usual', () => {
  const sonnet = sonnetAt(H2);
  const out = renderCar({ pr: 774, head: H2, tests, sonnet, gemini: geminiAt(H1), rows: [], version: null, earlier: [round1], geminiRunning: true });
  assert.equal(row(out, 'gate'), '| gate | ` PASS (no findings) ` | running (not blocking) |');
  const gemini = geminiAt(H2);
  const landed = renderCar({ pr: 774, head: H2, tests, sonnet, gemini, rows: findingsOf({ sonnet, gemini }), version: null, earlier: [round1] });
  assert.equal(row(landed, 'gate'), '| gate | ` PASS (no findings) ` | ` PASS ` |');
  assert.match(landed, /a gemini one/);
  for (const body of [out, landed]) assert.doesNotMatch(body, /round 1 only/);
});

test('the earlier-rounds table names the rule for round 2, and only there', () => {
  const body = renderCar({ pr: 774, head: H3, tests: { ...tests, commit: H3.slice(0, 7) }, sonnet: sonnetAt(H3), gemini: null, rows: [], version: null, earlier: [round1, { head: H2, sonnet: ran(), gemini: { ran: false } }] });
  assert.match(body, /\| 1 \/ 3 at `1111111` \| 0 \/ 0 \/ 0 \| 1 \/ 1 \/ 0 \|/);
  assert.match(body, /\| 2 \/ 3 at `2222222` \| 0 \/ 0 \/ 0 \| not run \(round 1 only\) \|/);
  assert.match(body, /\| \*\*all 3 rounds\*\* \| 0 \/ \*\*0\*\* \/ 0 \| 1 \/ \*\*1\*\* \/ 0 \|/);
  const missed = renderCar({ pr: 774, head: H2, tests, sonnet: sonnetAt(H2), gemini: null, rows: [], version: null, earlier: [{ head: H1, sonnet: ran(), gemini: { ran: false } }] });
  assert.match(missed, /^\| round \| Sonnet kept \/ real \/ false \| time \(Sonnet\) \| cost \(Sonnet\) \|$/m, 'a Gemini that never reviewed the car has no column after round 1 (#2096)');
});

test('round 2 does not wait for Gemini, and a failed review there asks for Sonnet', () => {
  const fixed = { ...round1, findings: [{ id: 'S1', model: 'Sonnet', kind: 'kept', severity: 'P2', verdict: 'real' }] };
  const second = { head: H2, sonnet: ran(), gemini: { ran: false, stale: 'reviewed 1111111' }, findings: [] };
  assert.equal(readyToDeploy({ rounds: [fixed, second], testsPassed: true, head: H2 }), true);
  assert.equal(noReviewNote({ sonnet: ran({ gate: 'FAIL (exit 1)' }), gemini: { ran: false } }, 2), 'no review happened on this commit: run Sonnet again, once (the same round)');
  assert.equal(noReviewNote({ sonnet: ran({ gate: 'FAIL (exit 1)' }), gemini: ran({ gate: 'FAIL (exit 2)' }) }, 2), 'no review happened on this commit: run Sonnet again, once (the same round)');
  assert.equal(noReviewNote({ gemini: ran({ gate: 'FAIL (exit 2)' }) }, 3), 'no review happened on this commit: run Sonnet again, once (the same round)');
  assert.equal(noReviewNote({ sonnet: ran({ gate: 'FAIL (exit 1)' }), gemini: ran({ gate: 'FAIL (exit 2)' }) }, 1), 'no review happened on this commit: run Sonnet and Gemini again, once (the same round)');
  assert.equal(noReviewNote({ sonnet: { ran: false }, gemini: ran({ gate: 'FAIL (exit 2)' }) }, 1), 'no review happened on this commit: run Sonnet and Gemini again, once (the same round)');
  assert.equal(noReviewNote({ sonnet: ran({ gate: 'FAIL (exit 1)' }), gemini: ran({ gate: 'PASS' }) }, 1), 'no gating review happened on this commit (only Gemini reviewed it): run Sonnet again, once (the same round)');
});

test('round 2 from the caches: no Gemini running, no row in review_runs', () => {
  const view = { headRefName: 'feat/774-x', headRefOid: H2, title: 'x (#774)', commits: [{ oid: H1 }, { oid: H2 }] };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'car-report-774-'));
  const before = process.env.XDG_CACHE_HOME;
  process.env.XDG_CACHE_HOME = dir;
  try {
    const reviews = path.join(dir, 'rt-reviews');
    fs.mkdirSync(path.join(reviews, 'sonnet-774', 'pr-774'), { recursive: true });
    fs.writeFileSync(path.join(reviews, `sonnet-774-${H1}.json`), JSON.stringify(sonnetAt(H1, { gate: 'FAIL (1 critical finding)', kept: [{ severity: 'P2', title: 'the first one', where: 'a.js:1' }] })));
    fs.writeFileSync(path.join(reviews, 'sonnet-774', 'pr-774', 'result.json'), JSON.stringify(sonnetAt(H2)));
    fs.writeFileSync(path.join(reviews, 'gemini-774.json'), JSON.stringify(geminiAt(H1)));
    fs.writeFileSync(path.join(reviews, `gemini-774-${H1}.json`), JSON.stringify(geminiAt(H1)));
    fs.writeFileSync(path.join(reviews, 'gemini-774.start.json'), JSON.stringify({ execution: 'gemini-reviewer-abc', head: H1, started: '2026-10-11T00:00:00.000Z' }));
    assert.deepEqual(saveEarlierRounds({ pr: 774, view }), [H1]);
    const car = buildCar({ pr: 774, view });
    assert.equal(car.geminiRunning, false);
    assert.equal(car.rounds.length, 2);
    assert.deepEqual([car.rounds[0].gemini.ran, car.rounds[1].sonnet.ran, car.rounds[1].gemini.ran], [true, true, false]);
    assert.equal(row(car.body, 'gate'), '| gate | ` PASS (no findings) ` | not run (round 1 only) |');
    assert.equal(car.late.length, 0, "round 1's on-time Gemini review is not a late one");
    const rows = reviewRunRows({ pr: 774, rounds: car.rounds });
    assert.deepEqual(rows.map((r) => `${r.round} ${r.reviewer}`), ['1 sonnet', '1 gemini', '2 sonnet']);
  } finally {
    if (before === undefined) delete process.env.XDG_CACHE_HOME;
    else process.env.XDG_CACHE_HOME = before;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the car summary names the rule for a round 2 without Gemini', () => {
  const r = (round, head, reviewer, extra = {}) => ({ round: String(round), head, reviewer, gate: 'PASS', kept: '0', verified_real: '0', verified_false: '0', seconds: '60', cost_usd: '0.2', late: false, ...extra });
  const car = { pr: 774, car_issue: 774, state: 'OPEN' };
  const reviews = [r(1, H1, 'sonnet'), r(1, H1, 'gemini', { kept: '1', verified_real: '1' }), r(2, H2, 'sonnet')];
  const body = renderCarSummary({ car, reviews });
  assert.match(body, /\*\*Reviews:\*\* 2 rounds · Sonnet 0 kept \/ 0 real \/ 0 false · Gemini 1 kept \/ 1 real \/ 0 false/);
  const table = body.split('\n').filter((l) => /^\| \d /.test(l));
  assert.deepEqual(table.map((l) => l.split('|').slice(1, 5).map((c) => c.trim()).join(' ; ')), ['1 ; `1111111` ; Gemini ; `PASS`', '1 ; `1111111` ; Sonnet ; `PASS`', '2 ; `2222222` ; Gemini ; not run (round 1 only)', '2 ; `2222222` ; Sonnet ; `PASS`']);
  assert.deepEqual(roundsByRule(reviews), [{ round: 2, head: H2, reviewer: 'gemini' }]);
  assert.deepEqual(roundsByRule([r(1, H1, 'sonnet')]), []);
  assert.deepEqual(roundsByRule([r(1, H1, 'sonnet', { gate: 'FAIL (exit 1)' }), r(2, H2, 'sonnet')]), []);
  assert.deepEqual(roundsByRule([r(1, H1, 'sonnet', { gate: 'FAIL (exit 1)' }), r(2, H2, 'sonnet'), r(2, H2, 'gemini'), r(3, H3, 'sonnet')]), [{ round: 3, head: H3, reviewer: 'gemini' }]);
  assert.deepEqual(roundsByRule([...reviews, r(2, H2, 'gemini', { late: true })]), []);
  const closed = renderCarSummary({ car, reviews: [...reviews, { round: null, head: H3, reviewer: 'codex', source: 'codex-train', gate: 'PASS', kept: '0', cost_usd: '0.4' }] });
  assert.equal(closed.split('\n').filter((l) => l.includes('not run (round 1 only)')).length, 1);
});

test('the train status and the train report count Gemini once, with nothing pending', () => {
  const status = renderStatus({
    train: 780,
    repoUrl: 'https://github.com/o/r',
    cars: [{ issue: 774, title: 'Gemini in round 1 only', pr: 800, state: 'OPEN', events: [], tests: [], reviews: { sonnet: { kept: 1, real: 1, false: 0, rounds: 2, cost: 0.4 }, gemini: { kept: 1, real: 1, false: 0, rounds: 1, cost: 0.9 } } }],
    updated: '2026-10-11T00:00:00.000Z',
  });
  const line = status.split('\n').find((l) => l.startsWith('| 1 |'));
  assert.match(line, /\| 1 \/ 1 \/ 0 \| 1 \/ 1 \/ 0 \| 2 \|/);
  assert.doesNotMatch(line, BAD);
  const sonnet = sonnetAt(H2);
  const data = postedData(renderCar({ pr: 800, head: H2, tests, sonnet, gemini: geminiAt(H1), rows: findingsOf({ sonnet }), version: null, earlier: [round1] }));
  const train = renderTrain([data]);
  assert.match(train, /\| cars reviewed \| 1 \| 1 \|/);
  assert.match(train, /\| never verified \| 0 \| 0 \|/);
  assert.match(train, /\| verified real \| \*\*0\*\* \| \*\*1\*\* \|/);
});
