// Imported first: the made-up names, before the code it tests.
import { REPO } from '../../lib/test-names.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

import { SCORECARD_STATES_CASE, SCORECARD_STATES_WANT, SCORECARD_STATE_COLUMNS, SCORECARD_TYPES, scorecardSql, scorecardStateRow, scorecardStatesDiff } from '../../quality/check-views.mjs';
import { NOT_MEASURED, SCORECARD_CELLS, missingAs, scorecardBlock, scorecardSection } from '../../quality/history.mjs';
import { renderHistory } from '../../quality/summary.mjs';
import { STAGES } from '../../quality/reviews.mjs';
import { fixtureJournal } from '../../quality/check-views/sqlite.mjs';
import { SEED } from '../../quality/policy-moments.mjs';
import { fileItems, knownIssueEvents } from '../known-issue.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (name) => fs.readFileSync(path.resolve(here, `../../quality/views/${name}.sql`), 'utf8');
const scorecard = read('v_train_scorecard');
const code = (text) => text.replace(/^\s*--.*$/gm, '');

test('the states fixture: not run with its reason, off by policy, incomplete naming the unread brief', () => {
  const sql = scorecardSql(scorecard, SCORECARD_STATES_CASE, SCORECARD_STATE_COLUMNS);
  assert.ok(!sql.includes('{{project}}.{{dataset}}'), 'a production view is still read');
  assert.ok(sql.includes(`SELECT ${SCORECARD_STATE_COLUMNS.join(', ')} FROM (`));
  for (const [name, rows] of Object.entries(SCORECARD_STATES_CASE)) for (const row of rows) for (const key of Object.keys(row)) assert.ok(key in SCORECARD_TYPES[name], `${name} field ${key} has no type`);
  const want = Object.fromEntries(SCORECARD_STATES_WANT.map((r) => [r.train_issue, r]));
  const states = new Set(SCORECARD_STATES_WANT.flatMap((r) => SCORECARD_STATE_COLUMNS.filter((c) => c.endsWith('_state')).map((c) => r[c])));
  assert.deepEqual([...states].sort(), ['failing', 'incomplete', 'measured', 'not run', 'off by policy']);
  assert.deepEqual([want[9700].codex_state, want[9701].codex_state, want[9701].codex_note], ['not run', 'off by policy', '#479: no per-car Codex']);
  const codex = (n) => [want[n].codex_state, want[n].codex_note, want[n].codex_real, want[n].codex_false];
  assert.deepEqual([9702, 9703, 9704].map(codex), [['not run', 'configured, no review of its cars recorded', null, null], ['failing', 'over quota', null, null], ['measured', null, '2', '1']]);
  assert.deepEqual([want[9701].codex_closeout_state, want[9701].codex_closeout_note], ['incomplete', '1 of 2 briefs read; unread: #9712']);
  assert.deepEqual([want[9700].deepseek_note, want[9701].deepseek_closeout_note], ['did not exist before 0.5.13 (#848)', '#891: parked']);
  assert.deepEqual([want[9700].coverage_source, want[9700].coverage_run_id, want[9700].coverage_note], ['nightly on main', 'n-9700', 'nightly on main, 5 h after the release']);
  assert.deepEqual([want[9700].known_issues_left, want[9701].known_issues_left, want[9701].known_issues_fixed_in_ride, want[9702].known_issues_left], [null, 1, 1, 0]);
  assert.deepEqual([want[9703].deepseek_closeout_state, want[9703].deepseek_closeout_note], ['not run', 'the close-out has not run yet']);
  assert.match(code(scorecard), /WHEN COALESCE\(t\.released_at, CURRENT_TIMESTAMP\(\)\) < p\.deepseek_closeout_from THEN '#891: parked'/);
  // BigQuery's REST rows are strings.
  const rest = { ...Object.fromEntries(SCORECARD_STATE_COLUMNS.map((c) => [c, null])), train_issue: '9701', known_issues_left: '1', codex_state: 'off by policy' };
  const row = scorecardStateRow(rest);
  assert.deepEqual([row.train_issue, row.known_issues_left, row.codex_state], [9701, 1, 'off by policy']);
  assert.deepEqual(scorecardStatesDiff([{ ...want[9700] }], [want[9700]]), []);
  assert.deepEqual(scorecardStatesDiff([{ ...want[9700], codex_state: 'off by policy' }], [want[9700]]), ['#9700 codex_state: got "off by policy", want "not run"']);
});

