import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { LETTER, giveTrainVerdicts, isTrainReview, parseTrainVerdict, readTrainReviews, recordTrainReview, recordTrainVerdicts, relinkTrain, runStats, mergeTrainReviews,trainOfPrs, trainRows, trainRun, trainSection, withLock } from '../../quality/train-reviews.mjs';
import { idParts } from '../../quality/reviews.mjs';
import { ownProvenance } from '../../lib/provenance.mjs';
import { ID_OF } from '../../quality/record.mjs';
import { renderTrain, renderTrainReport } from '../car-report.mjs';
import { renderPrPosted, withIds } from '../codex-train.mjs';
import { renderHistory } from '../../quality/summary.mjs';
import { PUBLIC_SOURCE } from '../../lib/system-root.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const M1 = 'a'.repeat(40);
const M2 = 'b'.repeat(40);
const TO = 'c'.repeat(40);
const tmp = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'train-reviews-')), 'train-100.json');
const capture = () => {
  const writes = [];
  const impl = async (tables) => (writes.push(tables), { ok: true, written: {} });
  return { writes, impl };
};
const RESULTS = [
  { pr: 102, merge: M2, title: 'fix: second car', model: 'gpt-6.1-sol', effort: 'high', gate: 'PASS', kept: [{ severity: 'P2', title: 'a sum drops a row', where: 'tools/b.mjs:40' }], dropped: [], stray: [], readable: 3, changedRead: 3, seconds: 200, costUsd: 0.5, usage: { input: 1000, cached: 800, output: 50 } },
  { pr: 101, merge: M1, title: 'feat: first car', model: 'gpt-6.1-sol', effort: 'high', gate: 'FAIL (1 critical finding)', kept: [{ severity: 'P1', title: 'a reader sees another\'s row', where: 'apps/a.js:10' }, { severity: 'P2', title: 'a wrong label', where: 'apps/a.js:90' }], dropped: [{ severity: 'P1', title: 'a claim with no quote', cited: 'apps/c.js:3' }, { severity: 'P3', title: 'a nit' }], stray: [], readable: 4, changedRead: 4, seconds: 300, costUsd: 1.25, usage: { input: 2000, cached: 1500, output: 90 } },
];
const RUN_AT = '2026-10-15T01:00:00.000Z';

