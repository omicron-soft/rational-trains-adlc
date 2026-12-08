import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isPeak } from '../lib/deepseek.mjs';
import { buildCar, NEVER_AGAIN, noReviewNote } from '../car-report.mjs';
import { renderCarSummary, roundsByRule } from '../../quality/summary.mjs';
import { CAR_KEYS } from '../../lib/reviewers.mjs';
import { FIXTURE_TYPES } from '../../quality/check-views.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { OLD_CACHES } from '../../lib/files.mjs';

const tmp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

test("S2: v_cars and v_trains count every reviewer's findings", () => {
  const read = (view) => fs.readFileSync(path.join(systemRoot(), 'quality', 'views', `${view}.sql`), 'utf8');
  const cars = read('v_cars');
  const trains = read('v_trains');
  assert.ok(CAR_KEYS.includes('deepseek'));
  for (const key of CAR_KEYS) {
    for (const [col, field] of [['kept', 'kept'], ['real', 'verified_real'], ['false', 'verified_false']]) {
      assert.match(cars, new RegExp(`SUM\\(IF\\(reviewer = '${key}' AND round IS NOT NULL, ${field}, 0\\)\\) AS ${key}_${col},`), `v_cars ${key}_${col}`);
      const sum = trains.match(new RegExp(`SUM\\(([^\\n]*)\\) AS findings_${col},`))?.[1] ?? '';
      assert.ok(sum.includes(`IFNULL(${key}_${col}, 0)`), `v_trains findings_${col} adds ${key}`);
      assert.equal(FIXTURE_TYPES.cars[`${key}_${col}`], 'INT64', `check-views types ${key}_${col}`);
    }
  }
});

