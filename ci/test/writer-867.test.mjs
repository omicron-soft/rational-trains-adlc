// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import './fixtures/as-product.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { append, query } from '../../quality/journal.mjs';
import { GATE_COLUMNS, runRow, typeCheckedColumns, wrapperRow } from '../../quality/testRuns.mjs';
import { LATE_GROUPS, lateColumnsNamed, writeTestRun } from '../../quality/write-test-run.mjs';
import { failedGatesSql, gatesPending } from '../../quality/check-views.mjs';
import { tooLarge, unchangedSql } from '../../quality/check-views/unchanged.mjs';
import { labelOf, readableFailure, summarise, summaryLines, TIMED_OUT, typesText } from '../report.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const RUN = '2026-10-17T02-48-09Z_fix-867-cloud-test-writer_a95f3d39_496eaa';
const SUMMARY = {
  kind: 'app-tests',
  verdict: 'PASSED',
  branch: 'fix/867-cloud-test-writer',
  commit: 'a95f3d39',
  run: RUN,
  tests: { total: 10, passed: 10, failed: 0, skipped: 0 },
  files: { total: 2, failed: 0 },
  vitest: { status: 0, seconds: 100, wroteReport: true },
  lint: { status: 0, errors: 0, warnings: 0 },
  typecheck: { status: 0, errors: 0 },
  typeChecked: { checked: 412, total: 731, pct: 56.4 },
  reviewer: { present: true, status: 0, pass: 1, fail: 0 },
  ci: { present: true, status: 0, pass: 1, fail: 0 },
  seconds: 120,
  failures: [],
  brokenFiles: [],
};
const ok = (body = {}) => ({ ok: true, status: 200, text: async () => JSON.stringify(body) });

test('the typed share is recorded, and a share not counted is NULL, never 0', () => {
  const row = runRow(SUMMARY, { runId: RUN });
  assert.deepEqual([row.type_checked_pct, row.type_checked_files, row.type_checked_total], [56.4, 412, 731]);
  assert.equal(wrapperRow({ ...SUMMARY, exit: 0, report: 'x' }).type_checked_pct, 56.4);
  const none = { type_checked_pct: null, type_checked_files: null, type_checked_total: null };
  assert.deepEqual(typeCheckedColumns(null), none);
  assert.deepEqual(typeCheckedColumns(undefined), none);
  const { typeChecked, ...older } = SUMMARY;
  assert.ok(typeChecked);
  assert.equal(runRow(older, { runId: RUN }).type_checked_pct, null);
  for (const bad of [{ checked: 0, total: 0, pct: 0 }, { checked: 1, total: 2 }, { checked: '1', total: 2, pct: 50 }, { checked: 3, total: 2, pct: 150 }, { checked: 1, total: 2, pct: Number.NaN }, 'nope']) {
    assert.deepEqual(typeCheckedColumns(bad), none, JSON.stringify(bad));
  }
  assert.deepEqual(typeCheckedColumns({ checked: 0, total: 5, pct: 0 }), { type_checked_pct: 0, type_checked_files: 0, type_checked_total: 5 });
  const schema = JSON.parse(fs.readFileSync(path.join(here, '../../quality/schema/test_runs.json'), 'utf8'));
  const types = Object.fromEntries(schema.map((f) => [f.name, f.type]));
  assert.deepEqual([types.type_checked_pct, types.type_checked_files, types.type_checked_total], ['FLOAT64', 'INT64', 'INT64']);
  for (const name of Object.keys(row)) assert.ok(name in types, `${name} has no column`);
  const latest = fs.readFileSync(path.join(here, '../../quality/views/test_runs_latest.sql'), 'utf8');
  for (const name of ['type_checked_pct', 'type_checked_files', 'type_checked_total']) assert.match(latest, new RegExp(`ARRAY_AGG\\(${name} IGNORE NULLS ORDER BY recorded_at DESC LIMIT 1\\)\\[SAFE_OFFSET\\(0\\)\\] AS ${name},`));
});

