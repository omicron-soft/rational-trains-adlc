// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { reviewRunRows, findingRows, eventRow, reviewEvent, syncRows, idParts, versionOf, STAGES } from '../../quality/reviews.mjs';
import { namedIssue, fetchCar } from '../../quality/sync.mjs';
import { record, recordLate, ID_OF } from '../../quality/record.mjs';
import { syncPr } from '../../quality/sync.mjs';
import { backfillCar, totalsMismatch, findingsMismatch, recoverRound } from '../../quality/backfill-reviews.mjs';
import { testsEndEvent } from '../../quality/write-test-run.mjs';
import { bundleOf, carries } from '../../quality/prod-verify.mjs';
import { buildCar, postedData, minutes, recordCar, findingsOf, applyVerdicts, refreshRounds, fillRounds } from '../car-report.mjs';
import { geminiEvent } from '../cloud-run.mjs';
import { readClaudeEvents } from '../claude-pr.mjs';
import { ownProvenance, provenanceOf } from '../../lib/provenance.mjs';
import { modelStats } from '../lib/report-findings.mjs';
import { OLD_PRODUCTION } from '../../lib/product.mjs';

const H1 = '607ad44900e75b7e35804647d43081d3ec6bdc76';
const H2 = '3b47b1ec5d4b404c05228be16d962cf29a0115b7';
const AT = '2026-10-07T09:00:00.000Z';
// A secret-shaped token and an encoded-looking run: what scrubPosted exists to keep out.
const TOKEN = `ghp_${'A1b2C3d4'.repeat(5)}`;
const BLOB = 'QmFzZTY0IGRhdGEgdGhhdCBsb29rcyBlbmNvZGVkIDEyMzQ1Ng';

const stats = (o = {}) => ({ ran: true, stale: null, model: null, effort: null, gate: 'PASS', kept: 0, real: 0, false: 0, design: 0, unchecked: 0, pending: 0, realCritical: 0, dropped: 0, uncheckable: 0, both: 0, changedRead: 5, changedFiles: 5, seconds: 60, costUsd: 0.1, tokens: null, refusedTools: [], ...o });
const ROUNDS = [
  { head: H1, codex: stats({ kept: 2, real: 2, both: 2, seconds: 150, costUsd: 0.355, tokens: { input: 591300, cached: 529492, output: 9452 } }), gemini: stats({ model: 'gemini-3.1-pro-preview', kept: 3, real: 3, both: 2, seconds: 300, costUsd: 0.542, late: true }), codexPlaces: [] },
  { head: H2, sonnet: stats({ model: 'claude-sonnet-5-5', effort: 'high', kept: 1, real: 1, seconds: 64, costUsd: 0.224 }), gemini: { ran: false, stale: 'reviewed 607ad44' } },
];

const strings = (rows) => rows.flatMap((r) => Object.values(r).flatMap((v) => (Array.isArray(v) ? v : [v])).filter((v) => typeof v === 'string'));

test('review_runs: one row per reviewer that ran, per round', () => {
  const rows = reviewRunRows({ pr: 478, rounds: ROUNDS, recordedAt: AT });
  assert.deepEqual(rows.map((r) => [r.round, r.reviewer, r.head.slice(0, 7)]), [[1, 'codex', '607ad44'], [1, 'gemini', '607ad44'], [2, 'sonnet', '3b47b1e']]);
  const [codex, gemini, sonnet] = rows;
  assert.deepEqual([codex.kept, codex.verified_real, codex.same_place, codex.cost_usd, codex.billing, codex.tokens_input, codex.tokens_cached, codex.tokens_output], [2, 2, 2, '0.355', 'platform key', 591300, 529492, 9452]);
  assert.equal(gemini.late, true);
  assert.equal(gemini.billing, 'credits');
  assert.deepEqual([sonnet.model, sonnet.effort, sonnet.billing, sonnet.late, sonnet.source], ['claude-sonnet-5-5', 'high', 'subscription', false, 'car-report']);
  assert.deepEqual(reviewRunRows({ pr: 1, rounds: [{ head: 'not-a-commit', sonnet: stats() }] }), []);
});

