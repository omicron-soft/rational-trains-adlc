// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { CAR_ISSUE } from '../../lib/car-issue.mjs';
import { execution } from '../../lib/execution-identity.mjs';
import { carProof } from '../car-proof.mjs';
import { recordCar } from '../../cloud-reviewer/car-report.mjs';
import { buildBrief, geminiEvent, startOf, withStartCar } from '../../cloud-reviewer/cloud-run.mjs';
import { reviewIn } from '../../cloud-reviewer/codex-pr.mjs';
import { runRow as codexRow } from '../../cloud-reviewer/codex-run.mjs';
import { keyRounds, statusRows } from '../../cloud-reviewer/lib/finding-key.mjs';
import { withPrCheckout } from '../../cloud-reviewer/lib/pr-checkout.mjs';
import { roundRows } from '../../cloud-reviewer/lib/report-rounds.mjs';
import { recordRounds, roundsInJournal } from '../../cloud-reviewer/lib/rounds-import.mjs';
import { backfillCar } from '../../quality/backfill-reviews.mjs';
import { ownCar } from '../../quality/prod-verify.mjs';
import { runRow as geminiRow } from '../../quality/gemini-runs.mjs';
import { eventRow, findingRows, reviewEvent, reviewRunRows, syncRows } from '../../quality/reviews.mjs';
import { moveStatus, statusEvent } from '../../quality/statuses.mjs';
import { runRow as testRow } from '../../quality/testRuns.mjs';
import { subjectOf } from '../../train/grill.mjs';

const CAR = 2000;
const H1 = 'a1'.repeat(20);
const AT = '2026-12-03T10:00:00.000Z';
const VERIFIER = execution('claude-code', '5e1f0000-0000-4000-8000-000000000001', null, 'claude-sonnet-5-5');
const ROOT = path.resolve(import.meta.dirname, '..', '..');

const carOf = (/** @type {Record<string, unknown> | null | undefined} */ row) => row?.[CAR_ISSUE] ?? null;
const named = (/** @type {Record<string, unknown>} */ row) => Object.hasOwn(row, CAR_ISSUE);
const tmp = (/** @type {string} */ name) => fs.mkdtempSync(path.join(os.tmpdir(), `car-issue-2000-${name}-`));
const finding = (/** @type {Record<string, unknown>} */ o = {}) => ({ id: 'S1', model: 'Sonnet', focus: 'general', kind: 'kept', severity: 'P2', title: 'Missing null check before reading user.email', where: 'src/a.mjs:10', verdict: 'real', by: VERIFIER, note: '', also: [], ...o });
const reviewed = () => {
  const rounds = [{ head: H1, recordedAt: AT, sonnet: { ran: true, gate: 'PASS', kept: 1, real: 1 }, codex: { ran: true, gate: 'PASS' }, places: [], findings: [finding()], known: [], authors: [] }];
  keyRounds({ pr: 7, rounds, head: H1, at: AT, read: () => null });
  return rounds;
};

// protects: a review row, finding, round or status the car report writes under its PR alone, or under a car nobody gave it
test('[2000-684d66] the car report\'s builders carry the car they are given into every row, and none without it', () => {
  const rounds = reviewed();
  const built = (/** @type {number | null} */ car) => [
    ...reviewRunRows({ pr: 7, car, rounds, recordedAt: AT }),
    ...findingRows({ pr: 7, car, rounds, recordedAt: AT }),
    ...roundRows({ pr: 7, car, rounds, recordedAt: AT, source: 'car-report' }),
    ...statusRows({ pr: 7, car, rounds, head: H1, recordedAt: AT }).rows,
    /** @type {Record<string, unknown>} */ (reviewEvent({ stage: 'review_start', pr: 7, car, reviewer: 'sonnet', head: H1, tag: AT, ts: AT, source: 'claude-pr' })),
  ];
  const known = built(CAR);
  assert.equal(known.length, 6);
  assert.ok(known.every((row) => carOf(row) === CAR), JSON.stringify(known.map(carOf)));
  assert.ok(!built(null).some(named), 'no car known: the column left out, NULL');
  assert.ok(!named(/** @type {Record<string, unknown>} */ (eventRow({ id: 'x', stage: 'merged', ts: AT, pr: 7, car: 'feat/2000-x', branch: `feat/${CAR}-x`, source: 'test' }))), 'a car that is no issue number is none, and the branch beside it is never read for one');
});

