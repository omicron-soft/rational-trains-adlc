// Imported first: the made-up names, before the code it tests.
import { REPO } from '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { folderTransport, inbox } from '../../lib/inbox.mjs';
import { envelope, fileName } from '../../lib/result-file.mjs';
import { renderTemplate } from '../../lib/config.mjs';
import { checkInbox, checkJournal, gateSql, INBOX_NAMED, inboxLines, inboxNamesSql, ledgerLines, ledgerSql, parityLines, prRowsSql, repoColumnSql, repoRowsSql, reviewParitySql, testParitySql } from '../../quality/journal-check.mjs';

const NOW = new Date('2026-10-30T12:00:00.000Z');
const quiet = { warn: () => {} };
const testRun = (/** @type {string} */ run, at = NOW) =>
  envelope({ kind: 'test-run', repo: REPO, subject: { run_id: run, source: 'build' }, rows: { test_runs: [{ run_id: run, recorded_at: at.toISOString(), source: 'build', verdict: 'PASSED', from_summary: true, tests_total: 10, run_seconds: 5 }] }, producer: 'write-test-run.mjs', version: '0.3.9', now: at });

/** A folder inbox holding `files`. @param {ReturnType<typeof testRun>[]} files */
async function folderBox(files) {
  const box = inbox(folderTransport(fs.mkdtempSync(path.join(os.tmpdir(), 'jc-inbox-'))), quiet);
  for (const f of files) assert.equal((await box.put(f)).ok, true);
  return box;
}

function warehouse({ ledger = [], known = [], tests = [], reviews = [], missing = false } = {}) {
  /** @type {{ sql: string, params?: Record<string, string> }[]} */
  const sent = [];
  /** @param {string} sql @param {{ params?: Record<string, string> }} [o] */
  const queryImpl = async (q, o = {}) => {
    const sql = q.bigquery ?? q;
    sent.push({ sql, params: o.params });
    if (missing) throw new Error('query: 404 Not found: Table example-project:example_dataset.inbox_ledger');
    if (sql === inboxNamesSql().bigquery) return known.filter((f) => o.params?.files.split(',').includes(f)).map((file) => ({ file, outcome: 'shadowed' }));
    if (sql === ledgerSql().bigquery) return ledger;
    if (sql === testParitySql().bigquery) return tests;
    if (sql === reviewParitySql().bigquery) return reviews;
    throw new Error(`unexpected query ${sql.slice(0, 80)}`);
  };
  return { queryImpl, sent };
}

test('parity: one side only, or a field that differs, is a gap; equal runs are OK', () => {
  const same = { id: 'run-a', in_file: true, in_direct: 'true', file_tests_total: 10, direct_tests_total: '10', file_verdict: 'PASSED', direct_verdict: 'PASSED', file_seconds: 5, direct_seconds: '5' };
  assert.deepEqual(parityLines('test-run', [same]), ['OK    parity test-run: 1 over the last 14 days, each the same in its file and in test_runs']);
  assert.deepEqual(parityLines('test-run', [{ ...same, direct_tests_total: '9', direct_verdict: 'FAILED' }]), ['!!    parity test-run run-a: tests_total 10 in the file, 9 in test_runs; verdict PASSED in the file, FAILED in test_runs']);
  assert.deepEqual(parityLines('test-run', [{ id: 'run-b', in_file: 'true', in_direct: 'false' }, { id: 'run-c', in_file: false, in_direct: true }]), [
    '!!    parity test-run run-b: its file is in the ledger, and test_runs has no row for it',
    '!!    parity test-run run-c: test_runs has its row, and the ledger no file for it',
  ]);
  assert.deepEqual(parityLines('test-run', []), ['WAIT  parity test-run: no shadowed file in the ledger over the last 14 days: nothing to compare']);
  const review = { id: 'PR #7 sonnet at abc1234', in_file: true, in_direct: true, file_verdict: 'PASS', direct_verdict: 'PASS', file_seconds: '64', direct_seconds: '64', file_findings: null, direct_findings: null };
  assert.match(parityLines('car-review', [review])[0], /^OK {4}parity car-review: 1 .* in review_runs$/);
  assert.deepEqual(parityLines('car-review', [{ ...review, file_findings: '2', direct_findings: '0', direct_seconds: null }]), ['!!    parity car-review PR #7 sonnet at abc1234: seconds 64 in the file, none in review_runs; findings 2 in the file, 0 in review_runs']);
  const many = Array.from({ length: INBOX_NAMED + 3 }, (_, k) => ({ id: `run-${k}`, in_file: true, in_direct: false }));
  const lines = parityLines('test-run', many);
  assert.equal(lines.length, INBOX_NAMED + 1);
  assert.equal(lines.at(-1), '!!    parity test-run: and 3 more');
});