test('the backfill checks each car against the totals posted on its PR', () => {
  const rows = reviewRunRows({ pr: 478, rounds: ROUNDS, recordedAt: AT });
  const posted = { totals: { sonnet: { rounds: 1, kept: 1, real: 1, false: 0, seconds: 64, costUsd: 0.224 }, codex: { rounds: 1, kept: 2, real: 2, false: 0, seconds: 150, costUsd: 0.355 }, gemini: { rounds: 1, kept: 3, real: 3, false: 0, seconds: 300, costUsd: 0.542 } } };
  assert.deepEqual(totalsMismatch(rows, posted), []);
  const drifted = { totals: { ...posted.totals, gemini: { ...posted.totals.gemini, real: 2 } } };
  assert.deepEqual(totalsMismatch(rows, drifted), ['gemini real: rows 3, posted 2']);
  assert.deepEqual(totalsMismatch(reviewRunRows({ pr: 2, rounds: [ROUNDS[1]] }), { sonnet: { ran: true, kept: 1, real: 1, false: 0, seconds: 64, costUsd: 0.224 } }), []);
});

test('findings: each round its own, verdicts carried in before the store loses them', () => {
  const r1 = { head: H1, sonnet: stats({ kept: 1 }), findings: [{ id: 'S1', model: 'Sonnet', kind: 'kept', severity: 'P1', title: 'a crash loses the flag', where: 'rational-trains/quality/testRuns.mjs:85', verdict: 'pending', note: '', also: ['G1'] }] };
  const store = { S1: { verdict: 'real', note: 'fixed in 3b47b1e', title: 'a crash loses the flag', where: 'rational-trains/quality/testRuns.mjs:85', head: H1 } };
  assert.equal(refreshRounds([r1], store), true);
  assert.deepEqual([r1.findings[0].verdict, r1.findings[0].note], ['real', 'fixed in 3b47b1e']);
  assert.equal(refreshRounds([r1], store), false);
  const rows = findingsOf({ sonnet: { head: H2, kept: [{ severity: 'P2', title: 'another', where: 'b.mjs:3' }], dropped: [], stray: [] } });
  const after = applyVerdicts(rows, store);
  assert.equal(after.S1, undefined);
  const r2 = { head: H2, sonnet: stats({ kept: 1 }), findings: rows.map(({ id, model, kind, severity, title, where, verdict, note, also }) => ({ id, model, kind, severity, title, where, verdict, note, also })) };
  const late = [{ id: 'R1G1', model: 'Gemini', kind: 'kept', severity: 'P3', title: 'nit', where: 'a.mjs:9', head: H1, verdict: 'false', note: '', also: ['R1S1'] }];
  const orphan = [{ id: 'G2', model: 'Gemini', kind: 'kept', severity: 'P2', title: 'x', where: 'c.mjs:1', head: 'f'.repeat(40), verdict: 'pending', note: '', also: [] }];
  const out = findingRows({ pr: 478, rounds: [r1, r2], late: [...late, ...orphan], recordedAt: AT });
  assert.deepEqual(out.map((f) => [f.finding_id, f.round, f.reviewer, f.severity, f.verdict]), [
    ['S1', 1, 'sonnet', 'P1', 'real'],
    ['S1', 2, 'sonnet', 'P2', 'pending'],
    ['R1G1', 1, 'gemini', 'P3', 'false'],
  ]);
  assert.deepEqual(out[0].overlap_ids, ['G1']);
  assert.deepEqual(out[2].overlap_ids, ['S1']);
  assert.equal(out[0].place, 'rational-trains/quality/testRuns.mjs:85');
  assert.deepEqual([idParts('R1G2'), idParts('SD1'), idParts('GS3'), idParts('X1')], [{ reviewer: 'gemini', kind: 'kept' }, { reviewer: 'sonnet', kind: 'dropped' }, { reviewer: 'gemini', kind: 'stray' }, null]);
});

