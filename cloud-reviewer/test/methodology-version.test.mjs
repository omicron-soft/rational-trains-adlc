import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { METHOD_FILES, METHOD_FINGERPRINT, methodFingerprint, METHODOLOGY_VERSION, methodologyVersion, TRIAGE } from '../../lib/methodology.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { LATE_COLUMNS, recordLate, refusedField } from '../../quality/record.mjs';
import { findingRows, reviewRunRows } from '../../quality/reviews.mjs';
import { modelStats, recordCar } from '../car-report.mjs';

const HEAD = 'a'.repeat(40);
const AT = '2026-11-09T12:00:00.000Z';

function copyOfMethod() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'method-44-'));
  for (const name of [...METHOD_FILES, TRIAGE.file]) fs.cpSync(path.join(systemRoot(), name), path.join(root, name), { recursive: true });
  return root;
}

// protects: a method file changed without its version moving, which would stamp two methods alike
test('the pinned fingerprint is the method files as they are', () => {
  assert.equal(methodFingerprint(), METHOD_FINGERPRINT, `the review method's files changed: give lib/methodology.mjs the next METHODOLOGY_VERSION, or, when the method is the same, the fingerprint ${methodFingerprint()}`);
  assert.equal(methodologyVersion(), METHODOLOGY_VERSION);
});