// protects: the car report's write of a car's rows that drops the car it read off the PR's own head branch
test('[2000-684d66] recordCar writes review_runs, findings, round events, finding_status and review_rounds with the car, and none for a PR of no car', async () => {
  for (const carIssue of [CAR, null]) {
    /** @type {Record<string, Record<string, unknown>[]>} */
    const wrote = {};
    const recordImpl = async (/** @type {Record<string, Record<string, unknown>[]>} */ tables) => {
      for (const [table, rows] of Object.entries(tables)) (wrote[table] ??= []).push(...rows);
      return { ok: true, written: {} };
    };
    const roundsImpl = (/** @type {number} */ pr, /** @type {any[]} */ rounds, /** @type {any} */ o) => recordRounds(pr, rounds, { ...o, recordImpl, importImpl: async () => null, env: {} });
    await recordCar(7, { rounds: reviewed(), lateRows: [] }, { carIssue, recordImpl, roundsImpl, syncImpl: async () => ({ ok: true }), now: new Date(AT) });
    const tables = ['review_runs', 'findings', 'car_events', 'finding_status', 'review_rounds'];
    assert.deepEqual(tables.filter((t) => !wrote[t]?.length), [], 'every table written');
    for (const table of tables) assert.ok(wrote[table].every((row) => carOf(row) === carIssue), `${table}: ${carIssue}`);
  }
  /** @type {unknown[]} */
  const given = [];
  const keep = async (/** @type {number} */ _pr, /** @type {any[]} */ _rounds, /** @type {{ car?: unknown }} */ o) => (given.push(o?.car), { own: { ok: true } });
  await roundsInJournal(7, { changed: true, rounds: reviewed() }, { post: false, from: 'journal', recordImpl: keep, carIssue: CAR });
  const record = async (/** @type {number} */ _pr, /** @type {any} */ _car, /** @type {{ carIssue?: unknown }} */ o) => (given.push(o.carIssue), { written: { ok: true }, synced: { ok: true } });
  const sonnet = { ran: true, model: null, effort: null, gate: 'PASS', kept: 1, real: 1, false: 0, design: 0, unchecked: 0, pending: 0, realCritical: 0, dropped: 0, uncheckable: 0, both: 0, changedRead: 5, changedFiles: 5, seconds: 60, costUsd: 0.1, tokens: null, refusedTools: [] };
  const backfilled = { rounds: [{ head: H1, sonnet, findings: [finding({ also: [] })] }], store: {}, lateRows: [] };
  const posted = { totals: { sonnet: { rounds: 1, kept: 1, real: 1, false: 0, seconds: 60, costUsd: 0.1 } } };
  assert.equal(await backfillCar(7, backfilled, posted, { head: H1, gemini: () => null, log: () => {}, record, carIssue: CAR }), null);
  assert.deepEqual(given, [CAR, CAR], "the report's unposted rounds and the reviews backfill write the car too");
});

// protects: a PR's sync that files its ride under the car's PR alone, or under a closing issue that is not its car
test('[2000-684d66] the sync names its events\' car by the PR\'s own car branch, and none on another branch', () => {
  const node = (/** @type {string} */ headRefName) => ({ number: 2016, title: 'feat(#2000): car identity', state: 'OPEN', createdAt: AT, headRefName, headRefOid: H1, closingIssuesReferences: { nodes: [{ number: 1985, url: null, createdAt: AT, parent: null }] }, commits: { nodes: [] } });
  assert.deepEqual(syncRows(node(`feat/${CAR}-car-identity`), []).events.map(carOf), [CAR, CAR]);
  assert.deepEqual(syncRows(node('train/0.8.0'), []).events.map(carOf), [null, null]);
});