test('ledger: a rejected file and an appended file with no rows are gaps', () => {
  assert.deepEqual(ledgerLines([]), ["OK    inbox_ledger: over the last 14 days no file rejected, and every appended file's rows in the journal"]);
  assert.deepEqual(ledgerLines([{ file: 'car-result.a.json', outcome: 'appended', ledger_at: 'T', found: '1' }]), ledgerLines([]));
  const lines = ledgerLines([
    { file: 'test-run.b.json', outcome: 'rejected', ledger_at: 'T1', reason: 'the journal refused its rows: no such field: scope' },
    { file: 'sweep-run.c.json', outcome: 'rejected', ledger_at: 'T2', reason: 'the file is not JSON' },
    { file: 'car-result.d.json', outcome: 'appended', ledger_at: 'T3', found: '0' },
  ]);
  assert.equal(lines.length, 3);
  assert.match(lines[0], /^!! {4}inbox_ledger: test-run\.b\.json rejected at T1: the journal refused its rows: no such field: scope \(.*setup\.sh --tables adds it.*\)$/);
  assert.equal(lines[1], '!!    inbox_ledger: sweep-run.c.json rejected at T2: the file is not JSON');
  assert.equal(lines[2], '!!    inbox_ledger: car-result.d.json appended at T3, and car_events has no handed_back row for its PR and head');
});

test('inbox: a file with no row past the grace is a gap, a fresh one waits', async () => {
  const ages = new Map([['b', '2026-10-30T11:50:00.000Z'], ['c', '2026-10-30T09:00:00.000Z'], ['d', null]]);
  assert.deepEqual(inboxLines({ where: 'w', names: ['a', 'b'], known: new Set(['a']), ages, now: NOW }), ['OK    inbox w: 2 files, each with its row in inbox_ledger but 1 put in the last 60 minutes, waiting for the next tick']);
  assert.deepEqual(inboxLines({ where: 'w', names: ['a', 'b', 'c', 'd'], known: new Set(['a']), ages, now: NOW }), [
    "!!    inbox w: c has no row in inbox_ledger: the station has not taken it (is the dispatcher's tick running, with this RT_INBOX?)",
    "!!    inbox w: d has no row in inbox_ledger: the station has not taken it (is the dispatcher's tick running, with this RT_INBOX?)",
  ]);
  assert.deepEqual(inboxLines({ where: 'w', names: [], known: new Set(), ages, now: NOW }), ['OK    inbox w: 0 files, each with its row in inbox_ledger']);
  const burst = Array.from({ length: 3 * INBOX_NAMED }, (_, k) => testRun(`run-${k}`, new Date('2026-10-30T11:55:00.000Z')));
  const lines = await checkInbox({ token: 't', queryImpl: warehouse().queryImpl, box: await folderBox(burst), now: NOW });
  assert.match(lines[1], new RegExp(`: ${3 * INBOX_NAMED} files, each with its row in inbox_ledger but ${3 * INBOX_NAMED} put in the last 60 minutes`));
});

