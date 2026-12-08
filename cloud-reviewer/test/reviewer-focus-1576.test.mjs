import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FOCUS_OF, REVIEW_FOCUSES, REVIEWERS, reviewFocus, reviewsDir } from '../../lib/reviewers.mjs';
import { loadSettings } from '../../lib/settings.mjs';
import { buildPrompt, FOCUS_TASKS, taskFor } from '../lib/prompt.mjs';
import { buildCar, findingsOf, postedData, renderCar } from '../car-report.mjs';
import { focusOfModel, savedFinding } from '../lib/report-rounds.mjs';

const HEAD = 'a'.repeat(40);
const sonnet = { kind: 'claude-review', reviewer: 'sonnet', head: HEAD, gate: 'FAIL (1 critical finding)', kept: [{ severity: 'P1', title: 'a guard removed', where: 'lib/a.mjs:3' }], dropped: [], stray: [], readable: 1, changedRead: 1, seconds: 60, costUsd: 0.5 };

// protects: every reviewer of the registry, per car and train-level, carries the one focus there is
test('every reviewer has the focus general', () => {
  assert.deepEqual([...REVIEW_FOCUSES], ['general']);
  for (const r of REVIEWERS) assert.equal(r.focus, 'general', r.key);
  assert.deepEqual(Object.values(FOCUS_OF), REVIEWERS.map(() => 'general'));
});

// protects: a focus the system has no prompt for is refused, naming what is allowed
test('RT_REVIEW_FOCUS other than general is refused with the allowed values', () => {
  assert.throws(() => loadSettings({ env: { RT_REVIEW_FOCUS: 'security' }, localDir: null }).resolve('RT_REVIEW_FOCUS'), /RT_REVIEW_FOCUS\) is not a review focus: the allowed values are general/);
  assert.equal(loadSettings({ env: {}, localDir: null }).resolve('RT_REVIEW_FOCUS')?.value, 'general');
  assert.deepEqual(reviewFocus(() => { throw new Error('refused'); }), { focus: 'general', error: 'refused' });
});

// protects: general is today's prompt, word for word, and an unknown focus never falls back to it silently
test('the prompt is chosen by focus, general the review of today', () => {
  const call = { prLine: 'PR #1, head abc1234', diff: '+x', facts: null, rt: '' };
  assert.equal(buildPrompt({ ...call, reviewerFocus: 'general' }), buildPrompt(call));
  assert.deepEqual(Object.keys(FOCUS_TASKS), [...REVIEW_FOCUSES]);
  assert.throws(() => taskFor('security'), /no review prompt for the focus "security": the allowed values are general/);
  assert.throws(() => buildPrompt({ ...call, reviewerFocus: 'toString' }), /no review prompt/);
});

// protects: the round's record, its findings and the posted report carry the focus that reviewed
test('the car report and its round record carry the focus', () => {
  const body = renderCar({ pr: 7, head: HEAD, tests: null, sonnet, rows: findingsOf({ sonnet }), version: null });
  assert.match(body, /^\| focus \| ` general ` \|$/m);
  const data = postedData(body);
  assert.equal(data.sonnet.focus, 'general');
  assert.equal(data.gemini.focus, null, 'a reviewer that did not run has no focus');
  assert.deepEqual(data.findings.map((f) => f.focus), ['general']);
  assert.equal(savedFinding({ id: 'S1', model: 'Sonnet', kind: 'kept' }).focus, 'general');
  assert.equal(savedFinding({ id: 'S1', model: 'Sonnet', focus: 'later' }).focus, 'later', "a saved finding keeps the focus it was found under");
  assert.equal(focusOfModel('Nobody'), 'general');
  const own = renderCar({ pr: 7, head: HEAD, tests: null, sonnet: { ...sonnet, focus: 'later' }, rows: findingsOf({ sonnet }), version: null });
  assert.equal(postedData(own).sonnet.focus, 'later', "a run's own focus wins over the registry's");
});

// protects: a review landing after its round was saved recorded with no focus, while each on-time review carries its own
test("[1828-179f76] a late review's round record carries its focus, the run's own where it names one", () => {
  const H1 = '1'.repeat(40);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'focus-1576-'));
  const before = process.env.XDG_CACHE_HOME;
  process.env.XDG_CACHE_HOME = dir;
  try {
    const reviews = reviewsDir();
    fs.mkdirSync(reviews, { recursive: true });
    const ran = { ran: true, gate: 'PASS', kept: 0, real: 0, false: 0, design: 0, pending: 0, realCritical: 0, both: 0, seconds: 60, costUsd: 0.1 };
    fs.writeFileSync(path.join(reviews, 'rounds-9.json'), JSON.stringify([{ head: H1, recordedAt: '2026-10-08T00:00:00.000Z', sonnet: ran, places: [], findings: [], known: [] }]));
    fs.writeFileSync(path.join(reviews, `gemini-9-${H1}.json`), JSON.stringify({ head: H1, gate: 'PASS', kept: [], dropped: [], stray: [], seconds: 300, costUsd: 0.5 }));
    fs.writeFileSync(path.join(reviews, `codex-9-${H1}.json`), JSON.stringify({ head: H1, merge: H1, gate: 'PASS', focus: 'later', kept: [], dropped: [], stray: [], seconds: 200, costUsd: 0 }));
    const files = { sonnet: path.join(dir, 's.json'), gemini: path.join(dir, 'none.json'), codex: path.join(dir, 'none.json'), tests: path.join(dir, 'none.json') };
    fs.writeFileSync(files.sonnet, JSON.stringify({ ...sonnet, gate: 'PASS (no findings)', kept: [] }));
    const [saved] = buildCar({ pr: 9, view: { headRefName: 'feat/9-x', headRefOid: HEAD }, a: files }).rounds;
    assert.deepEqual([saved.gemini.late, saved.gemini.focus, saved.codex.late, saved.codex.focus], [true, 'general', true, 'later']);
  } finally {
    if (before === undefined) delete process.env.XDG_CACHE_HOME;
    else process.env.XDG_CACHE_HOME = before;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