// protects: a status move that files a train's issue as a car, or a car's move without its car
test('[2000-4975e6] a status event names its car only when the issue moved is a car, never a train', async () => {
  assert.equal(carOf(statusEvent({ issue: CAR, status: 'In Progress', ts: AT, source: 'car-report', car: true })), CAR);
  assert.ok(!named(/** @type {Record<string, unknown>} */ (statusEvent({ issue: 1985, status: 'Ready for Deployment', ts: AT, source: 'train-release' }))));
  /** @type {Record<string, unknown>[]} */
  const rows = [];
  const recordImpl = async (/** @type {{ car_events: Record<string, unknown>[] }} */ t) => (rows.push(...t.car_events), { ok: true });
  const journal = { on: false, read: () => [], recordImpl, now: AT };
  assert.equal((await moveStatus(CAR, 'In Progress', { ...journal, source: 'car-report', car: true })).moved, true);
  assert.equal((await moveStatus(1985, 'Ready for Deployment', { ...journal, source: 'train-release' })).moved, true);
  assert.deepEqual(rows.map((r) => [r.detail, carOf(r)]), [[`#${CAR}`, CAR], ['#1985', null]]);
  assert.equal(ownCar({ car_issue: CAR, branch: `feat/${CAR}-car-identity` }), true);
  assert.equal(ownCar({ car_issue: 1985, branch: 'train/0.8.0' }), false, "a release PR's issue is its train's: its Done names no car");
  assert.equal(ownCar({ car_issue: CAR, branch: 'feat/1999-other' }), false);
});

// protects: a standalone grill of a car whose review row loses the car it names, or another subject read as one
test('[2000-684d66] codex-run: a car subject\'s review row names its car; a train, Discussion, issue, plan file or ad-hoc review none', () => {
  const row = (/** @type {ReturnType<typeof subjectOf> | null} */ subject) => codexRow({ source: subject ? 'grill' : 'review', subject, head: H1, runAt: AT, recordedAt: AT, model: 'gpt', effort: 'high', gate: null, seconds: 1, usage: null, costUsd: null, billing: null, marks: null });
  assert.equal(carOf(row(subjectOf(`car:${CAR}`))), CAR);
  for (const subject of [subjectOf('1985'), subjectOf('discussion:529'), subjectOf('issue:1582'), subjectOf('plan:docs/plan.md'), null]) assert.ok(!named(row(subject)), subject?.arg ?? 'ad-hoc');
});

