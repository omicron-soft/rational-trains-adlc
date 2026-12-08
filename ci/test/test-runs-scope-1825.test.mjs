// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { runRow, SCOPE_COLUMNS, scopeColumns, wrapperRow } from '../../quality/testRuns.mjs';
import { LATE_GROUPS, lateColumnsNamed, readSelection, writeTestRun } from '../../quality/write-test-run.mjs';
import { PENDING_COLUMNS } from '../../quality/check-views/unchanged.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const RUN = '2026-10-30T10-00-00Z_feat-1825-test-runs-scope_a95f3d39_496eaa';
const SUMMARY = {
  kind: 'app-tests',
  verdict: 'PASSED',
  branch: 'feat/1825-test-runs-scope',
  commit: 'a95f3d39',
  run: RUN,
  tests: { total: 8, passed: 8, failed: 0, skipped: 0 },
  files: { total: 3, failed: 0 },
  vitest: { status: 0, seconds: 20, wroteReport: true },
  lint: { status: 0, errors: 0, warnings: 0 },
  seconds: 40,
};
const AFFECTED = { scope: 'affected', reason: 'a car', base: 'abc123', changed: ['src/a.js'], always: ['src/test/doctrine/x.test.js'] };
const ok = (body = {}) => ({ ok: true, status: 200, text: async () => JSON.stringify(body) });
const pick = (row) => Object.fromEntries(SCOPE_COLUMNS.map((c) => [c, row[c]]));

function report(selection) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'w1825-'));
  fs.writeFileSync(path.join(dir, 'summary.json'), JSON.stringify(SUMMARY));
  fs.writeFileSync(path.join(dir, 'vitest.json'), fs.readFileSync(path.join(here, 'fixtures/vitest-small.json')));
  if (selection !== undefined) fs.writeFileSync(path.join(dir, 'test-selection.json'), typeof selection === 'string' ? selection : JSON.stringify(selection));
  return dir;
}

test('the scope and the files selected, from the selection', () => {
  assert.deepEqual(pick(runRow(SUMMARY, { runId: RUN, selection: AFFECTED })), { scope: 'affected', files_selected: 3 });
  assert.deepEqual(pick(runRow(SUMMARY, { runId: RUN, selection: { scope: 'full', reason: 'RT_TEST_SCOPE=full' } })), { scope: 'full', files_selected: null });
  for (const none of [undefined, null, {}, { scope: 'some' }, { scope: 'AFFECTED' }, 'affected']) {
    assert.deepEqual(scopeColumns(/** @type {any} */ (none), 3), { scope: null, files_selected: null }, JSON.stringify(none));
  }
  assert.deepEqual(pick(runRow({ ...SUMMARY, vitest: { status: 1, wroteReport: false } }, { runId: RUN, selection: AFFECTED })), { scope: 'affected', files_selected: null });
  assert.deepEqual(pick(wrapperRow({ ...SUMMARY, selection: AFFECTED, exit: 0, report: 'x' })), { scope: 'affected', files_selected: 3 });
  assert.deepEqual(pick(wrapperRow({ ...SUMMARY, exit: 0, report: 'x' })), { scope: null, files_selected: null });
  const schema = JSON.parse(fs.readFileSync(path.join(here, '../../quality/schema/test_runs.json'), 'utf8'));
  const names = schema.map((f) => f.name);
  assert.deepEqual(names.slice(names.indexOf('survey'), names.indexOf('files_selected') + 1), ['survey', 'scope', 'files_selected']);
  assert.deepEqual(schema.slice(names.indexOf('scope'), names.indexOf('files_selected') + 1).map((f) => [f.type, f.mode]), [['STRING', 'NULLABLE'], ['INT64', 'NULLABLE']]);
  assert.ok(LATE_GROUPS.includes(SCOPE_COLUMNS));
  assert.deepEqual(lateColumnsNamed('test_runs: row 0 refused: {"location":"scope","message":"no such field: scope."}'), [...SCOPE_COLUMNS]);
  assert.deepEqual(PENDING_COLUMNS.filter((e) => e.by === '#1825').map((e) => [e.columns, e.tables, e.views]), [[SCOPE_COLUMNS, ['test_runs'], []]]);
});