test('a round saved before #488 is filled from its own head, on-time reviewers only', () => {
  const rows = findingsOf({
    sonnet: { head: H1, kept: [{ severity: 'P2', title: 's', where: 'a.mjs:10' }], dropped: [], stray: [] },
    gemini: { head: H2, kept: [{ severity: 'P2', title: 'g', where: 'a.mjs:12' }], dropped: [], stray: [] },
  });
  assert.deepEqual(rows.find((r) => r.id === 'S1').also, ['G1']);
  const r1 = { head: H1, sonnet: stats(), gemini: stats({ late: true }) };
  const r2 = { head: H2, gemini: stats({ late: true }) };
  assert.equal(fillRounds([r1, r2], rows), true);
  assert.deepEqual(r1.findings.map((f) => [f.id, f.also]), [['S1', []]]);
  assert.equal(r2.findings, undefined);
});

test('the backfill recovers a legacy round, and checks findings against the posted totals', () => {
  const round = { head: H1, sonnet: stats(), gemini: stats(), codex: stats({ late: true }) };
  const store = {
    S2: { verdict: 'real', note: '', title: 'from the store', where: 'a.mjs:1', head: H1 },
    C1: { verdict: 'real', note: '', title: 'late codex?', where: 'a.mjs:2', head: H1 },
    R1G1: { verdict: 'false', note: '', title: 'late row', where: 'a.mjs:3', head: H1 },
    S9: { verdict: 'false', note: '', title: 'other head', where: 'a.mjs:4', head: H2 },
  };
  const gemini = { head: H1, kept: [{ severity: 'P3', title: 'g', where: 'b.mjs:1' }], dropped: [], stray: [] };
  const found = recoverRound(round, { geminiAtHead: gemini, store });
  assert.deepEqual(found.map((f) => [f.id, f.model, f.severity, f.verdict]), [['G1', 'Gemini', 'P3', 'pending'], ['S2', 'Sonnet', null, 'real']]);
  const rows = findingRows({ pr: 1, rounds: [{ ...round, findings: found }] });
  const posted = { totals: { sonnet: { kept: 1, real: 1, false: 0 }, gemini: { kept: 1, real: 0, false: 0 }, codex: { kept: 0, real: 0, false: 0 } } };
  assert.deepEqual(findingsMismatch(rows, posted), []);
  assert.deepEqual(findingsMismatch(rows, { totals: { ...posted.totals, sonnet: { kept: 2, real: 2, false: 0 } } }), ['sonnet kept findings: rows 1, posted 2', 'sonnet real findings: rows 1, posted 2']);
});

// protects: [1819-acd171] a backfill writing review rows newer than the findings it could not rebuild, which hides them (#1731)
test('[1819-acd171] a car whose findings do not add up is not written at all and the run lists it; a whole one is written', async () => {
  const s1 = { id: 'S1', model: 'Sonnet', kind: 'kept', severity: 'P1', title: 'a crash loses the flag', where: 'a.mjs:1', verdict: 'real', note: '', also: [] };
  const carOf = (findings) => ({ rounds: [{ head: H1, sonnet: stats({ kept: 1, real: 1 }), findings }], store: {}, lateRows: [] });
  const posted = { totals: { sonnet: { rounds: 1, kept: 1, real: 1, false: 0, seconds: 60, costUsd: 0.1 } } };
  const quiet = { head: H1, gemini: () => null, log: () => {} };
  const never = async () => assert.fail('nothing is written');
  const why = await backfillCar(478, carOf([]), posted, { ...quiet, record: never });
  assert.equal(why, "its findings do not add up (an earlier round's are gone), so none of its rows is written: sonnet kept findings: rows 0, posted 1; sonnet real findings: rows 0, posted 1");
  assert.equal(await backfillCar(478, carOf([s1]), posted, { ...quiet, dryRun: true, record: never }), null, 'a dry run writes nothing');
  const wrote = [];
  const record = async (pr, car, o) => (wrote.push([pr, o.source, car.rounds[0].findings.length]), { written: { ok: true }, synced: { ok: true } });
  assert.equal(await backfillCar(478, carOf([s1]), posted, { ...quiet, record }), null);
  assert.deepEqual(wrote, [[478, 'backfill', 1]]);
});