test('the failed gates are recorded, and a summary without them is NULL', () => {
  const failed = { ...SUMMARY, verdict: 'FAILED', failedGates: ['format', 'typing', 'product:qa'], format: { present: true, status: 1 }, typecheck: { status: 2, errors: 3 }, typing: { state: 'judged', failed: true }, services: { present: true, status: 0 } };
  const pick = (row) => Object.fromEntries(GATE_COLUMNS.map((c) => [c, row[c]]));
  assert.deepEqual(pick(runRow(failed, { runId: RUN })), { failed_gates: ['format', 'typing', 'product:qa'], typing_failed: true, format_status: 1, typecheck_errors: 3, services_status: 0 });
  assert.deepEqual(pick(wrapperRow({ ...failed, exit: 1, report: 'x' })), pick(runRow(failed, { runId: RUN })));
  assert.deepEqual(runRow({ ...SUMMARY, failedGates: [] }, { runId: RUN }).failed_gates, []);
  const none = { failed_gates: null, typing_failed: null, format_status: null, typecheck_errors: null, services_status: null };
  const { failedGates: _g, ...older } = failed;
  assert.deepEqual(pick(runRow(older, { runId: RUN })), none);
  assert.deepEqual(pick(runRow(SUMMARY, { runId: RUN })), none);
  assert.deepEqual(pick(runRow({ ...SUMMARY, failedGates: [], typecheck: { present: false, status: null, errors: 0 }, format: { present: false, status: null }, services: { present: false, status: null }, typing: null }, { runId: RUN })), { ...none, failed_gates: [] });
  assert.equal(runRow({ ...SUMMARY, failedGates: ['typecheck'], typecheck: { status: null, errors: 0 } }, { runId: RUN }).typecheck_errors, null);
  const schema = Object.fromEntries(JSON.parse(fs.readFileSync(path.join(here, '../../quality/schema/test_runs.json'), 'utf8')).map((f) => [f.name, [f.type, f.mode]]));
  assert.deepEqual(GATE_COLUMNS.map((c) => schema[c]), [['STRING', 'REPEATED'], ['BOOL', 'NULLABLE'], ['INT64', 'NULLABLE'], ['INT64', 'NULLABLE'], ['INT64', 'NULLABLE']]);
  assert.ok(LATE_GROUPS.includes(GATE_COLUMNS));
  assert.deepEqual(lateColumnsNamed('no such field: failed_gates.'), [...GATE_COLUMNS]);
  const latest = fs.readFileSync(path.join(here, '../../quality/views/test_runs_latest.sql'), 'utf8');
  assert.match(latest, /\(ARRAY_AGG\(IF\(from_summary, STRUCT\(failed_gates AS gates\), NULL\) IGNORE NULLS ORDER BY recorded_at DESC LIMIT 1\)\[SAFE_OFFSET\(0\)\]\)\.gates AS failed_gates,/);
  for (const name of GATE_COLUMNS.slice(1)) assert.match(latest, new RegExp(`ARRAY_AGG\\(${name} IGNORE NULLS ORDER BY recorded_at DESC LIMIT 1\\)\\[SAFE_OFFSET\\(0\\)\\] AS ${name},`));
  const views = { test_runs_latest: latest };
  const compared = unchangedSql('test_runs_latest', views, { tables: ['test_runs'], haveRepo: new Set(['test_runs']), added: GATE_COLUMNS });
  assert.match(compared, /JSON_REMOVE\(TO_JSON\(t, stringify_wide_numbers => TRUE\), '\$\.repo', '\$\.failed_gates', '\$\.typing_failed', '\$\.format_status', '\$\.typecheck_errors', '\$\.services_status'\)/);
  assert.match(failedGatesSql(), /WHERE verdict = 'FAILED' AND from_summary AND \(typing_failed IS NOT NULL OR format_status IS NOT NULL OR typecheck_errors IS NOT NULL OR services_status IS NOT NULL\)/);
  assert.equal(gatesPending('Unrecognized name: failed_gates at [40:3]', new Set()), true);
  assert.equal(gatesPending('Unrecognized name: failed_gates at [40:3]', new Set(['test_runs'])), false);
  assert.equal(gatesPending('Unrecognized name: lint_errorz', new Set()), false);
});