// protects: a checkout whose prompt, gate or triage differs from the pinned one still stamping the pinned version
test('the version only where the files are the pinned ones; null otherwise', () => {
  const root = copyOfMethod();
  try {
    assert.equal(methodologyVersion(root), METHODOLOGY_VERSION);
    const skill = path.join(root, TRIAGE.file);
    const text = fs.readFileSync(skill, 'utf8');
    fs.writeFileSync(skill, text.replace(/\n/g, '\r\n'));
    assert.equal(methodologyVersion(root), METHODOLOGY_VERSION, 'line endings are not the method');
    fs.writeFileSync(skill, `${text}\nAnother section's words.\n`.replace('## 1.', '## 1. Changed:'));
    assert.equal(methodologyVersion(root), METHODOLOGY_VERSION, 'the skill outside its triage section is not the method');
    fs.writeFileSync(skill, text.replace(TRIAGE.from, `${TRIAGE.from}\n\nA new rule.`));
    assert.equal(methodologyVersion(root), null);
    fs.writeFileSync(skill, text);
    const task = path.join(root, 'prompts/review/task.txt');
    fs.appendFileSync(task, 'Report P3 too.\n');
    assert.equal(methodologyVersion(root), null);
    fs.rmSync(task);
    assert.equal(methodologyVersion(root), null, 'a missing file');
    assert.equal(methodologyVersion(path.join(root, 'none')), null);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

const stamped = { head: HEAD, gate: 'PASS', kept: [{}], dropped: [], model: 'claude-sonnet-5-5', methodologyVersion: '1' };
const legacy = { head: HEAD, gate: 'PASS', kept: [{}], dropped: [], model: 'gemini-3.1-pro' };
const found = [
  { id: 'S1', model: 'Sonnet', kind: 'kept', severity: 'P2', title: 'a guard', where: 'a.js:1', verdict: 'real', also: [] },
  { id: 'G1', model: 'Gemini', kind: 'kept', severity: 'P2', title: 'a check', where: 'b.js:1', verdict: 'false', also: [] },
];
const car = () => ({ rounds: [{ head: HEAD, sonnet: modelStats(stamped, found, 'Sonnet'), gemini: modelStats(legacy, found, 'Gemini'), findings: found }], lateRows: [] });

// protects: a run's stamp lost between its result and its rows, or a guessed one on a run that has none
test("a run's rows and its findings carry its stamp; an unstamped run's carry no column", () => {
  const { rounds } = car();
  const runs = reviewRunRows({ pr: 44, rounds, recordedAt: AT });
  assert.deepEqual(runs.map((r) => [r.reviewer, r.methodology_version]), [['sonnet', '1'], ['gemini', undefined]]);
  assert.ok(!('methodology_version' in runs[1]));
  const rows = findingRows({ pr: 44, rounds, recordedAt: AT });
  assert.deepEqual(rows.map((r) => [r.finding_id, r.methodology_version]), [['S1', '1'], ['G1', undefined]]);
  assert.ok(!('methodology_version' in modelStats(stamped, found, 'Sonnet', 'reviewed abc1234')), 'a stale review counts nothing');
});

function journal(have) {
  const rows = {};
  const calls = [];
  const recordImpl = async (tables) => {
    calls.push(Object.keys(tables).filter((t) => tables[t]?.length));
    const written = {};
    for (const [table, list] of Object.entries(tables)) {
      if (!list?.length) continue;
      const unknown = LATE_COLUMNS[table]?.find((c) => !have[table]?.includes(c) && list.some((r) => c in r));
      if (unknown) return { ok: false, error: `${table}: row 0 refused: no such field: ${unknown}.`, written };
      (rows[table] ??= []).push(...list);
      written[table] = list.length;
    }
    return { ok: true, written };
  };
  return { rows, calls, recordImpl };
}

const post = async (j) => {
  const said = [];
  const { rounds } = car();
  const tables = { review_runs: reviewRunRows({ pr: 44, rounds, recordedAt: AT }), findings: findingRows({ pr: 44, rounds, recordedAt: AT }), car_events: [{ event_id: 'e1' }] };
  const result = await recordLate(tables, { what: "PR #44's rows", recordImpl: j.recordImpl, warn: (line) => said.push(line) });
  const stamps = Object.fromEntries(['review_runs', 'findings'].map((t) => [t, (j.rows[t] ?? []).map((r) => r.methodology_version ?? null)]));
  return { ok: result.ok, said, stamps, events: j.rows.car_events?.length, calls: j.calls };
};

// protects: rows lost, or a table that has the column written without it, before the owner's schema step
test('before the schema step every row is written, without the stamp only where its table lacks it', async () => {
  assert.deepEqual(await post(journal({})), {
    ok: true,
    said: ["review_runs has no methodology_version and findings has no methodology_version yet (bash rational-trains/quality/setup.sh --tables adds them): PR #44's rows went without them"],
    stamps: { review_runs: [null, null], findings: [null, null] },
    events: 1,
    calls: [['review_runs', 'findings', 'car_events'], ['review_runs', 'findings', 'car_events'], ['findings', 'car_events']],
  });
  assert.deepEqual(await post(journal({ review_runs: LATE_COLUMNS.review_runs })), {
    ok: true,
    said: ["findings has no methodology_version yet (bash rational-trains/quality/setup.sh --tables adds it): PR #44's rows went without it"],
    stamps: { review_runs: ['1', null], findings: [null, null] },
    events: 1,
    calls: [['review_runs', 'findings', 'car_events'], ['findings', 'car_events']],
  });
  assert.deepEqual(await post(journal({ review_runs: LATE_COLUMNS.review_runs, findings: LATE_COLUMNS.findings })), {
    ok: true,
    said: [],
    stamps: { review_runs: ['1', null], findings: ['1', null] },
    events: 1,
    calls: [['review_runs', 'findings', 'car_events']],
  });
});

// protects: the car report's own write path dropping the stamp
test("the car report's write sends the stamp", async () => {
  const j = journal({ review_runs: LATE_COLUMNS.review_runs, findings: LATE_COLUMNS.findings });
  await recordCar(44, car(), { recordImpl: j.recordImpl, syncImpl: async () => ({ ok: true }), now: new Date(AT) });
  assert.deepEqual([j.rows.review_runs.map((r) => r.methodology_version ?? null), j.rows.findings.map((r) => r.methodology_version ?? null)], [['1', null], ['1', null]]);
});

// protects: a journal with the #291 columns but not methodology_version losing them, or a rewrite replacing correct rows without them (#866)
test('#866 a refusal strips only the late column it names, in SQLite\'s words or BigQuery\'s; every one only when it names none', async () => {
  const rows = () => ({ review_runs: [{ pr: 1, plan_limit_hit: false, fallback: null, plan_cost_usd: 1, methodology_version: '1' }] });
  const has291 = journal({ review_runs: ['plan_limit_hit', 'fallback', 'plan_cost_usd'] });
  const said = [];
  assert.equal((await recordLate(rows(), { recordImpl: has291.recordImpl, warn: (line) => said.push(line) })).ok, true);
  assert.deepEqual(Object.keys(has291.rows.review_runs[0]), ['pr', 'plan_limit_hit', 'fallback', 'plan_cost_usd']);
  assert.deepEqual(said, ['review_runs has no methodology_version yet (bash rational-trains/quality/setup.sh --tables adds it): the rows went without it']);
  const located = '[{"reason":"invalid","location":"methodology_version","debugInfo":"","message":"no such field."}]';
  assert.deepEqual(['review_runs: row 0 refused: no such field: fallback.', `review_runs: row 0 refused: ${located}`, 'review_runs: insert refused: no such field.'].map(refusedField), ['fallback', 'methodology_version', null]);
  const sent = [];
  const blind = [];
  const unnamed = async (t) => (sent.push(t), Object.keys(t.review_runs[0]).length > 1 ? { ok: false, error: 'review_runs: insert refused: no such field.' } : { ok: true, written: { review_runs: 1 } });
  assert.equal((await recordLate(rows(), { recordImpl: unnamed, warn: (line) => blind.push(line) })).ok, true);
  assert.deepEqual(sent.map((t) => Object.keys(t.review_runs[0]).length), [5, 1]);
  assert.deepEqual(blind, ['review_runs has no plan_limit_hit, fallback, plan_cost_usd, methodology_version yet (bash rational-trains/quality/setup.sh --tables adds them): the rows went without them, every late column, as a refusal named none']);
});