const LATEST = fs.readFileSync(path.resolve(here, '../../quality/views/cars_latest.sql'), 'utf8');
const T = (dayTime) => `2026-10-${dayTime}:00Z`;
const carRow = (pr, train, at, { merged = null, list }) => ({ pr, recorded_at: T(at), source: 'fixture', car_issue: pr + 100, train_issue: train, state: merged ? 'MERGED' : 'OPEN', branch: `feat/${pr + 100}-car`, opened_at: T('20T08:00'), merged_at: merged && T(merged), set_reviewers: list });
const failedCodex = (pr, at) => ({ pr, head: 'b'.repeat(40), reviewer: 'codex', recorded_at: T(at), source: 'car-report', round: 1, gate: 'FAIL (no answer: 429 on every try)', kept: 0, verified_real: 0, verified_false: 0 });

// protects: a pre-switch car re-synced under `sonnet, codex` read as configured, or a train of failed Codex runs shown as 0 / 0
test('#1570 the reviewer list is the open PR\'s capture, and failed runs read failing, never 0 / 0, from the journal\'s own rows', () => {
  assert.match(LATEST, /LAST_VALUE\(IF\(merged_at IS NULL, set_reviewers, NULL\) IGNORE NULLS\) OVER every_row AS kept_set_reviewers/);
  assert.match(LATEST, /kept_set_reviewers AS set_reviewers,/);
  const db = fixtureJournal({
    rows: {
      cars: [
        carRow(9901, 9900, '20T09:00', { list: 'sonnet, gemini, deepseek' }),
        carRow(9901, 9900, '22T09:00', { merged: '20T12:00', list: 'sonnet, codex' }),
        carRow(9911, 9910, '21T09:00', { list: 'sonnet, codex' }),
        carRow(9921, 9920, '22T09:00', { merged: '20T12:00', list: 'sonnet, codex' }),
      ],
      review_runs: [failedCodex(9911, '21T10:00'), failedCodex(9911, '21T11:00')],
      policy_moments: Object.entries(SEED).map(([moment, at]) => ({ repo: REPO, moment, at, recorded_at: '2026-12-01T00:00:00Z', source: 'seed' })),
    },
  });
  try {
    const [cars, rows] = [db.query('SELECT pr, set_reviewers FROM v_cars ORDER BY pr'), db.query('SELECT * FROM v_train_scorecard ORDER BY train_issue')];
    assert.deepEqual(cars.map((r) => [Number(r.pr), r.set_reviewers]), [[9901, 'sonnet, gemini, deepseek'], [9911, 'sonnet, codex'], [9921, null]]);
    assert.deepEqual(rows.map((r) => [Number(r.train_issue), r.codex_state, r.codex_note, r.codex_real, r.codex_false, r.codex_precision]), [
      [9900, 'off by policy', '#479: no per-car Codex', null, null, null],
      [9910, 'failing', 'over quota', null, null, null],
      [9920, 'off by policy', '#479: no per-car Codex', null, null, null],
    ]);
    const block = scorecardBlock(rows[1]);
    assert.match(block, /Codex failing \(over quota\)/);
    assert.doesNotMatch(block, /Codex 0 \/ 0/);
  } finally {
    db.close();
  }
});

test('coverage falls back to the first nightly on main after the release, and says so', () => {
  const view = code(scorecard);
  // #2179: the nightly is a 'coverage' row of window_rows, the first `after` the release.
  assert.match(view, /SELECT repo, 'coverage', [\s\S]*?WHERE coverage_lines_pct IS NOT NULL AND NOT IFNULL\(dirty, FALSE\) AND IFNULL\(scope, 'full'\) = 'full'/);
  assert.match(view, /t\.released_at IS NOT NULL AND w\.label = 'coverage-daily' AND w\.branch = 'main' AND w\.ts >= t\.released_at AS after/);
  assert.match(view, /ARRAY_AGG\(IF\(kind = 'coverage' AND after, STRUCT\(run_id, ts AS started_at, lines_pct, branches_pct\), NULL\) IGNORE NULLS ORDER BY ts LIMIT 1\)\[SAFE_OFFSET\(0\)\] AS nightly/);
  assert.match(view, /COALESCE\(t\.coverage\.lines_pct, t\.nightly\.lines_pct\) AS coverage_lines_pct/);
  assert.match(view, /CASE WHEN t\.coverage\.run_id IS NOT NULL THEN 'own build' WHEN t\.nightly\.run_id IS NOT NULL THEN 'nightly on main' END AS coverage_source/);
  // The verdict is not asked for: a FAILED nightly still provides figures (the fixture's n-9700 is FAILED).
  assert.doesNotMatch(view.match(/SELECT repo, 'coverage', [\s\S]*?\n {2}UNION ALL/)[0], /verdict/);
  assert.equal(SCORECARD_STATES_CASE.runs.find((r) => r.run_id === 'n-9700').verdict, 'FAILED');
});