test('scrubPosted on every free-text string, and structural fields checked by shape', () => {
  const dirty = `see ${TOKEN} and ${BLOB}`;
  const rounds = [{ head: H1, sonnet: stats({ model: dirty, effort: dirty, gate: `FAIL (${dirty})` }) }];
  const rows = [{ id: 'S1', model: 'Sonnet', kind: 'kept', severity: 'P1', title: dirty, where: `${dirty}:3`, head: H1, also: [], verdict: 'real', note: dirty }];
  const node = { number: 9, title: `v0.1.9.0 ${dirty}`, state: 'OPEN', url: 'https://github.com/o/r/pull/9', createdAt: AT, headRefName: `feat/${dirty}`, headRefOid: H1, mergeCommit: null, closingIssuesReferences: { nodes: [] }, commits: { nodes: [] } };
  const written = [
    ...reviewRunRows({ pr: 9, rounds }),
    ...findingRows({ pr: 9, rounds: [{ ...rounds[0], findings: rows }], late: [{ ...rows[0], id: 'R1G1', model: 'Gemini' }] }),
    eventRow({ id: '9:x', stage: 'tests_end', ts: AT, pr: 9, branch: dirty, head: H1, detail: dirty, link: `https://evil.example/${TOKEN}`, source: 'test' }),
    ...Object.values(syncRows(node, [])).flat(),
  ];
  for (const s of strings(written)) {
    assert.ok(!s.includes(TOKEN), `a token was written: ${s}`);
    assert.ok(!s.includes(BLOB), `an encoded run was written: ${s}`);
  }
  assert.ok(strings(written).some((s) => s.includes('[redacted]')));
  assert.equal(written[0].head, H1);
  assert.equal(written.find((r) => r.event_id === '9:x').link, null);
});

test('events: a known stage and a time, or no row; a review pairs by its tag', () => {
  assert.equal(eventRow({ id: 'x', stage: 'deployed', ts: AT, source: 't' }), null);
  assert.equal(eventRow({ id: 'x', stage: 'merged', ts: 'not a date', source: 't' }), null);
  assert.equal(eventRow({ id: '', stage: 'merged', ts: AT, source: 't' }), null);
  const start = reviewEvent({ stage: 'review_start', pr: 548, reviewer: 'sonnet', head: H1, tag: AT, ts: AT, source: 'claude-pr' });
  const landed = reviewEvent({ stage: 'review_landed', pr: 548, reviewer: 'sonnet', head: H1, tag: AT, ts: AT, detail: 'PASS', source: 'claude-pr' });
  assert.equal(start.event_id.replace('review_start', 'X'), landed.event_id.replace('review_landed', 'X'));
  const g = geminiEvent({ stage: 'review_start', pr: 548, head: H1, execution: 'gemini-reviewer-abc12', ts: AT });
  assert.equal(g.event_id, `548:review_start:gemini:${H1}:gemini-reviewer-abc12`);
  assert.match(g.link, /^https:\/\/console\.cloud\.google\.com\/run\/jobs\/executions\/details\/europe-central2\/gemini-reviewer-abc12/);
  assert.equal(geminiEvent({ stage: 'review_start', pr: null, head: H1, execution: 'e' }), null);
  assert.ok(STAGES.includes('production_verified'));
});