test('checkInbox: lists the inbox, reads the ledger and the parity, never throws', async () => {
  const taken = testRun('run-taken');
  const stale = testRun('run-stale', new Date('2026-10-29T12:00:00.000Z'));
  const box = await folderBox([taken, stale]);
  const same = { id: 'run-taken', in_file: true, in_direct: true, file_tests_total: 10, direct_tests_total: 10, file_verdict: 'PASSED', direct_verdict: 'PASSED', file_seconds: 5, direct_seconds: 5 };
  const w = warehouse({ known: [fileName(taken)], tests: [same] });
  const lines = await checkInbox({ token: 't', queryImpl: w.queryImpl, box, now: NOW });
  assert.deepEqual(lines, [
    "OK    inbox_ledger: over the last 14 days no file rejected, and every appended file's rows in the journal",
    `!!    inbox ${box.where}: ${fileName(stale)} has no row in inbox_ledger: the station has not taken it (is the dispatcher's tick running, with this RT_INBOX?)`,
    'OK    parity test-run: 1 over the last 14 days, each the same in its file and in test_runs',
    'WAIT  parity car-review: no shadowed file in the ledger over the last 14 days: nothing to compare',
  ]);
  const names = w.sent.find((s) => s.sql === inboxNamesSql().bigquery);
  assert.deepEqual(names?.params, { files: [fileName(taken), fileName(stale)].sort().join(',') });
  assert.ok(!w.sent.some((s) => s.sql.includes('run-taken')), 'no value from outside is quoted into a query');

  assert.doesNotMatch(inboxNamesSql().bigquery + inboxNamesSql().sqlite, /repo/);
  assert.match(reviewParitySql().bigquery, /d\.carded AND/, 'a direct review with no file counts only with a round');
  for (const { sql } of w.sent.filter((x) => x.sql !== inboxNamesSql().bigquery)) {
    const text = renderTemplate(sql, { repo: REPO, deployment: '', project: 'p', dataset: 'd' }, { fact: () => null });
    assert.match(text, new RegExp(`\\(x\\.repo = '${REPO}' OR \\(x\\.repo IS NULL AND '' = ''\\)\\)`), sql.slice(0, 80));
  }
  for (const [pair, aliases] of [[ledgerSql(), ['e']], [testParitySql(), ['t']], [reviewParitySql(), ['r', 'k']]]) for (const sql of [pair.bigquery, pair.sqlite]) for (const a of aliases) assert.ok(sql.includes(`${a}.repo = '{{repo}}'`), `${a} in ${sql.slice(0, 60)}`);
  assert.match(testParitySql().bigquery, /FROM `\{\{project\}\}\.\{\{dataset\}\}\.test_runs` AS s JOIN w ON s\.source = w\.source[\s\S]*AND \(s\.repo = '\{\{repo\}\}' OR/, "a direct run's source read from its raw rows: the view's is the wrapper's");
  assert.doesNotMatch(testParitySql().bigquery, /t\.source/);
  assert.match(testParitySql().bigquery, /JOIN w ON s\.source = w\.source[\s\S]*GREATEST\(w\.since,/);
  assert.match(reviewParitySql().bigquery, /LEFT JOIN w ON w\.reviewer = d\.reviewer[\s\S]*GREATEST\(w\.since,/);
  assert.doesNotMatch(testParitySql().bigquery + reviewParitySql().bigquery, /SELECT MIN\(produced_at\) FROM f\)/);

  assert.deepEqual(await checkInbox({ token: 't', queryImpl: warehouse({ missing: true }).queryImpl, box, now: NOW }), [
    'WAIT  inbox_ledger is not there yet (bash rational-trains/quality/setup.sh --tables makes it): the inbox and the parity are not checked',
  ]);
  const down = await checkInbox({ token: 't', queryImpl: async () => { throw new Error('503 backend'); }, box: { ...box, list: async () => { throw new Error('EACCES'); } }, now: NOW });
  assert.deepEqual(down, [
    '!!    inbox_ledger could not be read (503 backend)',
    '!!    the inbox could not be read (EACCES)',
    '!!    the parity of test-run could not be read (503 backend)',
    '!!    the parity of car-review could not be read (503 backend)',
  ]);

  const gh = (/** @type {string[]} */ args) => (args[0] === 'pr' ? [] : String(args[1]).endsWith('/sub_issues?per_page=100') ? [] : { body: '**State:** running\n' });
  const journal = async (/** @type {any} */ q, /** @type {any} */ o) => {
    const sql = q.bigquery ?? q;
    if (sql.includes('INFORMATION_SCHEMA')) return [];
    if (sql.includes('inbox_ledger')) return w.queryImpl(q, o);
    return [];
  };
  const whole = await checkJournal({ trains: [1860], token: 't', queryImpl: journal, gh, deployment: null, box });
  assert.ok(whole.lines.some((l) => l.includes(`${fileName(stale)} has no row`)), whole.lines.join('\n'));
  assert.match(whole.lines.at(-1), /^WAIT {2}repo column/);
  assert.ok(whole.gaps >= 1);
});

test('#2059 parity: a review is new by the first write of its round, read from the raw table', () => {
  const sql = reviewParitySql().bigquery;
  assert.match(sql, /^a AS \(SELECT s\.pr, s\.head, s\.reviewer, MIN\(s\.recorded_at\) AS first_at FROM `\{\{project\}\}\.\{\{dataset\}\}\.review_runs` AS s WHERE \(s\.repo = '\{\{repo\}\}' OR \(s\.repo IS NULL[^\n]* AND s\.round IS NOT NULL [^\n]*GROUP BY s\.pr, s\.head, s\.reviewer\),$/m);
  assert.match(sql, /LEFT JOIN a ON a\.pr = d\.pr AND a\.head = d\.head AND a\.reviewer = d\.reviewer\nWHERE f\.pr IS NOT NULL OR \(d\.carded AND a\.first_at >= GREATEST\(w\.since, [^\n]*\) AND a\.first_at < /);
  assert.doesNotMatch(sql, /MIN\(r\.recorded_at\)|d\.first_at/);
});

test('#2059 parity: a file with no direct row waits out the grace', async () => {
  const fresh = { id: 'run-new', in_file: true, in_direct: false, file_produced_at: '2026-10-30T11:30:00Z' };
  const old = { id: 'run-old', in_file: true, in_direct: false, file_produced_at: '2026-10-30T10:30:00Z' };
  const same = { id: 'run-a', in_file: true, in_direct: true, file_tests_total: 10, direct_tests_total: 10 };
  assert.deepEqual(parityLines('test-run', [fresh], 14, NOW), ['WAIT  parity test-run: 1 file put in the last 60 minutes, waiting for test_runs']);
  assert.deepEqual(parityLines('test-run', [same, fresh], 14, NOW), ['OK    parity test-run: 1 over the last 14 days, each the same in its file and in test_runs, and 1 file put in the last 60 minutes, waiting for test_runs']);
  assert.deepEqual(parityLines('test-run', [fresh, old, { ...fresh, id: 'run-none', file_produced_at: null }], 14, NOW), [
    '!!    parity test-run run-old: its file is in the ledger, and test_runs has no row for it',
    '!!    parity test-run run-none: its file is in the ledger, and test_runs has no row for it',
  ]);
  for (const sql of [testParitySql().bigquery, reviewParitySql().bigquery]) assert.match(sql, /FORMAT_TIMESTAMP\('%Y-%m-%dT%H:%M:%SZ', f\.produced_at\) AS file_produced_at/);
  const lines = await checkInbox({ token: 't', queryImpl: warehouse({ reviews: [{ ...fresh, id: 'PR #7 sonnet at abc1234' }] }).queryImpl, box: await folderBox([]), now: NOW });
  assert.equal(lines.at(-1), 'WAIT  parity car-review: 1 file put in the last 60 minutes, waiting for review_runs');
});

test('#2059 checkJournal with no train still checks the inbox', async () => {
  const stale = testRun('run-stale', new Date('2026-10-29T12:00:00.000Z'));
  const box = await folderBox([stale]);
  const w = warehouse();
  const journal = async (/** @type {any} */ q, /** @type {any} */ o) => ((q.bigquery ?? q).includes('inbox_ledger') ? w.queryImpl(q, o) : []);
  const { lines, gaps } = await checkJournal({ token: 't', queryImpl: journal, gh: () => [], deployment: null, box });
  assert.match(lines[0], /^OK {4}the journal holds no train yet, and no train was named: no train to reconcile/);
  assert.ok(lines.some((l) => l.startsWith('!!') && l.includes(`${fileName(stale)} has no row`)), lines.join('\n'));
  assert.match(lines.at(-1), /^WAIT {2}repo column/, 'check 4 runs with no train too (Gemini R1 G1)');
  assert.equal(gaps, 1, lines.join('\n'));
});

const GOOGLESQL_RESERVED = new Set(
  'ALL AND ANY ARRAY AS ASC ASSERT_ROWS_MODIFIED AT BETWEEN BY CASE CAST COLLATE CONTAINS CREATE CROSS CUBE CURRENT DEFAULT DEFINE DESC DISTINCT ELSE END ENUM ESCAPE EXCEPT EXCLUDE EXISTS EXTRACT FALSE FETCH FOLLOWING FOR FROM FULL GROUP GROUPING GROUPS HASH HAVING IF IGNORE IN INNER INTERSECT INTERVAL INTO IS JOIN LATERAL LEFT LIKE LIMIT LOOKUP MERGE NATURAL NEW NO NOT NULL NULLS OF ON OR ORDER OUTER OVER PARTITION PRECEDING PROTO QUALIFY RANGE RECURSIVE RESPECT RIGHT ROLLUP ROWS SELECT SET SOME STRUCT TABLESAMPLE THEN TO TREAT TRUE UNBOUNDED UNION UNNEST USING WHEN WHERE WINDOW WITH WITHIN'.split(' '),
);
const reservedAliases = (/** @type {string} */ sql) => [...sql.matchAll(/\bAS\s+([A-Za-z_]\w*)|\b([A-Za-z_]\w*)\s+AS\s*\(/gi)].map((m) => (m[1] ?? m[2]).toUpperCase()).filter((a) => GOOGLESQL_RESERVED.has(a));

// protects: an alias SQLite takes and GoogleSQL refuses to parse, as `AS at` did
test('no BigQuery text of a journal-check query aliases a GoogleSQL reserved word', () => {
  const texts = { prRowsSql: prRowsSql([1, 2]).bigquery, gateSql: gateSql([1]).bigquery, repoColumnSql: repoColumnSql().bigquery, repoRowsSql: repoRowsSql(['cars']), inboxNamesSql: inboxNamesSql().bigquery, ledgerSql: ledgerSql().bigquery, testParitySql: testParitySql().bigquery, reviewParitySql: reviewParitySql().bigquery };
  assert.deepEqual(reservedAliases("SELECT FORMAT_TIMESTAMP('%Y', l.recorded_at) AS at, x AS found"), ['AT']);
  for (const [name, sql] of Object.entries(texts)) assert.deepEqual(reservedAliases(sql), [], name);
  assert.match(ledgerSql().bigquery, /\) AS ledger_at,/);
});