test('G1: two late reviews of one round both count toward the others’ overlaps', () => {
  const H1 = '1'.repeat(40);
  const HEAD = '9'.repeat(40);
  const dir = tmp('car-report-g1-');
  const before = process.env.XDG_CACHE_HOME;
  process.env.XDG_CACHE_HOME = dir;
  try {
    const reviews = path.join(dir, OLD_CACHES.reviews);
    fs.mkdirSync(reviews, { recursive: true });
    const sonnet = { ran: true, gate: 'PASS', kept: 2, real: 0, false: 0, design: 0, pending: 2, realCritical: 0, both: 0, seconds: 10, costUsd: 0.1 };
    const places = [{ id: 'S1', where: 'a.js:10', model: 'Sonnet', matched: false }, { id: 'S2', where: 'b.js:20', model: 'Sonnet', matched: false }];
    fs.writeFileSync(path.join(reviews, 'rounds-5.json'), JSON.stringify([{ head: H1, recordedAt: '2026-10-13T00:00:00.000Z', sonnet, places, findings: [], known: [] }]));
    const late = (title, where) => ({ head: H1, gate: 'PASS', kept: [{ severity: 'P2', title, where }], dropped: [], stray: [], knownIssues: [], seconds: 300, costUsd: 0.2 });
    fs.writeFileSync(path.join(reviews, `gemini-5-${H1}.json`), JSON.stringify(late('near S1', 'a.js:12')));
    fs.writeFileSync(path.join(reviews, `deepseek-5-${H1}.json`), JSON.stringify(late('near S2', 'b.js:22')));
    const none = path.join(dir, 'none.json');
    const now = path.join(dir, 's.json');
    fs.writeFileSync(now, JSON.stringify({ kind: 'claude-review', head: HEAD, gate: 'PASS (no findings)', kept: [], dropped: [], stray: [], knownIssues: [], changedRead: 1, readable: 1, seconds: 10, costUsd: 0.1 }));
    const car = buildCar({ pr: 5, view: { headRefName: 'feat/5-x', headRefOid: HEAD }, a: { sonnet: now, gemini: none, codex: none, deepseek: none, tests: none } });
    const round = car.rounds[0];
    assert.deepEqual([round.gemini.late, round.deepseek.late], [true, true]);
    assert.equal(round.sonnet.both, 2, 'S1 matched by Gemini and S2 by DeepSeek');
  } finally {
    if (before === undefined) delete process.env.XDG_CACHE_HOME;
    else process.env.XDG_CACHE_HOME = before;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('G2: a peak window across midnight, or ending at 00:00, is matched', () => {
  const late = { days: [1, 2, 3, 4, 5], utc: [['22:00', '02:00']] };
  // 2026-10-12 is a Monday; 2026-10-16 a Friday.
  assert.equal(isPeak('2026-10-12T23:00:00Z', late), true, 'Monday evening');
  assert.equal(isPeak('2026-10-13T01:00:00Z', late), true, "Tuesday's early hours, Monday's window");
  assert.equal(isPeak('2026-10-17T01:59:00Z', late), true, "Saturday's early hours, Friday's window");
  assert.equal(isPeak('2026-10-17T02:00:00Z', late), false);
  assert.equal(isPeak('2026-10-12T01:00:00Z', late), false, "Monday's early hours belong to Sunday, off-peak");
  assert.equal(isPeak('2026-10-12T21:59:00Z', late), false);
  const toMidnight = { days: [1, 2, 3, 4, 5], utc: [['20:00', '00:00']] };
  assert.equal(isPeak('2026-10-12T23:59:00Z', toMidnight), true);
  assert.equal(isPeak('2026-10-13T00:00:00Z', toMidnight), false);
  assert.equal(isPeak('2026-10-12T12:00:00Z', { days: [1], utc: [['00:00', '00:00']] }), true, 'the whole day');
  const own = { days: [1, 2, 3, 4, 5], utc: [['01:00', '04:00'], ['06:00', '10:00']] };
  assert.deepEqual(['00:59', '01:00', '03:59', '04:00', '06:00', '10:00'].map((t) => isPeak(`2026-10-13T${t}:00Z`, own)), [false, true, true, false, true, false]);
});

test('D1: the "run again" note never names DeepSeek', () => {
  assert.deepEqual(NEVER_AGAIN, ['deepseek', 'deepseek_agentic', 'gemini_toolless', 'kimi_agentic']);
  const failed = (gate) => ({ ran: true, gate });
  const round = { sonnet: failed('FAIL (exit 1)'), gemini: failed('FAIL (empty answer)'), deepseek: failed('FAIL (timed out after 25 min)') };
  assert.equal(noReviewNote(round, 1), 'no review happened on this commit: run Sonnet and Gemini again, once (the same round)');
  assert.equal(noReviewNote({ sonnet: failed('FAIL (exit 1)'), deepseek: failed('FAIL (rate limited (429))') }, 1), 'no review happened on this commit: run Sonnet again, once (the same round)');
  assert.equal(noReviewNote({ deepseek: failed('FAIL (not logged in: run deepseek-login)') }, 1), 'no review happened on this commit: run Sonnet again, once (the same round)');
});

test('D2: the car summary says the rule for every round-1-only reviewer', () => {
  const H1 = '1'.repeat(40);
  const H2 = '2'.repeat(40);
  const r = (round, head, reviewer) => ({ round: String(round), head, reviewer, gate: 'PASS', kept: '0', verified_real: '0', verified_false: '0', seconds: '60', cost_usd: '0.2', late: false });
  const reviews = [r(1, H1, 'sonnet'), r(1, H1, 'gemini'), r(1, H1, 'deepseek'), r(2, H2, 'sonnet')];
  assert.deepEqual(roundsByRule(reviews), [{ round: 2, head: H2, reviewer: 'gemini' }, { round: 2, head: H2, reviewer: 'deepseek' }]);
  assert.deepEqual(roundsByRule(reviews.filter((x) => x.reviewer !== 'deepseek')), [{ round: 2, head: H2, reviewer: 'gemini' }]);
  const body = renderCarSummary({ car: { pr: 864, car_issue: 847, state: 'OPEN' }, reviews });
  const rows = body.split('\n').filter((l) => /^\| 2 /.test(l)).map((l) => l.split('|').slice(1, 5).map((c) => c.trim()).join(' ; '));
  assert.deepEqual(rows, ['2 ; `2222222` ; DeepSeek ; not run (round 1 only)', '2 ; `2222222` ; Gemini ; not run (round 1 only)', '2 ; `2222222` ; Sonnet ; `PASS`']);
});