const PR545 = {
  number: 545,
  title: 'v0.1.206.0 feat: quality data 2/6, coverage in builds of their own (#487)',
  state: 'MERGED',
  url: 'https://github.com/example-owner/example-repo/pull/545',
  createdAt: '2026-10-07T07:16:14Z',
  mergedAt: '2026-10-07T08:30:08Z',
  headRefName: 'feat/487-coverage',
  headRefOid: '54b22e58d9bd785ae5d3508be0da8e5009e04133',
  mergeCommit: { oid: '9fb2d496670f6e5d4da17ae041aa89dceca57713' },
  closingIssuesReferences: { nodes: [{ number: 487, url: 'https://github.com/example-owner/example-repo/issues/487', createdAt: '2026-10-05T19:57:31Z', parent: { number: 485 } }] },
  commits: {
    nodes: [
      { commit: { oid: '0000000aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', committedDate: '2026-10-07T07:01:00Z' } },
      { commit: { oid: '71172f9cbbe6d0b939909a7d25ca455e943e9314', committedDate: '2026-10-07T07:57:11Z' } },
      { commit: { oid: 'cfbd825ea6878b54cbe229c079c2c34c1d5ede78', committedDate: '2026-10-07T08:04:34Z' } },
    ],
  },
};
const CHECKS = [
  { name: `Cloudflare Pages: ${OLD_PRODUCTION.project}`, status: 'completed', conclusion: 'success', completed_at: '2026-10-07T08:32:11Z', app: { slug: 'cloudflare-workers-and-pages' }, details_url: `https://dash.cloudflare.com/?to=/0123456789abcdef0123456789abcdef/pages/view/${OLD_PRODUCTION.project}/2e447abc` },
  { name: 'Cloudflare Pages: example-org-github-io', status: 'completed', conclusion: 'failure', completed_at: '2026-10-07T08:30:51Z', app: { slug: 'cloudflare-workers-and-pages' }, details_url: 'https://dash.cloudflare.com/x' },
  { name: 'some other check', status: 'completed', conclusion: 'success', completed_at: '2026-10-07T08:31:00Z', app: { slug: 'github-actions' }, details_url: 'https://github.com/x' },
];

test('sync: the car row and its GitHub events from recorded JSON', () => {
  const { car, events } = syncRows(PR545, CHECKS, { recordedAt: AT });
  assert.deepEqual([car.pr, car.car_issue, car.train_issue, car.version, car.state, car.branch, car.merge_commit.slice(0, 7), car.opened_at, car.merged_at], [545, 487, 485, '0.1.206', 'MERGED', 'feat/487-coverage', '9fb2d49', '2026-10-07T07:16:14.000Z', '2026-10-07T08:30:08.000Z']);
  assert.deepEqual(events.map((e) => [e.stage, e.ts.slice(11, 19), e.detail]), [
    ['issue_opened', '19:57:31', '#487'],
    ['pr_opened', '07:16:14', null],
    ['fix_pushed', '07:57:11', null],
    ['fix_pushed', '08:04:34', null],
    ['merged', '08:30:08', null],
    ['live', '08:32:11', OLD_PRODUCTION.project],
  ]);
  assert.ok(events.every((e) => e.pr === 545 && e.source === 'sync'));
  const two = syncRows({ ...PR545, closingIssuesReferences: { nodes: [{ number: 481, url: 'https://github.com/o/r/issues/481', createdAt: '2026-10-05T18:30:55Z', parent: null }, PR545.closingIssuesReferences.nodes[0]] } }, CHECKS);
  assert.deepEqual([two.car.car_issue, two.car.train_issue, two.events[0].detail], [487, 485, '#487']);
  const sibling = { number: 486, url: 'https://github.com/o/r/issues/486', createdAt: '2026-10-05T19:57:30Z', parent: { number: 485 } };
  const both = syncRows({ ...PR545, closingIssuesReferences: { nodes: [sibling, PR545.closingIssuesReferences.nodes[0]] } }, CHECKS);
  assert.equal(both.car.car_issue, 487);
  const intoTrain = syncRows({ ...PR545, baseRefName: 'train/0.5.1' }, CHECKS);
  assert.deepEqual(intoTrain.events.filter((e) => e.stage === 'live'), []);
  assert.equal(syncRows({ ...PR545, baseRefName: 'main' }, CHECKS).events.filter((e) => e.stage === 'live').length, 1);
  const open = syncRows({ ...PR545, state: 'OPEN', mergedAt: null, mergeCommit: null }, CHECKS);
  assert.deepEqual(open.events.map((e) => e.stage), ['issue_opened', 'pr_opened', 'fix_pushed', 'fix_pushed']);
  assert.equal(versionOf('fix: no version'), null);
});