test('a report that did not upload is no link', async () => {
  assert.match(runRow(SUMMARY, { runId: RUN }).report_url, /report\.html$/);
  assert.equal(runRow(SUMMARY, { runId: RUN, reportUploaded: false }).report_url, null);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'w867-'));
  fs.writeFileSync(path.join(dir, 'summary.json'), JSON.stringify(SUMMARY));
  const rows = [];
  const fetchImpl = async (url, init) => (rows.push(...JSON.parse(init.body).rows.map((r) => r.json)), ok());
  await writeTestRun({ report: dir, run: RUN, reportUploaded: false }, { token: 't', fetchImpl });
  assert.equal(rows[0].report_url, null);
  rows.length = 0;
  await writeTestRun({ report: dir, run: RUN }, { token: 't', fetchImpl });
  assert.match(rows[0].report_url, /report\.html$/);
  const script = fs.readFileSync(path.join(here, '../run-tests.sh'), 'utf8');
  assert.match(script, /\|\| \{ uploaded=0;/);
  assert.match(script, /write-test-run\.mjs --report "\$src\/report" --run "\$\{RUN_DIR\}" --uploaded "\$uploaded"/);
});

test('a run of 600 file rows is one request, and a split write says what landed', async () => {
  const rows = Array.from({ length: 600 }, (_, i) => ({ run_id: RUN, path: `src/test/f${i}.test.js`, source: 'build' }));
  const sizes = [];
  const n = await append('test_files', rows, { token: 't', version: null, fetchImpl: async (url, init) => (sizes.push(JSON.parse(init.body).rows.length), ok()) });
  assert.equal(n, 600);
  assert.deepEqual(sizes, [600]);
  let call = 0;
  const split = append('test_files', rows.slice(0, 5), {
    token: 't',
    repo: null,
    version: null,
    limits: { maxRows: 3 },
    fetchImpl: async () => ((call += 1) === 1 ? ok() : { ok: false, status: 503, text: async () => 'backend error' }),
  });
  await assert.rejects(split, /test_files: 503 backend error \(an earlier request wrote the first 3 of 5 rows\)/);
  const bySize = [];
  await append('test_files', rows.slice(0, 4), { token: 't', version: null, limits: { maxBytes: 300 }, fetchImpl: async (url, init) => (bySize.push(JSON.parse(init.body).rows.length), ok()) });
  assert.deepEqual(bySize, [2, 2]);
});

test('a refused request names the invalid row, not a stopped one', async () => {
  const rows = Array.from({ length: 4 }, (_, i) => ({ run_id: RUN, path: `p${i}`, source: 'build' }));
  const insertErrors = [
    { index: 0, errors: [{ reason: 'stopped', message: '' }] },
    { index: 1, errors: [{ reason: 'stopped', message: '' }] },
    { index: 2, errors: [{ reason: 'invalid', location: 'seconds', message: 'Cannot convert value to floating point.' }] },
    { index: 3, errors: [{ reason: 'stopped', message: '' }] },
  ];
  await assert.rejects(append('test_files', rows, { token: 't', fetchImpl: async () => ok({ insertErrors }) }), /test_files: row 2 refused: .*"reason":"invalid".*seconds/);
  await assert.rejects(append('test_files', rows, { token: 't', fetchImpl: async () => ok({ insertErrors: [insertErrors[1]] }) }), /row 1 refused: .*stopped/);
});