const ROW = { train_issue: '970', released: 'true', started_at: '2026-10-15T21:49:40.000Z', coverage_lines_pct: '87.64', coverage_branches_pct: '81.81', coverage_run_id: 'nightly-1', coverage_source: 'nightly on main', coverage_state: 'measured', coverage_note: 'nightly on main, 16 h after the release', codex_state: 'off by policy', codex_note: '#479: no per-car Codex', codex_closeout_state: 'incomplete', codex_closeout_note: '3 of 4 briefs read; unread: #973', deepseek_closeout_state: 'not run', deepseek_closeout_note: '#891: parked', sonnet_real: '2', sonnet_false: '1', sonnet_state: 'measured', known_issues_left: '2', known_issues_fixed_in_ride: '1' };

test('the history says the state and its reason where a figure is missing, and the nightly as the source', () => {
  const c = SCORECARD_CELLS;
  assert.equal(c.reviewer(ROW, 'codex'), 'off by policy (#479: no per-car Codex)');
  assert.equal(c.reviewer(ROW, 'codex_closeout'), 'incomplete (3 of 4 briefs read; unread: #973)');
  assert.equal(c.reviewer(ROW, 'deepseek_closeout'), 'not run (#891: parked)');
  assert.equal(c.reviewer(ROW, 'sonnet'), '2 / 1');
  assert.equal(c.reviewer(ROW, 'gemini'), NOT_MEASURED);
  assert.equal(missingAs(ROW, 'sonnet'), null);
  assert.equal(c.coverage(ROW), '87.64% / 81.81% (nightly on main, 16 h after the release)');
  assert.equal(c.coverage({ ...ROW, coverage_source: 'own build', coverage_note: null }), '87.64% / 81.81%');
  assert.equal(c.coverage({ train_issue: '1', coverage_state: 'not run', coverage_note: 'no build of its own yet: the close-out takes one' }), 'not run (no build of its own yet: the close-out takes one)');
  assert.equal(c.knownFiled(ROW), '1 fixed in the ride / 2 left as known issues');
  assert.equal(c.knownFiled({ known_issues_left: '0', known_issues_fixed_in_ride: '0' }), '0 fixed in the ride / 0 left as known issues');
  assert.equal(c.knownFiled({}), NOT_MEASURED);
  const block = scorecardBlock(ROW);
  assert.match(block, /Coverage: no build of its own; the nightly on main, `nightly-1` \(16 h after the release\)\._$/);
  assert.match(block, /over the whole train at its close-out: Codex incomplete \(3 of 4 briefs read; unread: #973\), DeepSeek not run \(#891: parked\)/);
  assert.match(block, /"not run", "off by policy" and "incomplete" say why a figure is missing/);
  const section = scorecardSection([{ ...ROW, codex_note: 'a | b\nc' }]);
  const header = section.split('\n').find((l) => l.startsWith('| train | manual'));
  const line = section.split('\n').find((l) => l.startsWith('| [#970]') && l.includes('fixed in the ride'));
  assert.equal(line.split('|').length, header.split('|').length);
  assert.match(line, /off by policy \(a b c\)/);
});

test('a failed review with no usage reads "failed, no usage returned", not "unknown"', () => {
  const facts = code(read('review_runs_facts'));
  assert.match(facts, /d\.cost_usd IS NULL AND IFNULL\(d\.tokens_input, 0\) = 0 AND IFNULL\(d\.tokens_output, 0\) = 0 AND REGEXP_CONTAINS\(IFNULL\(d\.gate, ''\), r'\^FAIL \\\(\.\*empty answer'\) AND IFNULL\(d\.kept, 0\) = 0 AS failed_no_usage/);
  for (const view of ['v_reviewer_stats', 'v_reviewer_daily']) assert.match(code(read(view)), /COUNTIF\(failed_no_usage\) AS cost_failed/);
  const reviewer = (o) => ({ train_issue: '988', reviewer: 'deepseek', model: 'deepseek-v4-pro', cars: 3, kept: 2, verified_real: 1, verified_false: 1, verdicts_unknown: 0, unique_unknown: 0, cost_usd: '0.42', ...o });
  const body = (o) => renderHistory({ trains: [], reviewers: [reviewer(o)], testsByDay: [], coverage: [], flaky: [], slowest: [], costs: [], gemini: [], titles: {}, updated: '2026-10-16T10:00:00Z' });
  const row = (o) => body(o).split('\n').find((l) => l.startsWith('| #988 |'));
  assert.match(row({ cost_unknown: 5, cost_failed: 5 }), /\| \$0\.42 \+ 5 failed, no usage returned \|/);
  assert.match(row({ cost_unknown: 6, cost_failed: 5 }), /\| \$0\.42 \+ 1 unknown \+ 5 failed, no usage returned \|/);
  assert.match(row({ cost_unknown: 2 }), /\| \$0\.42 \+ 2 unknown \|/);
  assert.match(body({}), /\*\*Failed, no usage returned\*\* is a review that failed before its model reported any usage/);
});

const H = 'a'.repeat(40);
const ROUNDS = [{ head: H, sonnet: { ran: true, gate: 'PASS' }, findings: [], known: [{ id: 'SK1', model: 'Sonnet', kind: 'known', severity: 'P3', title: 'the caption wraps', where: 'b.js:7', verdict: 'real', note: 'read b.js:7' }, { id: 'AK1', model: 'DeepSeek agentic', kind: 'known', severity: 'P3', title: 'a silent fallback', where: 'c.js:2', verdict: 'real', note: 'read c.js:2' }] }];

test('known-issue.mjs writes a row for each item it files or records as fixed, and only then', () => {
  assert.ok(STAGES.includes('known_issue_filed') && STAGES.includes('known_issue_fixed'));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ki-1088-'));
  fs.writeFileSync(path.join(dir, 'rounds-625.json'), JSON.stringify(ROUNDS));
  const calls = [];
  const gh = (args) => {
    calls.push(args.slice(0, 2).join(' '));
    if (args[0] === 'issue' && args[1] === 'list') return JSON.stringify([{ number: 900, title: 'Known issues from train #616 (P3)', body: '<!-- known-issues train=616 -->\n## Items\n' }]);
    return '';
  };
  const fixed = fileItems({ train: 616, pr: 625, ids: ['SK1'], fixed: true, gh, dir });
  assert.deepEqual([calls, fixed.issue, fixed.fixed.map((i) => i.id)], [[], null, ['SK1']]);
  const filed = fileItems({ train: 616, pr: 625, ids: ['SK1', 'AK1'], gh, dir });
  assert.deepEqual([filed.issue, filed.filed.map((i) => i.id)], [900, ['SK1', 'AK1']]);
  const body = calls.length;
  const gh2 = (args) => (args[0] === 'issue' && args[1] === 'list' ? JSON.stringify([{ number: 900, title: 'Known issues from train #616 (P3)', body: `<!-- known-issues train=616 -->\n## Items\n${filed.added.join('\n')}\n` }]) : (calls.push(args.slice(0, 2).join(' ')), ''));
  const again = fileItems({ train: 616, pr: 625, ids: ['SK1', 'AK1'], gh: gh2, dir });
  assert.deepEqual([again.added, again.filed.map((i) => i.id), calls.length], [[], ['SK1', 'AK1'], body]);
  const at = new Date('2026-10-16T12:00:00Z');
  const rows = knownIssueEvents({ train: 616, pr: 625, items: filed.filed, stage: 'known_issue_filed', issue: 900, at, repoUrl: 'https://github.com/example-owner/example-repo' });
  assert.equal(rows.length, 2);
  assert.deepEqual([rows[0].stage, rows[0].pr, rows[0].reviewer, rows[0].head, rows[0].source, rows[0].detail, rows[1].reviewer], ['known_issue_filed', 625, 'sonnet', H, 'known-issue', 'train #616 · SK1 · P3 · #900', 'deepseek_agentic']);
  assert.equal(rows[0].event_id, `625:known_issue_filed:PR #625 · Sonnet SK1 at ${H.slice(0, 12)}`);
  assert.equal(knownIssueEvents({ train: 616, pr: 625, items: filed.filed, stage: 'known_issue_filed', issue: 900, at: new Date() })[0].event_id, rows[0].event_id);
  assert.notEqual(knownIssueEvents({ train: 616, pr: 625, items: fixed.fixed, stage: 'known_issue_fixed', at })[0].event_id, rows[0].event_id);
  const view = code(scorecard);
  assert.match(view, /WHERE e\.stage IN \('known_issue_filed', 'known_issue_fixed'\)/);
  assert.match(view, /COUNT\(DISTINCT IF\(stage = 'known_issue_filed', event_id, NULL\)\) AS left_known/);
  fs.rmSync(dir, { recursive: true, force: true });
});
