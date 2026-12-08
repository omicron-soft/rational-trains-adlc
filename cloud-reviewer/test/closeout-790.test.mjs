// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';

import { readCar } from '../../quality/car-summary.mjs';
import { nightlyLine, pickHistoryIssue, updateHistory } from '../../quality/history.mjs';
import { HISTORY_MARK, roundsByRule } from '../../quality/summary.mjs';

const OWN = `${HISTORY_MARK}\n# Quality history\n\n…`;
const DISCOVERY = '> [!NOTE]\n> **Pinned on purpose (the owner, 2026-10-10).** This is where we watch how the AI team reviews.';

test('the history issue is the labelled one whose body starts with the marker, never the newest by the label alone', () => {
  assert.deepEqual(pickHistoryIssue([{ number: 773, body: DISCOVERY }, { number: 557, body: OWN }]), { number: 557 });
  assert.deepEqual(pickHistoryIssue([{ number: 557, body: OWN }]), { number: 557 });
  assert.deepEqual(pickHistoryIssue([{ number: 900, body: OWN }, { number: 557, body: `\n${OWN}` }]), { number: 557 });
});

test('labelled issues with no marked body are a refusal that names them: no write, and no second history issue', () => {
  const one = pickHistoryIssue([{ number: 773, body: DISCOVERY }]);
  assert.match(one.refuse, /#773 carries the label quality-history/);
  assert.equal(one.number, undefined);
  assert.equal(one.create, undefined);
  const quoted = pickHistoryIssue([{ number: 773, body: `${DISCOVERY}\n\n${HISTORY_MARK}` }, { number: 12, body: null }]);
  assert.match(quoted.refuse, /#12, #773 carry the label/);
});

test('with no labelled issue the history issue is made, as before', () => {
  assert.deepEqual(pickHistoryIssue([]), { create: true });
  assert.deepEqual(pickHistoryIssue(null), { create: true });
});

const ghStub = (labelled) => {
  const calls = [];
  const impl = (args, input) => {
    calls.push({ args, input });
    if (args[0] === 'issue' && args[1] === 'list') return JSON.stringify(labelled);
    if (args[0] === 'issue' && args[1] === 'create') return 'https://github.com/example-owner/example-repo/issues/901';
    return '';
  };
  return { impl, calls };
};
const post = (gh) => updateHistory({ post: true, token: 't', queryImpl: async () => [], syncImpl: async () => ({ ok: true }), now: '2026-10-11T00:00:00Z', ghImpl: gh.impl });
const edits = (gh) => gh.calls.filter((c) => c.args[0] === 'issue' && c.args[1] === 'edit');
const creates = (gh) => gh.calls.filter((c) => c.args[0] === 'issue' && c.args[1] === 'create');

test('updateHistory edits the marked issue and leaves the other labelled one alone', async () => {
  const gh = ghStub([{ number: 773, body: DISCOVERY }, { number: 557, body: OWN }]);
  const r = await post(gh);
  assert.equal(r.ok, true);
  assert.equal(r.issue, 557);
  assert.deepEqual(edits(gh).map((c) => c.args[2]), ['557']);
  assert.ok(edits(gh)[0].input.startsWith(HISTORY_MARK), 'what it writes starts with the marker it will look for next time');
  assert.equal(creates(gh).length, 0);
});

test('updateHistory refuses, writes nothing and makes nothing when only an unmarked issue carries the label', async () => {
  const gh = ghStub([{ number: 773, body: DISCOVERY }]);
  const r = await post(gh);
  assert.equal(r.ok, false);
  assert.match(r.error, /#773 carries the label quality-history/);
  assert.equal(edits(gh).length, 0);
  assert.equal(creates(gh).length, 0);
});

test('updateHistory makes and labels the issue when nothing carries the label', async () => {
  const gh = ghStub([]);
  const r = await post(gh);
  assert.equal(r.ok, true);
  assert.equal(r.issue, 901);
  assert.equal(creates(gh).length, 1);
  assert.ok(creates(gh)[0].args.includes('quality-history'));
  assert.ok(creates(gh)[0].input.startsWith(HISTORY_MARK));
  assert.equal(edits(gh).length, 0);
});

test("the history's nightly coverage line: green, or red N days in a row since the streak began", async () => {
  const run = (day, verdict) => ({ day, run_id: `${day}T01-00-00Z_main_abc_daily`, verdict });
  assert.equal(nightlyLine([run('2026-10-27', 'PASSED'), run('2026-10-26', 'FAILED')]), 'Nightly coverage: green');
  assert.equal(nightlyLine([run('2026-10-27', 'FAILED'), run('2026-10-26', 'PASSED')]), 'Nightly coverage: red 1 day in a row (since 2026-10-27, last `2026-10-27T01-00-00Z_main_abc_daily`)');
  const three = [run('2026-10-27', 'FAILED'), run('2026-10-26', 'FAILED'), run('2026-10-26', 'FAILED'), run('2026-10-25', 'FAILED'), run('2026-10-24', 'PASSED'), run('2026-10-23', 'FAILED')];
  assert.equal(nightlyLine(three), 'Nightly coverage: red 3 days in a row (since 2026-10-25, last `2026-10-27T01-00-00Z_main_abc_daily`)');
  assert.equal(nightlyLine([run('2026-10-28', null), ...three.slice(0, 1)]), 'Nightly coverage: red 1 day in a row (since 2026-10-27, last `2026-10-27T01-00-00Z_main_abc_daily`)', 'a run still running is skipped');
  assert.equal(nightlyLine([]), 'Nightly coverage: not measured');
  assert.match(nightlyLine(null), /could not be read/);
  const sent = [];
  const queryImpl = async (sql) => (sent.push(sql.bigquery ?? sql), /test_runs_latest/.test(sql.bigquery ?? sql) ? three : []);
  const r = await updateHistory({ token: 't', queryImpl, syncImpl: async () => ({ ok: true }), now: '2026-10-27T08:00:00Z', ghImpl: () => '[]' });
  assert.equal(r.ok, true);
  assert.ok(r.body.includes('Nightly coverage: red 3 days in a row (since 2026-10-25'));
  assert.ok(r.body.indexOf('Nightly coverage') < r.body.indexOf('## Reviewers, by train'), 'under the scorecard, above the reviewers');
  assert.match(sent.find((s) => /test_runs_latest/.test(s)), /WHERE coverage_build AND label = 'coverage-daily' AND .*repo/);
});

test('the car summary reads changed_read with the review rows (Codex on PR #785)', async () => {
  const sent = [];
  const queryImpl = async (sql) => {
    sent.push(sql);
    return /cars_latest/.test(sql) ? [{ pr: 785, car_issue: null, branch: 'feat/774-gemini-round-1-only' }] : [];
  };
  await readCar(785, { token: 't', queryImpl });
  const reviews = sent.find((sql) => /review_runs_latest/.test(sql));
  assert.ok(reviews, 'the review rows are read');
  assert.match(reviews, /\bchanged_read\b/);
});

test('with changed_read, an attempt that read no changed file takes no place on the ladder', () => {
  const FORBIDDEN = 'FAIL (a tool outside the read allowlist)';
  const rows = (changedRead) => [
    { round: 1, head: 'aaa', reviewer: 'sonnet', gate: FORBIDDEN, changed_read: changedRead },
    { round: 1, head: 'aaa', reviewer: 'gemini', gate: 'PASS', changed_read: 3 },
    { round: 2, head: 'bbb', reviewer: 'sonnet', gate: 'PASS (no findings)', changed_read: 3 },
  ];
  assert.deepEqual(roundsByRule(rows(0)), []);
  assert.deepEqual(roundsByRule(rows(undefined)), [{ round: 2, head: 'bbb', reviewer: 'gemini' }]);
});