test('every request has a deadline', async () => {
  const signals = [];
  const fetchImpl = async (url, init) => {
    signals.push(init?.signal);
    if (url.includes('/insertAll')) return ok();
    return ok({ jobComplete: true, schema: { fields: [{ name: 'a' }] }, rows: [{ f: [{ v: '1' }] }] });
  };
  await append('test_runs', [{ run_id: RUN, source: 'build' }], { token: 't', fetchImpl });
  await query('SELECT 1 AS a', { token: 't', fetchImpl });
  assert.equal(signals.length, 3, 'the schema read for rt_version (#1749), the insert, the query');
  for (const signal of signals) assert.ok(signal instanceof AbortSignal, 'a request went out with no deadline');
  const adapter = fs.readFileSync(path.join(here, '../../quality/bigquery.mjs'), 'utf8');
  assert.equal((adapter.match(/await fetchImpl\(/g) ?? []).length + (adapter.match(/=>\s*\n?\s*fetchImpl\(/g) ?? []).length, (adapter.match(/signal: deadline\(\w*\)/g) ?? []).length);
});

test('a query reads every page', async () => {
  const urls = [];
  const fetchImpl = async (url, init) => {
    urls.push([init?.method ?? 'GET', url]);
    if (init?.method === 'POST') return ok({ jobComplete: true, jobReference: { jobId: 'job/1', location: 'EU' }, schema: { fields: [{ name: 'run_id' }] }, rows: [{ f: [{ v: 'a' }] }], pageToken: 'p+2' });
    if (url.includes('pageToken=p%2B2')) return ok({ rows: [{ f: [{ v: 'b' }] }], pageToken: 'p3' });
    return ok({ rows: [{ f: [{ v: 'c' }] }] });
  };
  const rows = await query('SELECT DISTINCT run_id FROM `{{project}}.{{dataset}}.test_runs`', { token: 't', fetchImpl });
  assert.deepEqual(rows, [{ run_id: 'a' }, { run_id: 'b' }, { run_id: 'c' }]);
  assert.equal(urls.length, 3);
  assert.match(urls[1][1], /\/queries\/job%2F1\?location=EU&pageToken=p%2B2&timeoutMs=30000$/);
  let pages = 0;
  const flaky = async (url, init) => {
    if (init?.method === 'POST') return ok({ jobComplete: true, jobReference: { jobId: 'j' }, schema: { fields: [{ name: 'x' }] }, rows: [{ f: [{ v: '1' }] }], pageToken: 't' });
    pages += 1;
    return pages === 1 ? { ok: false, status: 503, text: async () => 'busy' } : ok({ rows: [{ f: [{ v: '2' }] }] });
  };
  assert.deepEqual(await query('SELECT 1', { token: 't', fetchImpl: flaky, retryMs: 0 }), [{ x: '1' }, { x: '2' }]);
  assert.equal(pages, 2);
  const broken = async (url, init) => (init?.method === 'POST' ? ok({ jobComplete: true, jobReference: { jobId: 'j' }, schema: { fields: [{ name: 'x' }] }, rows: [], pageToken: 't' }) : { ok: false, status: 500, text: async () => 'oops' });
  await assert.rejects(query('SELECT 1', { token: 't', fetchImpl: broken, retryMs: 0 }), /page 2: 500 oops/);
});

test('a slow query is waited for, up to its budget, by polling its job', async () => {
  const urls = [];
  let polls = 0;
  const pending = { jobComplete: false, jobReference: { jobId: 'job-1', location: 'EU' } };
  const slow = async (url, init) => {
    urls.push(url);
    if (init?.method === 'POST') return ok(pending);
    polls += 1;
    return ok(polls < 2 ? pending : { jobComplete: true, schema: { fields: [{ name: 'n' }] }, rows: [{ f: [{ v: '7' }] }] });
  };
  assert.deepEqual(await query('SELECT 7 AS n', { token: 't', fetchImpl: slow, pollMs: 0 }), [{ n: '7' }]);
  assert.equal(polls, 2);
  assert.match(urls[1], /\/queries\/job-1\?location=EU&timeoutMs=\d+$/);
  let clock = 0;
  const never = async () => ((clock += 31_000), ok(pending));
  await assert.rejects(query('SELECT 1', { token: 't', fetchImpl: never, pollMs: 0, now: () => clock }), (error) => error.message === 'query: not complete within 120 s' && tooLarge(error.message));
  assert.equal(clock, 4 * 31_000, 'the first answer and three polls, then the budget is spent');
});

test("a refused query says BigQuery's reason on its first line", async () => {
  const body = JSON.stringify({ error: { code: 400, message: 'Syntax error: Unexpected keyword AT at [3:102]', errors: [{ reason: 'invalidQuery' }] } }, null, 2);
  const refused = async () => ({ ok: false, status: 400, text: async () => body });
  await assert.rejects(query('SELECT 1', { token: 't', fetchImpl: refused }), (error) => error.message.split('\n')[0] === 'query: 400 Syntax error: Unexpected keyword AT at [3:102]');
  const failedJob = async (url, init) => (init?.method === 'POST' ? ok({ jobComplete: false, jobReference: { jobId: 'j' } }) : { ok: false, status: 400, text: async () => body });
  await assert.rejects(query('SELECT 1', { token: 't', fetchImpl: failedJob, pollMs: 0 }), /^Error: query: 400 Syntax error: Unexpected keyword AT/);
});

test('a timeout Vitest names STACK_TRACE_ERROR is said to be a timeout', () => {
  const stack = 'Error: STACK_TRACE_ERROR\n    at task (file:///app/node_modules/@vitest/runner/dist/chunk-artifact.js:1784:27)\n    at /app/apps/web/src/test/a.test.jsx:436:3';
  assert.equal(readableFailure(stack).split('\n')[0], TIMED_OUT);
  assert.match(readableFailure(stack), /a\.test\.jsx:436:3/);
  assert.equal(readableFailure('AssertionError: expected 1 to be 2'), 'AssertionError: expected 1 to be 2');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'w867-'));
  const vitest = {
    numTotalTests: 2, numPassedTests: 0, numFailedTests: 2, startTime: 0,
    testResults: [{ name: '/app/apps/web/src/test/a.test.jsx', status: 'failed', startTime: 0, endTime: 1, assertionResults: [
      { fullName: 'slow one', status: 'failed', failureMessages: [stack] },
      { fullName: 'wrong one', status: 'failed', failureMessages: ['AssertionError: expected 1 to be 2'] },
    ] }],
  };
  fs.writeFileSync(path.join(dir, 'vitest.json'), JSON.stringify(vitest));
  const s = summarise(dir, { LINT_STATUS: '0', FORMAT_STATUS: '0', TYPECHECK_STATUS: '0', VITEST_STATUS: '1', REVIEWER_STATUS: 'absent', CI_STATUS: 'absent', SERVICES_STATUS: 'absent' }, { baselineDir: dir, changed: null });
  assert.deepEqual(s.failures.map((f) => [f.name, f.message.split('\n')[0], f.timedOut ?? false]), [['slow one', TIMED_OUT, true], ['wrong one', 'AssertionError: expected 1 to be 2', false]]);
  const out = execFileSync(process.execPath, [path.join(here, '../report.mjs'), dir], { encoding: 'utf8', env: { ...process.env, LINT_STATUS: '0', FORMAT_STATUS: '0', TYPECHECK_STATUS: '0', VITEST_STATUS: '1', REVIEWER_STATUS: 'absent', CI_STATUS: 'absent', SERVICES_STATUS: 'absent' } });
  assert.ok(out);
  const short = JSON.parse(fs.readFileSync(path.join(dir, 'summary.json'), 'utf8'));
  assert.deepEqual(short.failures, [{ file: 'src/test/a.test.jsx', name: 'slow one', timedOut: true }, { file: 'src/test/a.test.jsx', name: 'wrong one' }]);
  const lines = summaryLines(short);
  assert.ok(lines.includes('   FAIL src/test/a.test.jsx > slow one (timed out)'));
  assert.ok(lines.includes('   FAIL src/test/a.test.jsx > wrong one'));
});

