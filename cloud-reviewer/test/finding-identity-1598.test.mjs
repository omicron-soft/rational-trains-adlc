import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { keyOfText, keyRounds, noveltyOf } from '../lib/finding-key.mjs';
import { roundRows, savedFinding } from '../lib/report-rounds.mjs';
import { roundsOfRows } from '../lib/round-loader.mjs';
import { execution } from '../../lib/execution-identity.mjs';
import { planBackfill } from '../../quality/backfill/methodology-version.mjs';
import { backfillTrain } from '../../quality/backfill-train-reviews.mjs';
import { query } from '../../quality/journal.mjs';
import { record } from '../../quality/record.mjs';
import { findingRows, reviewRunRows } from '../../quality/reviews.mjs';
import { mergeTrainReviews, trainRows, trainRun } from '../../quality/train-reviews.mjs';

process.env.RT_GCP_PROJECT = 'none';
delete process.env.RT_QUALITY_OFF;

const H1 = 'a1'.repeat(20);
const H2 = 'b2'.repeat(20);
const AT = '2026-11-26T09:00:00.000Z';
const LATER = '2026-11-26T10:00:00.000Z';
const CODE = Array.from({ length: 40 }, (_, i) => `const line${i + 1} = ${i};`);
const read = (head, file) => (file === 'src/a.mjs' ? CODE : null);
const f = (o) => ({ id: 'S1', model: 'Sonnet', focus: 'general', kind: 'kept', severity: 'P2', title: 'Missing null check before reading user.email', where: 'src/a.mjs:10', verdict: 'pending', note: '', also: [], ...o });
const round = (head, findings, o = {}) => ({ head, sonnet: { ran: true, gate: 'PASS', kept: findings.length }, codex: { ran: true, gate: 'PASS' }, places: [], findings, known: [], ...o });
const LATE = { id: 'G1', model: 'Gemini', where: 'src/b.mjs:3', title: 'The cache is never cleared' };
const late = [{ ...f(LATE), id: 'R1G1', head: H1 }];
const carRounds = () => [
  round(H1, [f({ verdict: 'real', note: 'fixed in 1234567' }), f({ id: 'C1', model: 'Codex', title: 'user.email is read without a null check' })], { lateFindings: [f(LATE)] }),
  round(H2, [f({ where: 'src/a.mjs:12' }), f({ id: 'C1', model: 'Codex', where: 'src/c.mjs:4', title: 'A stale cache entry', verdict: 'false' })]),
];
const keyed = () => {
  const rounds = carRounds();
  keyRounds({ pr: 7, rounds, head: H2, at: AT, read });
  return rounds;
};
const reportsOf = (rounds) => rounds.flatMap((r) => [...r.findings, ...(r.lateFindings ?? [])]);
const unkeyed = (value) => JSON.parse(JSON.stringify(value, (k, v) => (k === 'key' || k === 'anchor' ? undefined : v)));
const withoutKey = (rows) => rows.map(({ finding_key: _key, ...row }) => row);
const ask = (sql) => query(sql, { token: 'sqlite', from: 'write' });

// protects: a key dropped by the round store, savedFinding or findingRows, so an old defect reads as new in the next report
test('#1598 a finding keeps its key through a saved round, its copy and its journal row, a late finding too; a legacy row stays visible', async () => {
  const rounds = keyed();
  const keys = reportsOf(rounds).map((x) => x.key);
  assert.ok(keys.every((k) => /^F[0-9a-f]{15}$/.test(k)));
  assert.equal(new Set(keys).size, 3, 'S1, C1 and the later S1 are one finding; G1 and the false C1 their own');
  const saved = roundsOfRows(roundRows({ pr: 7, rounds, recordedAt: AT, source: 'car-report' }).map((r) => ({ ...r, recorded_ms: 1 })), { imported: true }).rounds;
  assert.deepEqual(reportsOf(saved).map((x) => [x.key, x.anchor]), reportsOf(rounds).map((x) => [x.key, x.anchor]));
  assert.ok(saved[0].findings[0].anchor, 'the code at the place was read');
  assert.deepEqual(saved[0].findings.map(savedFinding), saved[0].findings, 'a copy keeps the key and the anchor');
  assert.equal('key' in savedFinding(f()), false, 'a legacy report gains no key by being copied');
  const rows = findingRows({ pr: 7, rounds: saved, late, recordedAt: AT });
  assert.deepEqual(rows.map((r) => [r.finding_id, r.finding_key]), [['S1', keys[0]], ['C1', keys[0]], ['S1', keys[0]], ['C1', keys[4]], ['R1G1', keys[2]]]);
  const legacy = findingRows({ pr: 8, rounds: unkeyed(carRounds()), late, recordedAt: AT });
  assert.ok(legacy.every((r) => !('finding_key' in r)), 'a row with no key goes without the column, so it fits a journal without it');
  assert.equal((await record({ findings: [...rows, ...legacy] }, { env: {} })).ok, true);
  const back = await ask('SELECT pr, finding_id, finding_key FROM `{{project}}.{{dataset}}.findings_latest` WHERE pr IN (7, 8) ORDER BY pr, round, finding_id');
  assert.deepEqual(back.map((r) => [Number(r.pr), r.finding_id, r.finding_key]), [
    [7, 'C1', keys[0]], [7, 'R1G1', keys[2]], [7, 'S1', keys[0]], [7, 'C1', keys[4]], [7, 'S1', keys[0]],
    [8, 'C1', null], [8, 'R1G1', null], [8, 'S1', null], [8, 'C1', null], [8, 'S1', null],
  ]);
});

