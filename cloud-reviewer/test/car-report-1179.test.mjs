import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildCar, saveEarlierRounds } from '../car-report.mjs';

const H1 = '1'.repeat(40);
const H2 = '2'.repeat(40);
const sonnetAt = (head, extra = {}) => ({ kind: 'claude-review', model: 'claude-sonnet-5-5', effort: 'high', head, gate: 'PASS (no findings)', kept: [], dropped: [], stray: [], knownIssues: [], changedRead: 1, readable: 1, seconds: 60, costUsd: 0.2, ...extra });
const geminiAt = (head, extra = {}) => ({ kind: 'gemini-review', head, gate: 'PASS', kept: [{ severity: 'P2', title: 'a gemini one', where: 'b.js:2' }], dropped: [], stray: [], changedRead: 1, diffFiles: 1, seconds: 300, costUsd: 0.9, ...extra });
const ran = (extra = {}) => ({ ran: true, gate: 'PASS', kept: 0, real: 0, false: 0, design: 0, pending: 0, realCritical: 0, both: 0, seconds: 60, costUsd: 0.2, ...extra });
const view = { headRefName: 'fix/1179-x', headRefOid: H2, title: 'x (#1179)', commits: [{ oid: H1 }, { oid: H2 }] };

function withCache(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'car-report-1179-'));
  const before = process.env.XDG_CACHE_HOME;
  process.env.XDG_CACHE_HOME = dir;
  const reviews = path.join(dir, 'rt-reviews');
  fs.mkdirSync(reviews, { recursive: true });
  try {
    return fn(reviews, dir);
  } finally {
    if (before === undefined) delete process.env.XDG_CACHE_HOME;
    else process.env.XDG_CACHE_HOME = before;
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
const put = (file, value) => fs.writeFileSync(file, JSON.stringify(value));

test("a late rerun's R1G1 is the rerun's row, not the failed run's saved G1", () => {
  withCache((reviews) => {
    const failed = ran({ gate: 'FAIL (reviewed without reading any file)', changedRead: 0, kept: 1, pending: 1 });
    const oldG1 = { id: 'G1', model: 'Gemini', kind: 'kept', severity: 'P2', title: 'the failed run claim', where: 'old.js:9', verdict: 'pending', note: '', also: ['S1'] };
    const s1 = { id: 'S1', model: 'Sonnet', kind: 'kept', severity: 'P2', title: 'a sonnet one', where: 'old.js:10', verdict: 'pending', note: '', also: ['G1'] };
    put(path.join(reviews, 'rounds-1179.json'), [
      {
        head: H1,
        recordedAt: '2026-10-16T00:00:00.000Z',
        sonnet: ran({ kept: 1, pending: 1, both: 1 }),
        gemini: failed,
        places: [
          { id: 'S1', model: 'Sonnet', where: 'old.js:10', matched: true },
          { id: 'G1', model: 'Gemini', where: 'old.js:9', matched: true },
        ],
        findings: [s1, oldG1],
        known: [],
      },
    ]);
    put(path.join(reviews, `gemini-1179-${H1}.json`), geminiAt(H1));
    const car = buildCar({ pr: 1179, view, a: { verdict: ['R1G1=real:read b.js:2'] } });
    const round = car.rounds.find((r) => r.head === H1);
    assert.equal(car.lateRows.find((r) => r.id === 'R1G1')?.verdict, 'real', "the rerun's row takes the verdict");
    assert.equal(car.lateRows.find((r) => r.id === 'R1G1')?.title, 'a gemini one');
    assert.deepEqual(round.findings.map((f) => f.id), ['S1'], "the failed run's findings leave its round");
    assert.deepEqual((round.places ?? []).map((p) => p.id), ['S1'], 'and its places');
    assert.equal(round.findings[0].also.length, 0, "Sonnet's overlap with the failed run is gone");
    assert.equal(round.sonnet.both, 0);
    assert.equal(car.body.split('\n').filter((l) => l.startsWith('| R1G1 |')).length, 1, 'R1G1 names one row in the report');
    assert.doesNotMatch(car.body, /the failed run claim/);
  });
});

test("a bare id of a saved earlier round's finding resolves to its R<n> id", () => {
  withCache((reviews) => {
    const s1 = { id: 'S1', model: 'Sonnet', kind: 'kept', severity: 'P2', title: 'a sonnet one', where: 'a.js:1', verdict: 'pending', note: '', also: [] };
    put(path.join(reviews, 'rounds-1179.json'), [{ head: H1, recordedAt: '2026-10-16T00:00:00.000Z', sonnet: ran({ kept: 1, pending: 1 }), findings: [s1], known: [] }]);
    fs.mkdirSync(path.join(reviews, 'sonnet-1179', 'pr-1179'), { recursive: true });
    put(path.join(reviews, 'sonnet-1179', 'pr-1179', 'result.json'), sonnetAt(H1, { gate: 'PASS', kept: [{ severity: 'P2', title: 'a sonnet one', where: 'a.js:1' }] }));
    const car = buildCar({ pr: 1179, view, a: { verdict: ['S1=real:read a.js:1'] } });
    const round = car.rounds.find((r) => r.head === H1);
    assert.equal(round.findings[0].verdict, 'real');
    assert.equal(car.store.R1S1?.verdict, 'real');
    assert.equal(round.sonnet.real, 1);
  });
});

test("a verdict given to a failed run's finding follows it to the rerun's identical row", () => {
  withCache((reviews) => {
    const failed = ran({ gate: 'FAIL (reviewed without reading any file)', changedRead: 0, kept: 2, real: 1, false: 1 });
    const same = { id: 'G2', model: 'Gemini', kind: 'kept', severity: 'P2', title: 'a gemini one', where: 'b.js:2', verdict: 'real', note: 'fixed in abc1234', also: [] };
    const other = { id: 'G1', model: 'Gemini', kind: 'kept', severity: 'P2', title: 'only the failed run said this', where: 'c.js:3', verdict: 'false', note: 'no', also: [] };
    put(path.join(reviews, 'rounds-1179.json'), [{ head: H1, recordedAt: '2026-10-16T00:00:00.000Z', sonnet: ran(), gemini: failed, findings: [other, same], known: [] }]);
    put(path.join(reviews, `gemini-1179-${H1}.json`), geminiAt(H1, { kept: [{ severity: 'P2', title: 'a gemini one', where: 'b.js:2' }, { severity: 'P2', title: 'a new one', where: 'd.js:4' }] }));
    const car = buildCar({ pr: 1179, view });
    const byId = Object.fromEntries(car.lateRows.map((r) => [r.id, r]));
    assert.equal(byId.R1G1.verdict, 'real', 'the same finding keeps its verdict under its new id');
    assert.equal(byId.R1G1.note, 'fixed in abc1234');
    assert.equal(byId.R1G2.verdict, 'pending', 'a finding only the rerun made is judged afresh');
    assert.equal(car.rounds.find((r) => r.head === H1).gemini.real, 1);
    assert.equal(car.store.R1G1?.verdict, 'real', 'kept in the store, so the next report has it');
    const again = buildCar({ pr: 1179, view, a: { verdict: ['R1G1=false:not after all'] } });
    assert.equal(again.lateRows.find((r) => r.id === 'R1G1').verdict, 'false');
    const H3 = '3'.repeat(40);
    const later = { ...view, headRefOid: H3, commits: [{ oid: H1 }, { oid: H2 }, { oid: H3 }] };
    put(path.join(reviews, `sonnet-1179-${H2}.json`), sonnetAt(H2));
    assert.deepEqual(saveEarlierRounds({ pr: 1179, view: later }), [H2]);
    const saved = JSON.parse(fs.readFileSync(path.join(reviews, 'rounds-1179.json'), 'utf8'));
    assert.deepEqual(saved.find((r) => r.head === H1).findings, [], "the failed run's findings left the saved round");
    assert.equal(JSON.parse(fs.readFileSync(path.join(reviews, 'verdicts-1179.json'), 'utf8')).R1G1?.verdict, 'real');
    assert.equal(buildCar({ pr: 1179, view: later }).lateRows.find((r) => r.id === 'R1G1').verdict, 'real');
  });
});