test("the wrapper's types: not checked, failed with no error line, or the count", () => {
  assert.equal(typesText(undefined), 'not checked');
  assert.equal(typesText({ status: null, errors: 0 }), 'not checked');
  assert.equal(typesText({ status: 2, errors: 0 }), 'failed with no error line (see typecheck.txt)');
  assert.equal(typesText({ status: 0, errors: 0 }), '0 errors');
  assert.equal(typesText({ status: 1, errors: 1 }), '1 error');
  assert.equal(typesText({ status: 1, errors: 3 }), '3 errors');
  const line = summaryLines({ ...SUMMARY, verdict: 'FAILED', typecheck: { status: null, errors: 0 }, staticAnalysis: null })[0];
  assert.match(line, /; types not checked; /);
  const printed = execFileSync(process.execPath, [path.join(here, '../report.mjs'), '--print'], { encoding: 'utf8', input: JSON.stringify({ ...SUMMARY, typecheck: { status: 0, errors: 0 } }) });
  assert.match(printed, /^\n== PASSED: tests 10\/10 passed, .*; types 0 errors; reviewer lane 1 pass, 0 fail; runner lane 1 pass, 0 fail; static analysis not on this branch; 120s\n$/);
  const wrapper = fs.readFileSync(path.join(here, '../cloud-test.sh'), 'utf8');
  assert.match(wrapper, /printf '%s' "\$summary" \| node \$rt\/ci\/report\.mjs --print/);
  assert.doesNotMatch(wrapper, /s\.typecheck \?/);
});