test('a file count the report could not take selects no figure, as files_total (L16)', () => {
  // protects: files_selected never records the partial count files_total refuses (#459)
  const partial = { ...SUMMARY, files: { total: 0, unsupported: 3 } };
  assert.deepEqual([runRow(partial, { runId: RUN, selection: AFFECTED }).files_total, pick(runRow(partial, { runId: RUN, selection: AFFECTED }))], [null, { scope: 'affected', files_selected: null }]);
});

test("the writer reads the run's selection, and a run without one is as before", async () => {
  const sent = [];
  const fetchImpl = async (url, init) => (url.includes('/tables/test_runs/') && sent.push(...JSON.parse(init.body).rows.map((r) => r.json)), ok());
  const write = async (dir, extra = {}) => {
    sent.length = 0;
    const result = await writeTestRun({ report: dir, run: RUN, recordedAt: '2026-10-30T10:05:00.000Z', ...extra }, { token: 't', fetchImpl });
    assert.equal(result.ok, true, result.error);
    return sent[0];
  };
  assert.deepEqual(pick(await write(report(AFFECTED))), { scope: 'affected', files_selected: 3 });
  const elsewhere = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'w1825-')), 'test-selection.json');
  fs.writeFileSync(elsewhere, JSON.stringify({ scope: 'full', reason: 'release' }));
  assert.deepEqual(pick(await write(report(AFFECTED), { selection: elsewhere })), { scope: 'full', files_selected: null });
  const before = await write(report());
  assert.deepEqual(pick(before), { scope: null, files_selected: null });
  const { scope: _s, files_selected: _f, ...rest } = before;
  const old = runRow(SUMMARY, { runId: RUN, source: 'build', recordedAt: '2026-10-30T10:05:00.000Z' });
  assert.deepEqual(rest, Object.fromEntries(Object.entries(old).filter(([k, v]) => !SCOPE_COLUMNS.includes(k) && !(k === 'failed_gates' && v == null))));
  assert.deepEqual(pick(await write(report('{ not json'))), { scope: null, files_selected: null });
  assert.equal(readSelection(path.join(os.tmpdir(), 'w1825-none', 'test-selection.json')), null);
  assert.match(fs.readFileSync(path.join(here, '../../quality/write-test-run.mjs'), 'utf8'), /reportUploaded, selection: args\.selection \}\)/);
});

test('a table without the columns still takes the row, without them, and says so', async () => {
  const sent = [];
  const fetchImpl = async (url, init) => {
    const rows = JSON.parse(init.body).rows.map((r) => r.json);
    const table = url.split('/tables/')[1].split('/')[0];
    if (table === 'test_runs' && rows.some((r) => 'scope' in r || 'files_selected' in r)) {
      return ok({ insertErrors: [{ index: 0, errors: [{ reason: 'invalid', location: 'scope', debugInfo: '', message: 'no such field: scope.' }] }] });
    }
    sent.push([table, rows]);
    return ok();
  };
  const result = await writeTestRun({ report: report(AFFECTED), run: RUN }, { token: 't', fetchImpl });
  assert.equal(result.ok, true, result.error);
  assert.equal(result.runs, 1);
  assert.equal(result.files, 3);
  assert.match(result.schemaBehind, /test_runs has no scope, files_selected yet \(bash rational-trains\/quality\/setup\.sh --tables adds them\)/);
  const [[table, [row]]] = sent;
  assert.equal(table, 'test_runs');
  assert.equal(row.survey, null, 'the columns of other changes stay');
  assert.ok(!('scope' in row) && !('files_selected' in row));
});