// protects: a legacy unkeyed report read as "no finding", or as proof that a later report's key is new
test('#1598 an unkeyed report is a finding of unknown identity: never new, never none', () => {
  const [one, two] = keyed();
  assert.equal(noveltyOf(two.findings[0], one.findings), 'seen');
  assert.equal(noveltyOf(two.findings[1], one.findings), 'new');
  assert.equal(noveltyOf(two.findings[1], [...one.findings, f({ id: 'C2', model: 'Codex' })]), 'unknown', 'an earlier legacy report could be the same defect');
  assert.equal(noveltyOf(f(), one.findings), 'unknown');
  assert.equal(noveltyOf({ finding_key: two.findings[0].key }, [{ finding_key: one.findings[0].key }]), 'seen', 'a journal row reads as its saved copy');
  assert.equal(noveltyOf({ finding_key: two.findings[1].key }, [{ finding_key: null }]), 'unknown');
});

const brief = (kept, o = {}) => ({ pr: 11, merge: H1, title: 'x', gate: 'PASS', kept, dropped: [], stray: [], ...o });
const NULL_CHECK = { severity: 'P2', title: 'Missing null check before reading user.email', where: 'src/a.mjs:10' };
const INJECTION = { severity: 'P1', title: 'SQL injection through the name parameter', where: 'src/a.mjs:10' };
const tmpFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'finding-identity-1598-')), 'train-900.json');

// protects: a close-out's findings written with no key, or a key lost when the record is merged or backfilled again
test('#1598 a whole-train review keys each report at its ingestion and carries the key through the merge and its rows', async () => {
  const store = { train: 900, runs: [] };
  store.runs.push(trainRun({ store, reviewer: 'codex', results: [brief([NULL_CHECK, INJECTION])], runAt: AT, producer: null }));
  store.runs.push(trainRun({ store, reviewer: 'claude', results: [brief([{ ...NULL_CHECK, where: 'src/a.mjs:11' }])], runAt: LATER, producer: null }));
  const [codex, claude] = store.runs;
  assert.equal(claude.findings[0].key, codex.findings[0].key, 'another reviewer of the same defect');
  assert.notEqual(codex.findings[1].key, codex.findings[0].key, 'another defect at the same place');
  const keys = [...codex.findings, ...claude.findings].map((x) => x.key);
  assert.deepEqual(trainRows(store).findings.map((r) => r.finding_key), keys);
  const file = tmpFile();
  fs.writeFileSync(file, JSON.stringify(store));
  const again = { train: 900, runs: [{ ...unkeyed(codex), findings: unkeyed(codex.findings).map((x) => ({ ...x, verdict: 'unrecovered' })) }, { ...unkeyed(codex), runAt: '2026-11-26T08:00:00.000Z', findings: unkeyed(codex.findings.slice(0, 1)).map((x) => ({ ...x, id: 'C9' })) }] };
  const merged = mergeTrainReviews(again, { file });
  assert.deepEqual(merged.store.runs.map((r) => r.findings.map((x) => x.key)), [[keys[0]], [keys[0], keys[1]], [keys[2]]], 'the rewrite keeps its keys, a run first seen in the data file takes the same finding\'s');
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).runs[1].findings.map((x) => x.key), [keys[0], keys[1]]);
  const legacy = trainRows(unkeyed(store)).findings;
  assert.deepEqual(legacy.map((r) => r.finding_id), trainRows(store).findings.map((r) => r.finding_id), 'a record from before the keys keeps every row');
  assert.ok(legacy.every((r) => !('finding_key' in r)));
  const sent = [];
  const without = async (tables) => {
    const written = {};
    for (const [table, list] of Object.entries(tables)) {
      if (list.some((r) => 'finding_key' in r)) return { ok: false, error: `${table}: no such field: finding_key.`, written };
      sent.push([table, list.length]);
      written[table] = list.length;
    }
    return { ok: true, written };
  };
  assert.equal((await backfillTrain(again, { file: tmpFile(), recordImpl: without })).written.ok, true, 'a journal before setup.sh --tables takes the rows without the key');
  assert.deepEqual(sent, [['review_runs', 2], ['findings', 3]]);
});