// protects: a Gemini run whose job never hears of the car, or whose collector reads a legacy verdict as some car
test('[2000-684d66] the Gemini job carries the car from its brief through the entrypoint into every logged verdict, a refusal\'s too; a legacy verdict names none', () => {
  assert.equal(buildBrief({ pr: 7, title: 't', head: H1, base: H1, focus: undefined, car: CAR }).car, CAR);
  assert.ok(!('car' in buildBrief({ pr: 7, title: 't', head: H1, base: H1, focus: undefined })));
  assert.match(fs.readFileSync(path.join(ROOT, 'cloud-reviewer', 'entrypoint.sh'), 'utf8'), /^\[ -n "\$\(field car\)" \] && args\+=\(--car "\$\(field car\)"\)$/m);
  const logged = (/** @type {string[]} */ extra) => JSON.parse(execFileSync(process.execPath, [path.join(ROOT, 'cloud-reviewer', 'review.mjs'), '--base', H1, '--harness', 'none', '--out', tmp('out'), ...extra], { encoding: 'utf8' }).trim());
  const refused = logged(['--car', String(CAR)]);
  assert.match(refused.gate, /^FAIL \(--harness/);
  assert.equal(carOf(geminiRow({ execution: 'e1', payload: refused, finishedAt: AT })), CAR);
  const legacy = logged([]);
  assert.ok(!('carIssue' in legacy));
  assert.ok(!named(/** @type {Record<string, unknown>} */ (geminiRow({ execution: 'e2', payload: legacy, finishedAt: AT }))));
  assert.equal(carOf(geminiRow({ execution: 'e2', payload: withStartCar(legacy, { car: CAR }), finishedAt: AT })), CAR, "the wait reads the car off the run's start");
  assert.equal(withStartCar(refused, { car: 1 }).carIssue, CAR, "the verdict's own car wins");
  const dir = tmp('starts');
  fs.writeFileSync(path.join(dir, 'gemini-7.start.json'), JSON.stringify({ execution: 'e1', head: H1, car: CAR }));
  assert.equal(startOf(7, 'e1', dir)?.car, CAR);
  assert.equal(startOf(7, 'e9', dir), null, "another execution's start");
  assert.equal(carOf(geminiEvent({ stage: 'review_landed', pr: 7, car: CAR, head: H1, execution: 'e1' })), CAR);
});

/** A repository on `main` whose PR, as the stand-in gh tells it, is the car branch `head`. @param {string} head */
function prRepo(head) {
  const top = tmp('pr');
  const dir = path.join(top, 'repo');
  const git = (/** @type {string} */ cwd, /** @type {string[]} */ ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  fs.mkdirSync(dir);
  git(dir, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(dir, 'a.js'), 'export const a = 1;\n');
  git(dir, 'add', '-A');
  git(dir, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q', '-m', 'base');
  git(top, 'init', '-q', '--bare', 'origin.git');
  git(dir, 'remote', 'add', 'origin', path.join(top, 'origin.git'));
  git(dir, 'push', '-q', 'origin', 'main');
  const sha = git(dir, 'rev-parse', 'HEAD');
  fs.mkdirSync(path.join(top, 'bin'));
  fs.writeFileSync(path.join(top, 'pr.json'), JSON.stringify({ number: 7, title: 'a change', headRefOid: sha, headRefName: head, baseRefName: 'main', state: 'OPEN' }));
  fs.writeFileSync(path.join(top, 'bin', 'gh'), `#!/bin/sh\ncat '${path.join(top, 'pr.json')}'\n`, { mode: 0o755 });
  return { top, dir, sha };
}

// protects: a local reviewer that files its events under the branch it was started from, not the reviewed PR's car
test('[2000-684d66] the checkout boundary resolves the reviewed PR\'s car from its own head branch, not the caller\'s; Codex\'s events carry it', async () => {
  const was = { cwd: process.cwd(), path: process.env.PATH, off: process.env.RT_QUALITY_OFF };
  try {
    process.env.RT_QUALITY_OFF = '1';
    for (const [head, car] of /** @type {[string, number | null][]} */ ([[`feat/${CAR}-car-identity`, CAR], ['main', null]])) {
      const t = prRepo(head);
      process.env.PATH = `${path.join(t.top, 'bin')}${path.delimiter}${was.path}`;
      process.chdir(t.dir);
      const got = await withPrCheckout({ pr: 7, name: 'test', out: path.join(t.top, 'out') }, async (/** @type {any} */ checkedOut) => checkedOut.car);
      assert.equal(got, car, `${head}, reviewed from main`);
      /** @type {Record<string, unknown>[]} */
      const events = [];
      const write = async (/** @type {{ car_events: Record<string, unknown>[] }} */ t2) => (events.push(...t2.car_events), { ok: true });
      const out = path.join(t.top, 'codex');
      await reviewIn({ pr: 7 }, { repo: t.dir, view: { headRefOid: t.sha, title: 'a change' }, base: t.sha, out, checkout: t.dir, allFiles: [], car }, { login: () => ({ login: null, skip: 'Codex: no ChatGPT login, not run' }), dir: out, write });
      assert.deepEqual(events.map((e) => [e.stage, carOf(e)]), [['review_landed', car]]);
    }
  } finally {
    process.chdir(was.cwd);
    process.env.PATH = was.path;
    if (was.off === undefined) delete process.env.RT_QUALITY_OFF;
    else process.env.RT_QUALITY_OFF = was.off;
  }
});

// protects: a proof filed under its PR alone while its car branch names the car, or one off another branch given a car
test('[2000-684d66] car-proof writes its car_proofs row with the car its pushed branch names, and none for another branch', async () => {
  const file = path.join(tmp('proof'), 'shot.png');
  fs.writeFileSync(file, Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), Buffer.alloc(32)]));
  const gitAt = (/** @type {string} */ branch) => (/** @type {string[]} */ args) => (args[0] === 'status' ? '' : args.includes('--abbrev-ref') ? branch : H1);
  for (const [branch, car] of /** @type {[string, number | null][]} */ ([[`feat/${CAR}-car-identity`, CAR], ['train/0.8.0', null]])) {
    /** @type {Record<string, unknown>[]} */
    const rows = [];
    const write = async (/** @type {{ car_proofs: Record<string, unknown>[] }} */ t) => (rows.push(...t.car_proofs), { ok: true, written: {} });
    await carProof({ pr: 7, file, caption: 'the page' }, { git: gitAt(branch), store: `folder:${tmp('store')}`, put: async () => {}, write });
    assert.deepEqual(rows.map(carOf), [car], branch);
  }
});

// protects: a backfilled run row that loses the car its branch named, or a run row given a car nobody passed
test('[2000-684d66] a test run row takes the car its writer passes, and none without', () => {
  assert.equal(carOf(testRow(null, { runId: 'r1', exitCode: 0, car: CAR })), CAR);
  assert.ok(!named(testRow({ run: 'r2', branch: `feat/${CAR}-x`, verdict: 'PASSED' }, { exitCode: 0 })), 'the branch alone is write-test-run.mjs\'s gate, not the row\'s');
});
