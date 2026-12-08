// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { buildCar } from '../car-report.mjs';
import { findingRows } from '../../quality/reviews.mjs';
import { readTrainReviews, recordTrainReview } from '../../quality/train-reviews.mjs';
import { backfillTrain, readData, trainStore } from '../../quality/backfill-train-reviews.mjs';
import { briefLines, codexOf, trainReviewsLine } from '../../train/watch/train-status-brief.mjs';
import { ownLines, saidLine } from '../../train/head-lines.mjs';
import { productRoot, systemRoot } from '../../lib/system-root.mjs';
import { OLD_CACHES } from '../../lib/files.mjs';

const root = productRoot();
const tmpDir = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

function statusRead(here) {
  const src = fs.readFileSync(path.join(systemRoot(), 'train/watch/train-watch'), 'utf8').split('\n');
  const line = src.find((l) => l.includes('train-status-brief.mjs') && l.includes('LAST_STATUS=$NOW'));
  assert.ok(line, "train-watch's live loop reads the status in the background");
  const script = `HERE='${here}'; STATUSOUT='${here}/status'; : > "$STATUSOUT"; N=988; COLS=81; NOW=100; LAST_STATUS=0\n${line}\nwait\n`;
  return spawnSync('bash', ['-c', script], { encoding: 'utf8', timeout: 30_000 });
}

test('#1042 C8: the live view reads the status file its background read wrote', () => {
  const here = tmpDir('watch-1042-');
  try {
    fs.writeFileSync(path.join(here, 'train-status-brief.mjs'), "console.log(['NOW', `Now: train #${process.argv[2]} at ${process.argv[process.argv.indexOf('--cols') + 1]} columns`].join('\\t'));\n");
    const r = statusRead(here);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(fs.readFileSync(path.join(here, 'status'), 'utf8'), 'NOW\tNow: train #988 at 80 columns\n');
    assert.deepEqual(fs.readdirSync(here).filter((n) => n.startsWith('status.')), [], 'no temporary file is left');
  } finally {
    fs.rmSync(here, { recursive: true, force: true });
  }
});

