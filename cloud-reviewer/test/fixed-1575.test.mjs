// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { buildCar, totalsOf } from '../car-report.mjs';
import { headRefusal } from '../lib/report-rounds.mjs';
import { answerOf, toJudge } from '../verify-findings.mjs';
import { reviewsHold } from '../lib/ladder.mjs';
import { parseE2eVerdict } from '../lib/report-e2e.mjs';
import { parseVerdict } from '../lib/report-findings.mjs';
import { execution, recordAuthor } from '../../lib/execution-identity.mjs';
import { reviewsDir } from '../../lib/reviewers.mjs';
import { findingRows } from '../../quality/reviews.mjs';
import { reviewsRefusal } from '../../train/queue-reviews.mjs';

const [H1, H2, H3, H4] = ['1', '2', '3', '4'].map((c) => c.repeat(40));
const DEV = execution('claude-code', '82cb2feb-6802-4866-aa0e-88954db14d38', 'ad288cbf85721a5fc');
const VERIFIER = execution('claude-code', '5e1f0000-0000-4000-8000-000000000001', null, 'claude-sonnet-5-5');

function inCache(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fixed-1575-'));
  const before = process.env.XDG_CACHE_HOME;
  process.env.XDG_CACHE_HOME = dir;
  try {
    return fn(dir);
  } finally {
    if (before === undefined) delete process.env.XDG_CACHE_HOME;
    else process.env.XDG_CACHE_HOME = before;
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const counts = (rounds) => {
  const t = totalsOf(rounds).sonnet;
  const rows = findingRows({ pr: 75, rounds, recordedAt: 't' });
  return { real: t.real, realCritical: t.realCritical, false: t.false, kept: t.kept, rows: rows.map((r) => [r.finding_id, r.verdict]) };
};

const GUARD = { severity: 'P1', title: 'the guard is gone', where: 'a.js:1', text: 'a.js:1 lost its guard' };
const sonnetResult = (dir, head, kept = []) => {
  const file = path.join(dir, `sonnet-${head.slice(0, 1)}.json`);
  fs.writeFileSync(file, JSON.stringify({ kind: 'claude-review', model: 'claude-sonnet-5-5', head, gate: kept.length ? 'FAIL (1 critical finding)' : 'PASS (no findings)', kept, dropped: [], stray: [], changedRead: 1, readable: 1, seconds: 60 }));
  return file;
};

// protects: a fix recorded by turning `real` into `fixed`, which would drop the car's real findings from every count (#1575, G5)
test('#1575 `--verdict R2S1=fixed` records the fix beside `real`: the head, the verifier, the time; the counts stay', () =>
  inCache((dir) => {
    fs.mkdirSync(reviewsDir(), { recursive: true });
    recordAuthor(1575, DEV);
    const none = path.join(dir, 'none.json');
    const s1 = sonnetResult(dir, H1);
    const s2 = sonnetResult(dir, H2, [GUARD]);
    const commits = [H1, H2, H3, H4].map((oid) => ({ oid }));
    const view = (head) => ({ headRefName: 'feat/1575-verified-fixed-p1', headRefOid: head, title: 'x (#1575)', commits });
    const car = (head, sonnet, verdict = []) => buildCar({ pr: 75, view: view(head), a: { sonnet, gemini: none, codex: none, tests: none, verdict, by: VERIFIER }, at: '2026-11-23T10:00:00.000Z', last: 2 });
    const keep = (c) => {
      fs.writeFileSync(c.files.rounds, JSON.stringify(c.rounds));
      fs.writeFileSync(c.files.verdicts, JSON.stringify(c.store));
      return c;
    };
    keep(car(H1, s1));
    const judged = keep(car(H2, s2, ['S1=real:a.js:1 has no guard']));
    assert.equal(reviewsHold({ rounds: judged.rounds, head: H3, lastRound: 2 }).startsWith('round 2, the last, has a verified real P1 not verified fixed at 3333333: R2S1;'), true);
    const before = counts(judged.rounds);
    assert.deepEqual(before, { real: 1, realCritical: 1, false: 0, kept: 1, rows: [['S1', 'real']] });

    const fixed = keep(car(H3, s2, ['R2S1=fixed:a.js:1 checks the guard again']));
    const f = fixed.rounds[1].findings[0];
    assert.deepEqual([f.verdict, f.note, f.by.id], ['real', 'a.js:1 has no guard', VERIFIER.id], 'the verdict and its verifier stay');
    assert.deepEqual(f.fixed, { head: H3, at: '2026-11-23T10:00:00.000Z', note: 'a.js:1 checks the guard again', by: VERIFIER });
    assert.deepEqual(counts(fixed.rounds), before);
    assert.equal(reviewsHold({ rounds: fixed.rounds, head: H3, lastRound: 2 }), null);
    assert.match(String(reviewsHold({ rounds: fixed.rounds, head: H4, lastRound: 2 })), /not verified fixed at 4444444: R2S1;/, 'a commit after the re-read wants it again');
    assert.match(String(reviewsRefusal({ pr: 75, head: H4, file: fixed.files.rounds, lastRound: () => 2 })), /do not let it merge: round 2, the last, has a verified real P1 not verified fixed at 4444444: R2S1; .*fixes at this head, verified by a session that did not write the car \(verify-findings\.mjs --pr 75 --post, #1574, #1575\)/);
    assert.equal(reviewsRefusal({ pr: 75, head: H3, file: fixed.files.rounds, lastRound: () => 2 }), null);
    assert.match(fixed.body, /\| R2S1 \| 2 \/ 2 \| Sonnet \| P1 \| .* \| real: a\.js:1 has no guard · fixed at `3333333`, verified by `claude-code:5e1f0000` on `claude-sonnet-5-5` \|/);
    assert.deepEqual(car(H3, s2).rounds[1].findings[0].fixed?.head, H3, 'a repost keeps the fix');

    assert.throws(() => car(H2, s2, ['S1=fixed']), /S1: a fix is recorded for a finding of an earlier commit/);
    fs.writeFileSync(judged.files.rounds, JSON.stringify(judged.rounds.map((r) => ({ ...r, findings: (r.findings ?? []).map((x) => ({ ...x, verdict: 'pending' })) }))));
    fs.writeFileSync(judged.files.verdicts, '{}');
    assert.throws(() => car(H3, s2, ['R2S1=fixed']), /R2S1 is pending, not real/);
  }));

// protects: a late review's last-round P1 that no fix could release, its `fixed` refused with the whole verifier run (PR #1610's S1)
test("#1575 a late review's real P1 in the last round takes its fix through the verdict store", () =>
  inCache((dir) => {
    const reviews = reviewsDir();
    fs.mkdirSync(reviews, { recursive: true });
    recordAuthor(1575, DEV);
    const none = path.join(dir, 'none.json');
    const sonnet = (head) => {
      const file = path.join(dir, `sonnet-${head.slice(0, 1)}.json`);
      fs.writeFileSync(file, JSON.stringify({ kind: 'claude-review', model: 'claude-sonnet-5-5', head, gate: 'PASS (no findings)', kept: [], dropped: [], stray: [], changedRead: 1, readable: 1, seconds: 60 }));
      return file;
    };
    fs.writeFileSync(path.join(reviews, `gemini-75-${H2}.json`), JSON.stringify({ head: H2, gate: 'FAIL (1 critical finding)', kept: [{ severity: 'P1', title: 'the rate is unchecked', where: 'b.js:9' }], dropped: [], stray: [], changedRead: 1, readable: 1 }));
    const view = (head) => ({ headRefName: 'feat/1575-verified-fixed-p1', headRefOid: head, title: 'x (#1575)', commits: [H1, H2, H3].map((oid) => ({ oid })) });
    const car = (head, s, verdict = []) => {
      const c = buildCar({ pr: 75, view: view(head), a: { sonnet: s, gemini: none, codex: none, tests: none, verdict, by: VERIFIER }, at: 'now', last: 2 });
      fs.writeFileSync(c.files.rounds, JSON.stringify(c.rounds));
      fs.writeFileSync(c.files.verdicts, JSON.stringify(c.store));
      return c;
    };
    car(H1, sonnet(H1));
    const s2 = sonnet(H2);
    car(H2, s2);
    const real = car(H3, s2, ['R2G1=real:b.js:9 reads the rate unchecked']);
    assert.match(String(reviewsHold({ rounds: real.rounds, head: H3, lastRound: 2 })), /not verified fixed at 3333333: R2G1;/);
    const fixed = car(H3, s2, ['R2G1=fixed:b.js:9 checks the rate']);
    assert.deepEqual([fixed.rounds[1].lateFindings[0].verdict, fixed.rounds[1].lateFindings[0].fixed.head, fixed.store.R2G1.verdict], ['real', H3, 'real']);
    assert.equal(reviewsHold({ rounds: fixed.rounds, head: H3, lastRound: 2 }), null);
    assert.equal(car(H3, s2).rounds[1].lateFindings[0].fixed?.head, H3, 'a repost keeps the fix');
  }));

// protects: [1819-f12fcb] a fix proof outliving a later explicit verdict on its finding, so a re-judged P1 stays released (#1605)
test('[1819-f12fcb] an explicit verdict, real again included, takes the fix proof from the saved round and the store; a repost keeps it', () =>
  inCache((dir) => {
    const reviews = reviewsDir();
    fs.mkdirSync(reviews, { recursive: true });
    recordAuthor(1605, DEV);
    const none = path.join(dir, 'none.json');
    fs.writeFileSync(path.join(reviews, `gemini-76-${H2}.json`), JSON.stringify({ head: H2, gate: 'FAIL (1 critical finding)', kept: [{ severity: 'P1', title: 'the rate is unchecked', where: 'b.js:9' }], dropped: [], stray: [], changedRead: 1, readable: 1 }));
    const view = (head) => ({ headRefName: 'fix/1605-rejudged-p1', headRefOid: head, title: 'x (#1605)', commits: [H1, H2, H3].map((oid) => ({ oid })) });
    const car = (head, s, verdict = []) => {
      const c = buildCar({ pr: 76, view: view(head), a: { sonnet: s, gemini: none, codex: none, tests: none, verdict, by: VERIFIER }, at: '2026-11-30T10:00:00.000Z', last: 2 });
      fs.writeFileSync(c.files.rounds, JSON.stringify(c.rounds));
      fs.writeFileSync(c.files.verdicts, JSON.stringify(c.store));
      return c;
    };
    car(H1, sonnetResult(dir, H1));
    const s2 = sonnetResult(dir, H2, [GUARD]);
    car(H2, s2, ['S1=real:a.js:1 has no guard']);
    car(H3, s2, ['R2G1=real:b.js:9 reads the rate unchecked']);
    const fixed = car(H3, s2, ['R2S1=fixed:a.js:1 checks the guard', 'R2G1=fixed:b.js:9 checks the rate']);
    assert.equal(reviewsHold({ rounds: fixed.rounds, head: H3, lastRound: 2 }), null);
    const kept = car(H3, s2);
    assert.deepEqual([kept.rounds[1].findings[0].fixed?.head, kept.rounds[1].lateFindings[0].fixed?.head, kept.store.R2G1.fixed?.head], [H3, H3, H3], 'a repost keeps each proof');

    const again = car(H3, s2, ['R2S1=real:a.js:1 has no guard', 'R2G1=real:b.js:9 reads the rate unchecked']);
    assert.deepEqual([again.rounds[1].findings[0].verdict, again.rounds[1].findings[0].fixed, again.rounds[1].lateFindings[0].fixed, again.store.R2G1.fixed, again.store.S1.fixed], ['real', undefined, undefined, undefined, undefined]);
    assert.match(String(reviewsHold({ rounds: again.rounds, head: H3, lastRound: 2 })), /^round 2, the last, has a verified real P1 not verified fixed at 3333333: R2S1, R2G1;/);
    assert.match(String(reviewsRefusal({ pr: 76, head: H3, file: again.files.rounds, lastRound: () => 2 })), /^the reviews of PR #76 do not let it merge: round 2, the last, has a verified real P1 not verified fixed at 3333333: R2S1, R2G1;/);
    assert.equal(car(H3, s2).rounds[1].findings[0].fixed, undefined, 'a repost brings no proof back');
    const refixed = car(H3, s2, ['R2S1=fixed:a.js:1 checks the guard, read again', 'R2G1=fixed:b.js:9 checks the rate, read again']);
    assert.equal(reviewsHold({ rounds: refixed.rounds, head: H3, lastRound: 2 }), null, 'until its fix is verified again');
  }));

// protects: a push during the re-read recording a fix at a commit the verifier never read (PR #1610's C1)
test('#1575 verdicts given at a head the PR has moved past are refused', () => {
  assert.doesNotThrow(() => headRefusal(undefined, H3));
  assert.doesNotThrow(() => headRefusal(H3, H3));
  assert.throws(() => headRefusal(H3, H4), /given at 3333333, and the PR's head is 4444444 now: nothing recorded/);
});

// protects: the e2e verdicts, which share the findings' words, taking `fixed` with them (#1575)
test('#1575 `fixed` is a finding\'s fix, never an end-to-end verdict', () => {
  assert.deepEqual(parseVerdict('R2S1=fixed:a.js:1'), ['R2S1', { verdict: 'fixed', note: 'a.js:1' }]);
  assert.throws(() => parseE2eVerdict('dividends=fixed'), /the verdict one of real, false, design, test, unchecked/);
});

// protects: the re-read never handed to the verifier, or its `real` overwriting the finding's own evidence (#1575)
test("#1575 the verifier is handed the last round's real P1 again at the new head, and only its `fixed` is taken", () => {
  const p1 = { id: 'S1', model: 'Sonnet', kind: 'kept', severity: 'P1', title: 't', where: 'a.js:1', verdict: 'real', by: VERIFIER, also: [] };
  const car = { now: { sonnet: { ran: false } }, rows: [], known: [], late: [], rounds: [{ head: H1, findings: [] }, { head: H2, findings: [p1] }] };
  const saved = [{ head: H1 }, { head: H2 }];
  assert.deepEqual(toJudge(car, H3, [DEV], { saved }), []);
  assert.deepEqual(toJudge(car, H3, [DEV], { saved, fixes: ['R2S1'] }).map((x) => [x.id, x.fix]), [['R2S1', true]]);
  const answer = (verdict) => `\`\`\`json\n[{"id":"R2S1","verdict":"${verdict}","note":"a.js:1 checks it"}]\n\`\`\`\n`;
  assert.deepEqual(answerOf(answer('fixed'), ['R2S1'], ['R2S1']), ['R2S1=fixed:a.js:1 checks it']);
  assert.deepEqual(answerOf(answer('real'), ['R2S1'], ['R2S1']), []);
  assert.deepEqual(answerOf(answer('fixed'), ['R2S1']), [], 'no fix where none was asked');
});