test('sync: a PR that closes nothing is the car of the issue its branch or title names', () => {
  const none = { ...PR545, closingIssuesReferences: { nodes: [] } };
  assert.equal(syncRows(none, CHECKS).car.car_issue, null);
  const named = { ...none, namedIssue: { number: 587, url: 'https://github.com/o/r/issues/587', createdAt: '2026-10-07T20:00:00Z', parent: { number: 588 } } };
  const { car, events } = syncRows(named, CHECKS);
  assert.deepEqual([car.car_issue, car.train_issue, events[0].stage, events[0].detail], [587, 588, 'issue_opened', '#587']);
  assert.equal(syncRows({ ...PR545, namedIssue: named.namedIssue }, CHECKS).car.car_issue, 487);
  assert.equal(namedIssue({ headRefName: 'feat/587-terms-launch-flag', title: 'v0.1.236.0 feat: x (#999)' }), 587);
  assert.equal(namedIssue({ headRefName: 'chore/no-number', title: 'v0.1.236.0 feat: the Terms consent is launched (#587)' }), 587);
  assert.equal(namedIssue({ headRefName: 'chore/no-number', title: 'no issue here' }), null);
});

test('fetchCar: a named number that is no issue leaves the car without one, and still fetches the PR', () => {
  const gh = (args) => {
    if (args[0] === 'repo') return { owner: { login: 'o' }, name: 'r' };
    if (String(args[3] ?? '').includes('issue(number')) throw new Error('Could not resolve to an Issue with the number of 5');
    if (args[0] === 'api' && args[1] === 'graphql') return { data: { repository: { pullRequest: { ...PR545, closingIssuesReferences: { nodes: [] }, headRefName: 'fix/5-x', mergeCommit: null } } } };
    return { check_runs: [] };
  };
  const { node } = fetchCar(545, { gh });
  assert.equal(node.namedIssue, null);
  assert.equal(syncRows(node, []).car.car_issue, null);
});