test('#1042 C2: the backfill merges into the record, and what it writes is the merged record', async () => {
  const dir = tmpDir('backfill-1042-');
  const file = path.join(dir, 'train-702.json');
  try {
    const data = readData();
    const t702 = JSON.parse(JSON.stringify(data.trains.find((t) => t.train === 702)));
    for (const f of t702.runs[0].findings.filter((x) => x.pr === 973)) Object.assign(f, { verdict: null, note: null, evidence: null, source: null, triageSeverity: undefined, why: 'no verdict found' });
    const first = await backfillTrain(trainStore(t702), { file, recordImpl: async () => ({ ok: true }) });
    assert.equal(first.written.ok, true);
    const head = t702.runs[0].prs.find((p) => p.pr === 973).head;
    await recordTrainReview({ train: 702, reviewer: 'deepseek', results: [{ pr: 973, head, kept: [{ severity: 'P2', title: 'the same', where: t702.runs[0].findings.find((f) => f.pr === 973).where }] }], runAt: '2026-10-16T01:00:00.000Z', file, recordImpl: async () => ({ ok: true }) });
    const judged = readTrainReviews(702, { file });
    judged.runs[0].findings.find((f) => f.id === 'C6').verdict = 'false';
    fs.writeFileSync(file, JSON.stringify(judged));

    const fixed = JSON.parse(JSON.stringify(t702));
    Object.assign(fixed.runs[0].findings.filter((f) => f.pr === 973)[0], { verdict: 'real', why: undefined, note: 'fixed in #976' });
    const sent = [];
    await backfillTrain(trainStore(fixed), { file, recordImpl: async (rows) => (sent.push(rows), { ok: true }) });

    const kept = readTrainReviews(702, { file });
    assert.deepEqual(kept.runs.map((r) => r.reviewer), ['codex', 'deepseek'], 'the later run survives');
    const codex = kept.runs[0].findings;
    assert.equal(codex.find((f) => f.id === 'C5').verdict, 'real', "the data file's correction is in the record");
    assert.equal(codex.find((f) => f.id === 'C6').verdict, 'false', 'a verdict the data file never had is not taken back');
    assert.deepEqual(kept.runs[1].findings[0].also, ['C5'], 'relinked');
    const rows = sent.at(-1).findings;
    assert.deepEqual(rows.filter((f) => ['C5', 'C6', 'D1'].includes(f.finding_id)).map((f) => [f.finding_id, f.verdict]), [['C5', 'real'], ['C6', 'false'], ['D1', 'pending']]);
    assert.ok(sent.at(-1).review_runs.some((r) => r.reviewer === 'deepseek'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('#1042 C3: two late reviews of one round see each other', () => {
  const H1 = '1'.repeat(40);
  const HEAD = 'abc1234def5678abc1234def5678abc1234def56';
  const dir = tmpDir('car-report-1042-');
  const before = process.env.XDG_CACHE_HOME;
  process.env.XDG_CACHE_HOME = dir;
  try {
    const reviews = path.join(dir, OLD_CACHES.reviews);
    fs.mkdirSync(reviews, { recursive: true });
    const stats = { ran: true, gate: 'PASS', kept: 1, real: 1, false: 0, design: 0, pending: 0, realCritical: 0, both: 0, seconds: 10, costUsd: 0.1 };
    fs.writeFileSync(path.join(reviews, 'rounds-9.json'), JSON.stringify([{ head: H1, recordedAt: '2026-10-15T00:00:00.000Z', sonnet: stats, places: [{ id: 'S1', where: 's.js:1', model: 'Sonnet', matched: false }], findings: [], known: [] }]));
    const late = (where) => ({ model: 'deepseek-v4-pro', effort: 'high', head: H1, gate: 'FAIL (1 critical finding)', kept: [{ severity: 'P2', title: 'the shared one', where }], dropped: [], stray: [], knownIssues: [], changedRead: 1, readable: 1, seconds: 60, costUsd: 0.05 });
    fs.writeFileSync(path.join(reviews, `deepseek-9-${H1}.json`), JSON.stringify(late('g.js:12')));
    fs.writeFileSync(path.join(reviews, `deepseek_agentic-9-${H1}.json`), JSON.stringify({ ...late('g.js:14'), harness: 'agentic' }));
    const none = path.join(dir, 'none.json');
    const sonnet = path.join(dir, 's.json');
    fs.writeFileSync(sonnet, JSON.stringify({ kind: 'claude-review', model: 'claude-sonnet-5-5', head: HEAD, gate: 'PASS', kept: [], dropped: [], stray: [], knownIssues: [], changedRead: 1, readable: 1, seconds: 30, costUsd: 0.1 }));
    const car = buildCar({ pr: 9, view: { headRefName: 'fix/9-x', headRefOid: HEAD }, a: { sonnet, gemini: none, codex: none, deepseek: none, deepseek_agentic: none, gemini_toolless: none, tests: none, verdict: ['R1D1=real:fixed', 'R1A1=real:fixed'] } });
    assert.deepEqual(car.lateRows.map((r) => [r.id, r.also]), [['R1D1', ['R1A1']], ['R1A1', ['R1D1']]]);
    const round = car.rounds[0];
    assert.deepEqual([round.deepseek.both, round.deepseek_agentic.both], [1, 1], 'same_place for each');
    assert.equal(round.sonnet.both, 0, "Sonnet's place was matched by neither");
    const rows = findingRows({ pr: 9, rounds: car.rounds, late: car.lateRows });
    assert.deepEqual(rows.map((r) => [r.finding_id, r.overlap_ids]), [['R1D1', ['R1A1']], ['R1A1', ['R1D1']]]);
    const shared = (f) => rows.some((o) => o.reviewer !== f.reviewer && o.verdict !== 'false' && (f.overlap_ids.includes(o.finding_id) || o.overlap_ids.includes(f.finding_id)));
    assert.equal(rows.filter((f) => f.verdict === 'real' && !shared(f)).length, 0, 'unique for neither');
  } finally {
    if (before === undefined) delete process.env.XDG_CACHE_HOME;
    else process.env.XDG_CACHE_HOME = before;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('#1042 C10: a partly priced train-wide review keeps its "unpriced"', () => {
  const partly = codexOf('### DeepSeek train review\n\nKept findings: 2 (critical: 0) · dropped by the quote gate: 0 · 300s · tokens 9 in (0 cached), 9 out · ~$0.42 + 1 PR unpriced · priced at off-peak ×2, unpriced ×1\n', 1034);
  assert.equal(partly.cost, '0.42 + 1 PR unpriced');
  assert.match(trainReviewsLine({ deepseek: partly }), /DeepSeek over the whole train: kept 2, of them critical 0 · \$0\.42 \+ 1 PR unpriced/);
  assert.equal(codexOf('Kept findings: 1 (critical: 0) · ~$1.10 + 2 PRs unpriced\n', 1).cost, '1.10 + 2 PRs unpriced');
  assert.equal(codexOf('Kept findings: 3 (critical: 1) · ~$2.10\n', 1).cost, '2.10');
  assert.equal(codexOf('Kept findings: 1 (critical: 0) · 9s · cost unknown\n\n#### PR #5: x · ~$0.10\n', 1).cost, null);
});

test('#1042 C6: a fence closed at any indent closes', () => {
  const body = ['10. An example:', '    ```', '    **Lanes:** 9', '    ```', '11. ```', '    **Lanes:** 8', '    ```', '**Lanes:** 2'].join('\n');
  assert.equal(saidLine(body, 'Lanes'), '2');
  assert.deepEqual(ownLines(body).map(([, l]) => l), ['10. An example:', '**Lanes:** 2']);
  assert.equal(saidLine(['11. ````', '    ```', '    ~~~~', '**Lanes:** 3'].join('\n'), 'Lanes'), null, 'a shorter or other fence does not close it');
  assert.equal(saidLine(['```', '1. step', '    ```', '    code', '    ```', '**Lanes:** 9', '```', '**Lanes:** 2'].join('\n'), 'Lanes'), '2');
  assert.equal(saidLine('```\n    ```\n**Lanes:** 2\n```', 'Lanes'), null, 'a bare fence closes three spaces in at most (DeepSeek agentic A1 on #1044)');
  assert.equal(saidLine(['- ```','      ```', '  **Lanes:** 7', '  ```', '**Lanes:** 4'].join('\n'), 'Lanes'), '4', "a bullet's fence closes at its content's indent, not six spaces in");
});

// protects: the brief names the close-out reviewers the setting turns on, Claude among them, and no other unposted (#185)
test('#1705 #185: the status brief shows each close-out reviewer the setting names, in its order', () => {
  const waiting = '– (it reads the train once, at the close-out)';
  assert.equal(trainReviewsLine({}, { on: ['codex'] }), `Codex over the whole train: ${waiting}`);
  assert.equal(trainReviewsLine({}, { on: ['deepseek', 'codex'], read: false, step: 'done' }).split(' · ')[0], "DeepSeek over the whole train: unread (the close-out issue's comments could not be read)");
  const posted = codexOf('### DeepSeek train review\n\nKept findings: 2 (critical: 0) · ~$0.42\n', 1034);
  assert.equal(trainReviewsLine({ deepseek: posted }, { on: ['codex'] }), `Codex over the whole train: ${waiting} · DeepSeek over the whole train: kept 2, of them critical 0 · $0.42 · triage on #1034`, 'a posted review is shown, on or not');
  assert.equal(trainReviewsLine({}), `Codex over the whole train: ${waiting} · DeepSeek over the whole train: ${waiting} · Claude over the whole train: ${waiting}`, 'unread setting: every one');
  assert.equal(briefLines({ closeoutReviewers: ['codex'] }).find((l) => l.startsWith('CODEX\t')), `CODEX\tCodex over the whole train: ${waiting}`);
  const claude = codexOf('### Claude train review (claude-opus-5-5, xhigh): 2 PRs, abc1234\n\nKept findings: 1 (critical: 0) · ~$0.50\n| #1021 | x | 1 |\n', 1034);
  assert.equal(trainReviewsLine({ claude }, { on: ['claude'] }), 'Claude over the whole train: kept 1, of them critical 0 · $0.50 · triage on #1034');
  assert.equal(briefLines({ claude, closeoutReviewers: ['claude'] }).find((l) => l.startsWith('CODEX\t')), 'CODEX\tClaude over the whole train: kept 1, of them critical 0 · $0.50 · triage on #1034');
});