test('a run with no label takes one from its branch', () => {
  assert.equal(labelOf('fix/867-cloud-test-writer'), 'car-867');
  assert.equal(labelOf('feat/1093-railgun'), 'car-1093');
  assert.equal(labelOf('train/0.5.20'), 'train-0.5.20');
  for (const none of ['main', 'detached', 'worktree-agent-aa83c5', 'feat/no-number', '', undefined]) assert.equal(labelOf(none), '', String(none));
  assert.equal(execFileSync(process.execPath, [path.join(here, '../report.mjs'), '--label-of', 'fix/867-x'], { encoding: 'utf8' }), 'car-867');
  const wrapper = fs.readFileSync(path.join(here, '../cloud-test.sh'), 'utf8');
  assert.match(wrapper, /\[ -z "\$label" \] && label=\$\(node \$rt\/ci\/report\.mjs --label-of "\$branch" \|\| true\)/);
  assert.ok(wrapper.indexOf('label=coverage') < wrapper.indexOf('--label-of'));
});

test('a table without the new columns still gets the run, without them, and says so', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'w867-'));
  fs.writeFileSync(path.join(dir, 'summary.json'), JSON.stringify(SUMMARY));
  fs.writeFileSync(path.join(dir, 'vitest.json'), fs.readFileSync(path.join(here, 'fixtures/vitest-small.json')));
  const sent = [];
  const fetchImpl = async (url, init) => {
    const rows = JSON.parse(init.body).rows.map((r) => r.json);
    const table = url.split('/tables/')[1].split('/')[0];
    if (table === 'test_runs' && rows.some((r) => 'type_checked_pct' in r)) {
      return ok({ insertErrors: [{ index: 0, errors: [{ reason: 'invalid', location: 'type_checked_pct', debugInfo: '', message: 'no such field: type_checked_pct.' }] }] });
    }
    sent.push([table, rows]);
    return ok();
  };
  const result = await writeTestRun({ report: dir, run: RUN }, { token: 't', fetchImpl });
  assert.equal(result.ok, true);
  assert.equal(result.runs, 1);
  assert.equal(result.files, 3);
  assert.match(result.schemaBehind, /test_runs has no type_checked_pct, type_checked_files, type_checked_total yet \(bash rational-trains\/quality\/setup\.sh --tables adds them\)/);
  const [table, [row]] = sent[0];
  assert.equal(table, 'test_runs');
  assert.deepEqual(Object.keys(runRow(SUMMARY, { runId: RUN })).filter((k) => !(k in row)), ['type_checked_pct', 'type_checked_files', 'type_checked_total', 'failed_gates']);
  const fine = await writeTestRun({ report: dir, run: RUN }, { token: 't', fetchImpl: async () => ok() });
  assert.equal(fine.schemaBehind, undefined);
  let calls = 0;
  const bad = await writeTestRun({ report: dir, run: RUN }, { token: 't', fetchImpl: async (url) => ((calls += url.endsWith('/insertAll') ? 1 : 0), ok({ insertErrors: [{ index: 0, errors: [{ reason: 'invalid', message: 'Cannot convert value' }] }] })) });
  assert.equal(bad.ok, false);
  assert.equal(calls, 1);
});