test('the failure path warns and never throws', async () => {
  const warnings = [];
  const down = await record({ car_events: [eventRow({ id: 'a', stage: 'merged', ts: AT, source: 't' })] }, { token: 't', fetchImpl: async () => ({ ok: false, status: 503, text: async () => 'unavailable' }), warn: (l) => warnings.push(l), env: {} });
  assert.equal(down.ok, false);
  assert.match(warnings[0], /not written \(car_events: 503 unavailable\); nothing else is affected/);
  const thrown = await record({ findings: [{ pr: 1 }] }, { token: 't', fetchImpl: async () => { throw new Error('ECONNRESET'); }, warn: () => {}, env: {} });
  assert.deepEqual([thrown.ok, thrown.error], [false, 'ECONNRESET']);
  const off = await record({ cars: [{ pr: 1 }] }, { env: { RT_QUALITY_OFF: '1' }, fetchImpl: async () => assert.fail('no write when off') });
  assert.equal(off.skipped, true);
  // A rewrite of the same key is a new insertId: the dedupe window must not swallow a verdict.
  assert.notEqual(ID_OF.findings({ pr: 1, head: H1, finding_id: 'S1', recorded_at: AT }), ID_OF.findings({ pr: 1, head: H1, finding_id: 'S1', recorded_at: '2026-10-07T09:00:30.000Z' }));
  const errs = [];
  const write = process.stderr.write;
  process.stderr.write = (s) => (errs.push(String(s)), true);
  try {
    const synced = await syncPr(545, { gh: () => { throw new Error('gh: not logged in'); } });
    assert.deepEqual([synced.ok, synced.error], [false, 'gh: not logged in']);
  } finally {
    process.stderr.write = write;
  }
  assert.match(errs.join(''), /PR #545 not synced \(gh: not logged in\); nothing else is affected/);
});

test('recordCar: every round, its findings, and round_recorded at the time the round was saved', async () => {
  const calls = [];
  const recordImpl = async (tables) => (calls.push(tables), { ok: true });
  const syncImpl = async (pr, o) => (calls.push({ sync: pr, ...o }), { ok: true });
  const saved = '2026-10-07T08:40:00.000Z';
  const car = { rounds: [ROUNDS[0], { ...ROUNDS[1], recordedAt: saved, findings: [] }], lateRows: [] };
  await recordCar(478, car, { recordImpl, syncImpl, now: new Date(AT) });
  assert.equal(calls[0].review_runs.length, 3);
  assert.deepEqual(calls[1].car_events.map((e) => [e.event_id, e.ts, e.detail]), [[`478:round_recorded:${H2}`, saved, 'round 2']]);
  assert.deepEqual(calls[2], { sync: 478, source: 'sync' });
  calls.length = 0;
  await recordCar(478, car, { recordImpl, syncImpl, source: 'backfill' });
  assert.ok(calls[0].review_runs.every((r) => r.source === 'backfill'));
  assert.deepEqual(calls[2], { sync: 478, source: 'backfill' });
});

// protects: a review's rows stamped with the reporting process's provenance, or a legacy review's given one it never had (#940)
test("#940 recordCar writes each review under its run's process, a legacy one as NULL, the round events as its own", async () => {
  const context = ownProvenance({ withContext: true, env: { ...process.env, RT_INBOX: 'folder:/tmp/another-review-940' } });
  assert.ok(context.settings_digest && context.settings?.length);
  const [first, second] = ROUNDS;
  assert.deepEqual(modelStats({ head: H2, gate: 'PASS', kept: [], dropped: [], ...context }, [], 'Sonnet').producer, context, "a result's provenance and settings kept in its round");
  assert.equal(modelStats({ head: H2, gate: 'PASS', kept: [], dropped: [] }, [], 'Sonnet').producer, undefined, 'none for a result from before');
  const rounds = [first, { ...second, sonnet: { ...second.sonnet, producer: context }, recordedAt: '2026-10-07T08:40:00.000Z' }];
  const calls = [];
  const recordImpl = async (tables, o = {}) => (calls.push({ provenance: o.provenance, reviewers: (tables.review_runs ?? []).map((r) => r.reviewer), digests: [...new Set((tables.settings_snapshots ?? []).map((r) => r.digest))], events: tables.car_events?.length ?? 0 }), { ok: true, written: {} });
  await recordCar(478, { rounds, lateRows: [] }, { recordImpl, syncImpl: async () => ({ ok: true }), now: new Date(AT) });
  const three = provenanceOf(context);
  assert.deepEqual(calls, [
    { provenance: { plugin_version: null, node_version: null, settings_digest: null }, reviewers: ['codex', 'gemini'], digests: [], events: 0 },
    { provenance: three, reviewers: ['sonnet'], digests: [three.settings_digest], events: 0 },
    { provenance: undefined, reviewers: [], digests: [], events: 1 },
  ]);
  const tries = [];
  const behind = async (/** @type {any} */ tables, /** @type {any} */ o) => (tries.push(o.provenance), 'methodology_version' in tables.review_runs[0] ? { ok: false, error: 'review_runs: row 0 refused: no such field: methodology_version.', written: {} } : { ok: true, written: { review_runs: 1 } });
  await recordLate({ review_runs: [{ pr: 1, methodology_version: '1' }] }, { recordImpl: behind, warn: () => {}, provenance: three });
  assert.deepEqual(tries, [three, three], "the producer's provenance rides on the retry");
});

// protects: #940, a review's settings context posted on the PR, or the saved round losing it
test('#940 the PR comment names a review\'s digest only; the saved round keeps its settings from the result', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'car-report-940-'));
  try {
    const context = ownProvenance({ withContext: true });
    const head = 'abc1234def5678abc1234def5678abc1234def56';
    const sonnet = path.join(dir, 's.json');
    fs.writeFileSync(sonnet, JSON.stringify({ kind: 'claude-review', reviewer: 'sonnet', harness: 'agentic', model: 'claude-sonnet-5-5', head, gate: 'PASS', kept: [], dropped: [], stray: [], knownIssues: [], changedRead: 1, readable: 1, seconds: 10, costUsd: 0.1, ...context }));
    const none = path.join(dir, 'none.json');
    const car = buildCar({ pr: 940, view: { headRefName: 'feat/940-x', headRefOid: head }, a: { sonnet, gemini: none, codex: none, deepseek: none, tests: none } });
    assert.deepEqual(postedData(car.body).sonnet.producer, provenanceOf(context));
    assert.ok(!car.body.includes('"settings"'), 'no settings in the comment');
    assert.deepEqual(car.rounds.at(-1).sonnet.producer, context);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a test run's end, from the wrapper's cache", () => {
  const cache = { run: '2026-10-07T08-24-53Z_feat-487-coverage_54b22e58_38b318', exit: 0, verdict: 'PASSED', commit: '54b22e58', branch: 'feat/487-coverage', report: 'https://storage.cloud.google.com/example-project-test-reports/2026-10-07T08-24-53Z_feat-487-coverage_54b22e58_38b318/report.html', coverageBuild: false };
  const e = testsEndEvent(cache, { pr: 545, recordedAt: AT });
  assert.deepEqual([e.event_id, e.stage, e.head, e.detail, e.pr, e.ts], [`${cache.run}:tests_end`, 'tests_end', '54b22e58', 'PASSED', 545, AT]);
  assert.equal(e.link, cache.report);
  assert.equal(testsEndEvent({ ...cache, commit: '54b22e58-dirty' }).head, null);
  assert.equal(testsEndEvent({ ...cache, coverageBuild: true }).detail, 'coverage build: PASSED');
  assert.equal(testsEndEvent({ run: cache.run, exit: 1, commit: '54b22e58' }).detail, 'FAILED');
});