// protects: the methodology backfill's rewrite of a finding dropping its key, or a legacy row's NULL key made up
test('#1598 the methodology backfill rewrites a finding with its key unchanged, and a legacy row with none', () => {
  const at = '2026-11-01T10:00:20.000Z';
  const KEY = keyOfText('a thing');
  const base = { pr: 801, head: 'a'.repeat(40), reviewer: 'sonnet', recorded_at: at, source: 'car-report', round: 1, repo: null, repo_key: 'r' };
  const reviews = [{ ...base, model: 'claude-sonnet-5-5', gate: 'PASS', kept: 2 }];
  const findings = [
    { ...base, finding_id: 'S1', kind: 'kept', severity: 'P2', title: 'A thing', place: 'a.js:3', verdict: 'real', overlap_ids: [], finding_key: KEY },
    { ...base, finding_id: 'S2', kind: 'kept', severity: 'P2', title: 'Another', place: 'a.js:9', verdict: 'false', overlap_ids: [], finding_key: null },
  ];
  const evidence = [{ pr: 801, head: base.head, reviewer: 'sonnet', commit: 'c'.repeat(40), triage_commit: 'd'.repeat(40) }];
  const { writes } = planBackfill({ reviews, findings, evidence, versionAt: () => 'm1' });
  assert.deepEqual(writes.findings.map((w) => [w.row.finding_id, w.row.finding_key, w.row.methodology_version]), [['S1', KEY, 'm1'], ['S2', null, 'm1']]);
});

// protects: carrying the key changing a report's id, its round or a count the ladder and the queue read
test('#1598 the per-report ids and counts are the same with the keys as without them', () => {
  const rounds = keyed();
  const bare = unkeyed(rounds);
  const rows = findingRows({ pr: 7, rounds, late, recordedAt: AT });
  assert.deepEqual(withoutKey(rows), findingRows({ pr: 7, rounds: bare, late, recordedAt: AT }));
  assert.equal(rows.length, 5);
  const counts = (list) => list.map(({ body: _body, ...r }) => r);
  assert.deepEqual(counts(roundRows({ pr: 7, rounds, recordedAt: AT, source: 'car-report' })), counts(roundRows({ pr: 7, rounds: bare, recordedAt: AT, source: 'car-report' })));
  assert.deepEqual(reviewRunRows({ pr: 7, rounds, recordedAt: AT }), reviewRunRows({ pr: 7, rounds: bare, recordedAt: AT }));
  const store = { train: 900, runs: [] };
  store.runs.push(trainRun({ store, reviewer: 'codex', results: [brief([NULL_CHECK, INJECTION])], runAt: AT, producer: null }));
  const train = trainRows(store, { recordedAt: AT });
  const plain = trainRows(unkeyed(store), { recordedAt: AT });
  assert.deepEqual(train.review_runs, plain.review_runs);
  assert.deepEqual(withoutKey(train.findings), plain.findings);
  assert.deepEqual(train.findings.map((r) => r.finding_id), ['C1', 'C2']);
});

const DEV = execution('claude-code', '82cb2feb-6802-4866-aa0e-88954db14d38', 'ad288cbf85721a5fc');
const VERIFIER = execution('claude-code', '5e1f0000-0000-4000-8000-000000000001', null, 'claude-sonnet-5-5');

// protects: a caller that names no authors, as the reviews backfill, letting the car author's saved link merge two findings (round 1's S1)
test("#1598 with no authors given, the rounds' own keep an author's link out, and refuse a new one", () => {
  const apart = () => [round(H1, [f({ where: 'x.mjs:1', title: 'one' })], { authors: [DEV] }), round(H2, [f({ id: 'C1', model: 'Codex', where: 'y.mjs:1', title: 'two' })], { authors: [DEV] })];
  const byAuthor = apart();
  byAuthor[0].links = [{ from: `${H2}:C1`, to: `${H1}:S1`, verdict: 'same', by: DEV, head: H2, at: AT }];
  keyRounds({ pr: 7, rounds: byAuthor, head: H2, at: AT, read });
  assert.notEqual(byAuthor[1].findings[0].key, byAuthor[0].findings[0].key, "the author's link reads as none");
  assert.throws(() => keyRounds({ pr: 7, rounds: apart(), head: H2, at: AT, read, args: ['C1=same:R1S1'], by: DEV }), /C1=same:R1S1: a link is a verifier's/);
  const byVerifier = apart();
  keyRounds({ pr: 7, rounds: byVerifier, head: H2, at: AT, read, args: ['C1=same:R1S1'], by: VERIFIER });
  assert.equal(byVerifier[1].findings[0].key, byVerifier[0].findings[0].key);
});

// protects: two defects one train review reports at one place taking one earlier finding's key (round 1's C1)
test("#1598 one train run's two reports never share a key, though both match another run's", () => {
  const store = { train: 900, runs: [] };
  store.runs.push(trainRun({ store, reviewer: 'codex', results: [brief([NULL_CHECK])], runAt: AT, producer: null }));
  store.runs.push(trainRun({ store, reviewer: 'claude', results: [brief([{ ...NULL_CHECK, where: 'src/a.mjs:11' }, { ...NULL_CHECK, title: 'Missing null check before reading user.name', where: 'src/a.mjs:12' }])], runAt: LATER, producer: null }));
  const [[codex], [email, name]] = store.runs.map((r) => r.findings.map((x) => x.key));
  assert.equal(email, codex);
  assert.notEqual(name, codex);
});