test('a two-PR train and one train-level review: the figures land on the train row', async () => {
  const file = tmp();
  const { writes, impl } = capture();
  const { run } = await recordTrainReview({ train: 100, reviewer: 'codex', results: RESULTS, model: 'gpt-6.1-sol', effort: 'high', to: TO, source: 'codex-train', runAt: RUN_AT, file, recordImpl: impl });
  assert.deepEqual(run.findings.map((f) => [f.id, f.pr, f.kind, f.severity]), [['C1', 101, 'kept', 'P1'], ['C2', 101, 'kept', 'P2'], ['CD1', 101, 'dropped', 'P1'], ['C3', 102, 'kept', 'P2']]);
  // The triage, later: C1 real, C2 false, CD1 real (the gate could not check it; the code says so), C3 real.
  const { store } = await recordTrainVerdicts({ train: 100, given: ['C1=real:fixed in #110', 'C2=false:the label is right', 'CD1=real', 'C3=real:filed as #111'].map(parseTrainVerdict), file, recordImpl: impl });
  assert.equal(writes.length, 2, 'the run, then its verdicts: each write sends the train again');
  const { review_runs: rows, findings } = writes[1];
  assert.deepEqual(rows.map((r) => [r.pr, r.head, r.train_issue, r.round, r.train_run_at, r.source, r.model, r.effort, r.billing]), [
    [101, M1, 100, null, RUN_AT, 'codex-train', 'gpt-6.1-sol', 'high', 'platform key'],
    [102, M2, 100, null, RUN_AT, 'codex-train', 'gpt-6.1-sol', 'high', 'platform key'],
  ]);
  const sum = (k) => rows.reduce((s, r) => s + Number(r[k] ?? 0), 0);
  assert.deepEqual(
    { kept: sum('kept'), real: sum('verified_real'), false: sum('verified_false'), pending: sum('pending'), realCritical: sum('real_critical'), uncheckable: sum('uncheckable'), seconds: sum('seconds'), cost: Math.round(sum('cost_usd') * 1000) / 1000 },
    { kept: 3, real: 3, false: 1, pending: 0, realCritical: 2, uncheckable: 1, seconds: 500, cost: 1.75 },
  );
  assert.deepEqual(new Set(rows.map((r) => `${r.train_issue}|${r.reviewer}|${r.model}`)), new Set(['100|codex|gpt-6.1-sol']), 'one train row');
  assert.deepEqual(findings.map((f) => [f.finding_id, f.pr, f.severity, f.verdict, f.train_issue, f.round, f.train_run_at]), [
    ['C1', 101, 'P1', 'real', 100, null, RUN_AT],
    ['C2', 101, 'P2', 'false', 100, null, RUN_AT],
    ['CD1', 101, 'P1', 'real', 100, null, RUN_AT],
    ['C3', 102, 'P2', 'real', 100, null, RUN_AT],
  ]);
  assert.equal(new Set([...rows, ...findings].map((r) => r.recorded_at)).size, 1);
  const car = (pr, real) => ({ pr, head: 'd'.repeat(40), tests: { verdict: 'PASSED', seconds: 60, costUsd: 0.1 }, sonnet: { ran: true, kept: real, real, false: 0, design: 0, pending: 0, realCritical: 0, both: 0, seconds: 30, costUsd: 0.2 } });
  const cars = [car(101, 1), car(102, 0)];
  const report = renderTrainReport(cars, readTrainReviews(100, { file }));
  assert.ok(report.startsWith(renderTrain(cars)), 'the per-car table is exactly what it was');
  assert.match(renderTrain(cars), /^\| verified real \| \*\*1\*\* \|$/m, 'the per-car real findings stay the cars\' alone');
  const section = report.slice(renderTrain(cars).length);
  assert.match(section, /^### Train-level reviews: #100$/m);
  assert.match(section, /^\| \| Codex \(gpt-6\.1-sol, high\) \|$/m);
  assert.match(section, /^\| PRs read \| 2 at `ccccccc` \|$/m);
  assert.match(section, /^\| findings kept \| 3 \|$/m);
  assert.match(section, /^\| verified real \| \*\*3\*\* \|$/m);
  assert.match(section, /^\| real P0\/P1 \| 2 \|$/m);
  assert.match(section, /^\| false \| 1 \|$/m);
  assert.match(section, /^\| precision \(real ÷ real \+ false\) \| 75% \|$/m);
  assert.match(section, /^\| unique real P1 \/ P2 \(no other train-level reviewer at the place\) \| 1 \/ 1 \|$/m);
  assert.match(section, /^\| review time, summed \(PRs run side by side\) \| 8 min 20 s \|$/m);
  assert.match(section, /^\| cost \| \$1\.75 \(platform key\) \|$/m);
  assert.match(section, /not added into the per-car table above/);
  assert.match(section, /^\| C2 \| #101 \| Codex \| P2 \| ` a wrong label ` \| ` apps\/a\.js:90 ` \| false: the label is right \|$/m);
});

test('a second reviewer of the train: its own ids, the same place matched both ways, unique among them', async () => {
  const file = tmp();
  const { writes, impl } = capture();
  await recordTrainReview({ train: 100, reviewer: 'codex', results: RESULTS, to: TO, source: 'codex-train', runAt: RUN_AT, file, recordImpl: impl });
  const deepseek = [{ pr: 101, head: M1, model: 'deepseek-v4-pro', effort: 'high', gate: 'PASS', kept: [{ severity: 'P1', title: 'the same row leak', where: 'apps/a.js:14' }, { severity: 'P2', title: 'only DeepSeek', where: 'apps/z.js:5' }], dropped: [], diffFiles: 4, changedRead: 4, seconds: 700, costUsd: 0.2, tokens: { input: 5000, cached: 4000, output: 300 } }];
  const { run, store } = await recordTrainReview({ train: 100, reviewer: 'deepseek', results: deepseek, source: 'deepseek-train', runAt: '2026-10-15T02:00:00.000Z', file, recordImpl: impl });
  assert.deepEqual(run.findings.map((f) => f.id), ['D1', 'D2']);
  assert.equal(store.runs.length, 2);
  const byId = Object.fromEntries(store.runs.flatMap((r) => r.findings).map((f) => [f.id, f]));
  assert.deepEqual([byId.C1.also, byId.D1.also, byId.C2.also, byId.D2.also], [['D1'], ['C1'], [], []]);
  giveTrainVerdicts(store, ['C1=real', 'C2=real', 'CD1=false', 'C3=real', 'D1=real', 'D2=real'].map(parseTrainVerdict));
  const [codex, ds] = store.runs.map((r) => runStats({ ...r, othersFindings: store.runs.filter((o) => o !== r).flatMap((o) => o.findings) }));
  // C1 and D1 are one place: neither unique. C2, C3 and D2 are.
  assert.deepEqual([codex.uniqueP1, codex.uniqueP2, ds.uniqueP1, ds.uniqueP2], [0, 2, 0, 1]);
  assert.deepEqual([codex.both, ds.both], [1, 1]);
  const rows = writes[1].review_runs;
  assert.deepEqual(rows.map((r) => [r.reviewer, r.pr, r.train_run_at, r.same_place]), [['codex', 101, RUN_AT, 1], ['codex', 102, RUN_AT, 0], ['deepseek', 101, '2026-10-15T02:00:00.000Z', 1]]);
  assert.equal(rows.find((r) => r.reviewer === 'deepseek').billing, 'platform key');
  assert.equal(writes[1].findings.find((f) => f.finding_id === 'C1').overlap_ids.join(), 'D1');
  const again = trainRun({ store, reviewer: 'codex', results: RESULTS.slice(0, 1), runAt: '2026-10-15T03:00:00.000Z' });
  assert.deepEqual(again.findings.map((f) => f.id), ['C4']);
  const twice = trainRows({ train: 100, runs: [store.runs[0], { ...again, findings: [] }] }, { recordedAt: '2026-10-15T04:00:00.000Z' }).review_runs.filter((r) => r.pr === 102);
  assert.equal(twice.length, 2);
  assert.notEqual(ID_OF.review_runs(twice[0]), ID_OF.review_runs(twice[1]));
  assert.equal(ID_OF.review_runs({ pr: 1, head: 'h', reviewer: 'sonnet', recorded_at: 't' }), '1:h:sonnet:t');
});

test('the train is named, a verdict names a finding, and a train-level row has no round', async () => {
  await assert.rejects(recordTrainReview({ train: undefined, reviewer: 'codex', results: RESULTS, file: tmp(), recordImpl: async () => ({ ok: true }) }), /name it with --train and its issue number/);
  assert.throws(() => trainRun({ reviewer: 'gpt', results: RESULTS }), /no such reviewer/);
  assert.throws(() => parseTrainVerdict('C1=maybe'), /a verdict is/);
  assert.throws(() => parseTrainVerdict('R1C1=real'), /a verdict is/);
  assert.deepEqual(parseTrainVerdict('CD2=false: the gate was right '), ['CD2', { verdict: 'false', note: 'the gate was right' }]);
  const store = { train: 100, runs: [trainRun({ reviewer: 'codex', results: RESULTS, runAt: RUN_AT })] };
  assert.throws(() => giveTrainVerdicts(store, [['C9', { verdict: 'real' }]]), /train #100 has no finding C9: its ids are C1, C2, CD1, C3/);
  for (const f of store.runs[0].findings) assert.ok(idParts(f.id), f.id);
  assert.deepEqual(Object.keys(LETTER), ['sonnet', 'codex', 'gemini', 'deepseek', 'deepseek_agentic', 'gemini_toolless', 'kimi_agentic', 'claude']);
  for (const [key, letter] of Object.entries(LETTER)) assert.equal(idParts(`${letter}1`).reviewer, key);
  assert.equal(isTrainReview({ round: null, source: 'codex-train' }), true);
  assert.equal(isTrainReview({ round: null, source: 'deepseek-train' }), true);
  assert.equal(isTrainReview({ round: '1', source: 'car-report' }), false);
  assert.equal(isTrainReview({ round: 2, source: 'backfill' }), false);
  const missing = path.join(path.dirname(tmp()), 'none.json');
  assert.deepEqual(readTrainReviews(100, { file: missing }), { train: 100, runs: [] });
  const other = tmp();
  fs.writeFileSync(other, JSON.stringify({ train: 7, runs: [] }));
  assert.throws(() => readTrainReviews(100, { file: other }), /not train #100's record/);
  await assert.rejects(recordTrainVerdicts({ train: 100, given: [], file: missing, recordImpl: async () => ({ ok: true }) }), /no train-level review of train #100 is recorded/);
});

test('a broken record or a refused write warns, and the run comes back all the same', async () => {
  const file = tmp();
  fs.writeFileSync(file, '{ not json');
  const warned = [];
  const { run, written } = await recordTrainReview({ train: 100, reviewer: 'codex', results: RESULTS, runAt: RUN_AT, file, recordImpl: async () => ({ ok: false, error: 'refused' }), warn: (line) => warned.push(line) });
  assert.deepEqual(run.findings.map((f) => f.id), ['C1', 'C2', 'CD1', 'C3']);
  assert.equal(written.ok, false);
  assert.match(warned.join('\n'), /could not be read/);
  assert.equal(fs.readdirSync(path.dirname(file)).filter((f) => f.startsWith('train-100.json.unreadable-')).length, 1);
  assert.deepEqual(readTrainReviews(100, { file }).runs.map((r) => r.findings.length), [4]);
  const lock = `${file}.lock`;
  fs.writeFileSync(lock, '');
  const old = (Date.now() - 120_000) / 1000;
  fs.utimesSync(lock, old, old);
  assert.equal(withLock(file, () => 'ran', { waitMs: 1000 }), 'ran');
  assert.equal(fs.existsSync(lock), false, 'the lock is let go');
  fs.writeFileSync(lock, '');
  const said = [];
  assert.equal(withLock(file, () => 'ran anyway', { waitMs: 200, warn: (l) => said.push(l) }), 'ran anyway');
  assert.match(said.join(), /is held: written without it/);
  assert.equal(fs.existsSync(lock), true, "another writer's lock is not taken away");
  fs.rmSync(lock);
  const both = await Promise.all(['codex', 'deepseek'].map((reviewer) => recordTrainReview({ train: 100, reviewer, results: RESULTS, runAt: RUN_AT, file, recordImpl: async () => ({ ok: true }) })));
  assert.equal(both.length, 2);
  assert.deepEqual(readTrainReviews(100, { file }).runs.map((r) => r.reviewer), ['codex', 'codex', 'deepseek']);
  const dir = path.dirname(tmp());
  const blocked = path.join(dir, 'a-file');
  fs.writeFileSync(blocked, '');
  const out = await recordTrainReview({ train: 100, reviewer: 'codex', results: RESULTS, runAt: RUN_AT, file: path.join(blocked, 'train-100.json'), recordImpl: async () => ({ ok: true }), warn: (line) => warned.push(line) });
  assert.equal(out.run.findings.length, 4);
  assert.match(warned.at(-1), /not written/);
});

test('model text is scrubbed in the record, the rows and the section; the posted list carries the ids', () => {
  const secret = `ghp_${'x'.repeat(36)}`;
  const results = [{ ...RESULTS[1], kept: [{ severity: 'P1', title: `leaks ${secret}`, where: 'apps/a.js:10' }] }];
  const run = trainRun({ reviewer: 'codex', results, runAt: RUN_AT });
  assert.doesNotMatch(JSON.stringify(run), new RegExp(secret));
  const store = relinkTrain({ train: 100, runs: [run] });
  assert.doesNotMatch(JSON.stringify(trainRows(store)), new RegExp(secret));
  assert.doesNotMatch(trainSection(store), new RegExp(secret));
  const posted = renderPrPosted(withIds([{ ...RESULTS[1], kept: RESULTS[1].kept.map((k) => ({ ...k })) }], trainRun({ reviewer: 'codex', results: RESULTS.slice(1), runAt: RUN_AT }))[0]);
  assert.match(posted, /^- \*\*C1\*\* \*\*\[P1\]\*\* ` a reader sees another's row ` at ` apps\/a\.js:10 `$/m);
  assert.match(posted, /^- \*\*C2\*\* \*\*\[P2\]\*\*/m);
  assert.match(renderPrPosted({ ...RESULTS[1] }), /^- \*\*\[P1\]\*\* /m);
});

test('the train report says when it has no train-level review, and a lost verdict is not recovered', () => {
  const cars = [{ pr: 1, head: 'e'.repeat(40), sonnet: { ran: true, kept: 0, real: 0, false: 0, design: 0, pending: 0, realCritical: 0, both: 0, seconds: 1, costUsd: 0 } }];
  assert.match(renderTrainReport(cars, { train: 100, runs: [] }), /\*\*None recorded for #100 on this machine\.\*\*/);
  assert.match(renderTrainReport(cars, new Error('bad json')), /\*\*Not shown: the train's record could not be read\*\* \(bad json\)/);
  assert.match(renderTrainReport(cars, null), /_Not shown: name the train \(`--issue <train issue>`\)/);
  const run = trainRun({ reviewer: 'codex', results: RESULTS, runAt: RUN_AT, source: 'train-backfill' });
  run.findings.find((f) => f.id === 'C2').verdict = 'unrecovered';
  const store = { train: 100, runs: [run] };
  const rows = trainRows(store).review_runs;
  assert.deepEqual(rows.map((r) => [r.pr, r.kept, r.verified_real, r.verified_false, r.pending]), [[101, 2, null, null, null], [102, 1, 0, 0, 1]]);
  assert.equal(trainRows(store).findings.find((f) => f.finding_id === 'C2').verdict, null);
  assert.match(trainSection(store), /^\| verified real \| \*\*0\*\* \+ 1 not recovered \|$/m);
  assert.match(trainSection(store), /^\| not verified yet \| 3 \+ 1 not recovered \|$/m);
  const noted = { train: 100, runs: [{ ...run, findings: run.findings.map((f, i) => (i ? f : { ...f, verdict: 'real', note: 'fixed in #976 | and\nfiled as #980' })) }] };
  assert.match(trainSection(noted), /^\| C1 \| #101 \| Codex \| P1 \| [^\n]*\| real: fixed in #976 and filed as #980 \|$/m);
  const allLost = { train: 100, runs: [{ ...run, findings: run.findings.map((f) => ({ ...f, verdict: 'unrecovered' })) }] };
  assert.match(trainSection(allLost), /^\| verified real \| not recovered \|$/m);
  const halfPriced = { train: 100, runs: [{ ...run, prs: run.prs.map((p, i) => ({ ...p, costUsd: i ? null : p.costUsd })) }] };
  assert.match(trainSection(halfPriced), /^\| cost \| \$1\.25 \+ 1 unknown \(platform key\) \|$/m);
  const unpriced = { train: 100, runs: [{ ...run, prs: run.prs.map((p) => ({ ...p, costUsd: null })) }] };
  assert.match(trainSection(unpriced), /^\| cost \| unknown for all 2 PRs \(platform key\) \|$/m);
  const base = { cars: '2', kept: '3', changed_files_read_share: '1', review_minutes: '8', cost_usd: '1.75', cost_unknown: '0' };
  const body = renderHistory({
    reviewers: [
      { ...base, train_issue: '100', reviewer: 'codex close-out', model: 'gpt-6.1-sol', verified_real: null, verified_false: null, precision: null, unique_real_p1: null, unique_real_p2: null, verdicts_unknown: '2' },
      { ...base, train_issue: '101', reviewer: 'codex close-out', model: 'gpt-6.1-sol', verified_real: '2', verified_false: '0', precision: '1', unique_real_p1: '1', unique_real_p2: '1', verdicts_unknown: '1', cost_per_real: '0.875' },
      { ...base, train_issue: '102', reviewer: 'codex close-out', model: 'gpt-6.1-sol', verified_real: '3', verified_false: '1', precision: '0.75', unique_real_p1: '2', unique_real_p2: '1', verdicts_unknown: '0' },
    ],
  });
  const line = (n) => body.split('\n').find((l) => l.startsWith(`| #${n} |`));
  assert.equal(line(100), '| #100 | codex close-out | gpt-6.1-sol | 2 | 3 | not recovered | not recovered | not recovered | not recovered | 100% | 8 | $1.75 | – | – | – |');
  assert.equal(line(101), '| #101 | codex close-out | gpt-6.1-sol | 2 | 3 | 2 + 1 review not recovered | 0 + 1 review not recovered | ██████████ 100% + 1 review not recovered | 1 / 1 + 1 review not recovered | 100% | 8 | $1.75 | $0.88 | – | – |');
  assert.equal(line(102), '| #102 | codex close-out | gpt-6.1-sol | 2 | 3 | 3 | 1 | ████████ 75% | 2 / 1 | 100% | 8 | $1.75 | – | – | – |');
  assert.ok(body.includes(`**Not recovered** is a close-out run from before [train-level reviews were recorded](https://github.com/${PUBLIC_SOURCE}/blob/main/docs/designs/quality-metrics.md#train-level-reviews-recorded-against-the-train-live-since-986)`), body);
});

test('the train is --train, or the one the PRs belong to; none or two stop it', () => {
  const out = spawnSync(process.execPath, [path.join(here, '..', 'codex-train.mjs'), '--train', 'next', '--prs', '1,2'], { encoding: 'utf8', env: { ...process.env, PATH: '', RT_CLOSEOUT_REVIEWERS: 'codex' } });
  assert.equal(out.status, 1);
  assert.match(out.stderr, /--train is the train issue the review is recorded against \(#986\), not "next"/);
  const node = (pr, parent, closing = true) => ({ node: { number: pr, headRefName: `fix/${pr + 100}-x`, closingIssuesReferences: { nodes: closing ? [{ number: pr + 100, parent: parent ? { number: parent } : null }] : [] } } });
  const cars = { 1: node(1, 700), 2: node(2, 700), 3: node(3, null), 4: node(4, 701), 5: node(5, null, false) };
  const fetch = (pr) => cars[pr];
  assert.equal(trainOfPrs([1, 2, 3, 5], { fetch }), 700, 'a fix car with no train does not count');
  assert.throws(() => trainOfPrs([1, 4], { fetch }), /the PRs name more than one train \(#1: #700, #4: #701\): name the train with --train/);
  assert.throws(() => trainOfPrs([3, 5], { fetch }), /none of PRs #3, #5 has a car issue that is a train's sub-issue: name the train with --train/);
});

test('the backfill: its data holds together, and a past run is rewritten as the same run', async () => {
  const { readData, trainStore, trainLine } = await import('../../quality/backfill-train-reviews.mjs');
  const data = readData();
  const trains = data.trains.map((t) => t.train);
  assert.equal(new Set(trains).size, trains.length, 'a train twice');
  assert.ok(trains.includes(702) && trains.includes(972) && trains.includes(343));
  assert.deepEqual(data.trains.find((t) => t.train === 806).runs, []);
  const t702 = data.trains.find((t) => t.train === 702);
  const store = trainStore(t702);
  assert.equal(store.runs[0].runAt, '2026-10-14T12:44:44.807Z', "the store's own run: its first write, to the millisecond");
  assert.equal(store.runs[0].source, 'train-backfill');
  assert.deepEqual(store.runs[0].findings.map((f) => [f.id, f.pr, f.verdict]), [['C1', 966, 'real'], ['C2', 967, 'real'], ['C3', 969, 'real'], ['C4', 969, 'real'], ['C5', 973, 'real'], ['C6', 973, 'real']]);
  const rows = trainRows(store).review_runs;
  const at = '2026-10-14T12:44:44.807Z';
  assert.deepEqual(rows.map((r) => [r.pr, r.verified_real, r.train_issue, r.train_run_at]), [[966, 1, 702, at], [967, 1, 702, at], [969, 2, 702, at], [973, 2, 702, at]]);
  assert.deepEqual(rows.map((r) => r.cost_usd), t702.runs[0].prs.map((p) => p.costUsd.toFixed(3)));
  assert.match(trainLine(store), /^#702: 1 run, 4 PR rows, 6 findings: 6 real, 0 false, 0 design or test, 0 unchecked, 0 not recovered$/);
  const lost = JSON.parse(JSON.stringify(t702));
  for (const f of lost.runs[0].findings.filter((x) => x.pr === 973)) Object.assign(f, { verdict: null, note: null, evidence: null, source: null, triageSeverity: undefined, why: 'no verdict found' });
  const lostStore = trainStore(lost);
  assert.deepEqual(lostStore.runs[0].findings.filter((f) => f.pr === 973).map((f) => f.verdict), ['unrecovered', 'unrecovered']);
  assert.deepEqual(trainRows(lostStore).review_runs.map((r) => [r.pr, r.verified_real]).at(-1), [973, null]);
  assert.match(trainLine(lostStore), /^#702: 1 run, 4 PR rows, 6 findings: 4 real, 0 false, 0 design or test, 0 unchecked, 2 not recovered$/);
  const t504 = trainStore(data.trains.find((t) => t.train === 504));
  assert.deepEqual(t504.runs.map((r) => r.findings.length), [20, 2]);
  assert.deepEqual(t504.runs[1].findings.map((f) => f.id), ['C21', 'C22']);
  const t565 = trainStore(data.trains.find((t) => t.train === 565));
  assert.ok(t565.runs[0].findings.some((f) => f.severity === 'P1' && /triage: P2/.test(f.note)));
  const bad = JSON.parse(JSON.stringify(data));
  bad.trains.find((t) => t.train === 702).runs[0].findings.pop();
  bad.trains.find((t) => t.train === 972).runs[0].findings[0].verdict = 'maybe';
  const file = path.join(path.dirname(tmp()), 'bad.json');
  fs.writeFileSync(file, JSON.stringify(bad));
  assert.throws(() => readData(file), /PR #973 kept 2, 1 findings listed[\s\S]*verdict maybe/);
  const seeded = path.join(path.dirname(tmp()), 'train-702.json');
  assert.equal(mergeTrainReviews(trainStore(t702), { file: seeded }).store.runs.length, 1);
  assert.deepEqual(mergeTrainReviews(trainStore(t702), { file: seeded }).store, readTrainReviews(702, { file: seeded }), 'the same data again: the same record');
  const later = await recordTrainReview({ train: 702, reviewer: 'codex', results: [{ pr: 973, merge: t702.runs[0].prs[3].head, kept: [{ severity: 'P2', title: 'again', where: t702.runs[0].findings.find((f) => f.pr === 973).where.replace(/:640$/, ':600') }] }], runAt: '2026-10-16T00:00:00.000Z', file: seeded, recordImpl: async () => ({ ok: true }) });
  assert.deepEqual(later.run.findings.map((f) => f.id), ['C7']);
  const ds = await recordTrainReview({ train: 702, reviewer: 'deepseek', results: [{ pr: 973, head: t702.runs[0].prs[3].head, kept: [{ severity: 'P2', title: 'the same', where: t702.runs[0].findings.find((f) => f.pr === 973).where }] }], runAt: '2026-10-16T01:00:00.000Z', file: seeded, recordImpl: async () => ({ ok: true }) });
  assert.deepEqual(ds.run.findings[0].also, ['C5'], "matched against the backfilled run's place");
});

test("a car summary lists the car's own findings, not its close-out's", async () => {
  const { renderCarSummary } = await import('../../quality/summary.mjs');
  const { readCar } = await import('../../quality/car-summary.mjs');
  const body = renderCarSummary({
    car: { pr: 1, car_issue: 2, state: 'MERGED' },
    reviews: [{ round: '1', head: 'a'.repeat(40), reviewer: 'sonnet', kept: '1', verified_real: '1', verified_false: '0' }, { round: null, head: M1, reviewer: 'codex', source: 'codex-train', kept: '1', verified_real: '1', verified_false: '0' }],
    findings: [{ round: '1', finding_id: 'S1', reviewer: 'sonnet', severity: 'P2', title: 'the car finding', place: 'a.js:1', verdict: 'real' }, { round: null, finding_id: 'C1', reviewer: 'codex', severity: 'P1', title: 'the train finding', place: 'b.js:2', verdict: 'real' }],
  });
  assert.match(body, /Findings \(1, as the car report posted them\)/);
  assert.match(body, /the car finding/);
  assert.doesNotMatch(body, /the train finding/);
  assert.match(body, /plus the train close-out by Codex/);
  const sqls = [];
  await readCar(1, { token: 't', queryImpl: async (sql) => (sqls.push(sql), sql.includes('cars_latest') ? [{ pr: '1', branch: 'feat/2-x', car_issue: null }] : []) });
  assert.match(sqls.find((q) => q.includes('findings_latest')), /WHERE pr = 1 AND round IS NOT NULL/);
});

// protects: #940, a verdict rewrite from another process stamping its own provenance on a run it did not make, or a legacy run given one
test('#940 a train run keeps the process that ran it; a rewrite writes that one, a run from before as NULL', async () => {
  const file = tmp();
  const writes = [];
  const impl = async (/** @type {Record<string, any[]>} */ tables, /** @type {any} */ o = {}) => (writes.push({ provenance: o.provenance, runs: (tables.review_runs ?? []).map((r) => r.train_run_at), snapshot: [...new Set((tables.settings_snapshots ?? []).map((r) => r.digest))] }), { ok: true, written: {} });
  const { run } = await recordTrainReview({ train: 100, reviewer: 'codex', results: RESULTS, to: TO, source: 'codex-train', runAt: RUN_AT, file, recordImpl: impl });
  const { settings, ...own } = ownProvenance({ withContext: true });
  assert.deepEqual([run.producer.settings_digest, run.producer.settings], [own.settings_digest, settings], "the reviewing process's own, kept in the record");
  const elsewhere = { plugin_version: '0.7.20', node_version: '22.1.0', settings_digest: 'abcdef0123456789' };
  const store = readTrainReviews(100, { file });
  const legacy = { ...trainRun({ store, reviewer: 'codex', results: RESULTS, to: TO, source: 'codex-train', runAt: '2026-10-15T02:00:00.000Z' }), producer: undefined };
  fs.writeFileSync(file, JSON.stringify({ ...store, runs: [{ ...store.runs[0], producer: elsewhere }, legacy] }));
  writes.length = 0;
  await recordTrainVerdicts({ train: 100, given: [parseTrainVerdict('C1=real')], file, recordImpl: impl });
  assert.deepEqual(writes, [
    { provenance: elsewhere, runs: [RUN_AT, RUN_AT], snapshot: [] },
    { provenance: { plugin_version: null, node_version: null, settings_digest: null }, runs: ['2026-10-15T02:00:00.000Z', '2026-10-15T02:00:00.000Z'], snapshot: [] },
  ]);
});