test('production is verified by the version in the served bundle', () => {
  assert.equal(bundleOf('<script type="module" src="/assets/index-2L32bfK3.js"></script>'), 'assets/index-2L32bfK3.js');
  assert.equal(bundleOf('<html></html>'), null);
  assert.equal(carries('const v="0.1.206";', '0.1.206'), true);
  assert.equal(carries('const v="0.1.2060";', '0.1.206'), false);
});

test('#481: minutes rounds the total first; a file named ..foo is inside the checkout', () => {
  assert.equal(minutes(119.5), '2 min 0 s');
  assert.equal(minutes(59.6), '1 min 0 s');
  assert.equal(minutes(64), '1 min 4 s');
  assert.equal(minutes(null), '–');
  const ROOT = '/tmp/review/checkout';
  const ev = (o) => JSON.stringify(o);
  const text = [
    ev({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'a', name: 'Read', input: { file_path: `${ROOT}/..foo` } }, { type: 'tool_use', id: 'b', name: 'Read', input: { file_path: `${ROOT}/../outside.mjs` } }] } }),
    ev({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'a', content: 'x' }, { type: 'tool_result', tool_use_id: 'b', content: 'x' }] } }),
    ev({ type: 'result', subtype: 'success', is_error: false, result: 'done' }),
  ].join('\n');
  assert.deepEqual(readClaudeEvents(text, ROOT).read, ['..foo']);
});

test("the close-out's per-PR runs as review rows", async () => {
  const { trainRun, trainRows } = await import('../../quality/train-reviews.mjs');
  const run = trainRun({
    reviewer: 'codex',
    source: 'codex-train',
    runAt: AT,
    results: [
      { pr: 549, merge: '2967a34d31733acd8073d902688b76b99a635db2', model: 'gpt-6-sol', effort: 'high', gate: 'PASS', kept: [{ severity: 'P2', title: 't', where: 'a.js:1' }], dropped: [{ severity: 'P1' }, { severity: 'P3' }], stray: [], readable: 22, changedRead: 20, seconds: 190, costUsd: 0.4123, usage: { input: 500000, cached: 400000, output: 9000 } },
      { pr: 0, merge: 'nope' },
    ],
  });
  const { review_runs: rows } = trainRows({ train: 548, runs: [run] }, { recordedAt: AT });
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0].pr, rows[0].reviewer, rows[0].source, rows[0].round, rows[0].billing, rows[0].cost_usd, rows[0].kept, rows[0].uncheckable, rows[0].verified_real, rows[0].pending, rows[0].train_issue], [549, 'codex', 'codex-train', null, 'platform key', '0.412', 1, 1, 0, 2, 548]);
});
