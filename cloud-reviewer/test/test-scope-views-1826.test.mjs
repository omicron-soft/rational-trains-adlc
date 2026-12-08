import '../../lib/test-names.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { body } from '../../quality/check-views/fixture.mjs';
import { readsOf, schemaTypes } from '../../quality/check-views/unchanged.mjs';
import { SCOPE_BASE, SCOPE_COUNTS, SCOPE_VIEWS, SCOPE_WITH_AFFECTED, SCORECARD_SCOPE_CASE, scopeSql } from '../../quality/check-views/scope.mjs';
import { SCORECARD_CASE } from '../../quality/check-views/scorecard.mjs';
import { systemRoot } from '../../lib/system-root.mjs';

const root = systemRoot();
const views = path.join(root, 'quality/views');
const sql = Object.fromEntries(
  fs
    .readdirSync(views)
    .filter((f) => f.endsWith('.sql'))
    .map((f) => [f.replace(/\.sql$/, ''), fs.readFileSync(path.join(views, f), 'utf8')]),
);
const TEST_TABLES = ['test_runs', 'test_files', 'test_runs_latest', 'test_files_latest', 'test_runs_cars', 'test_files_flaky'];
const FULL = /IFNULL\((?:r\.)?scope, 'full'\) = 'full'/;

test('every view of the test runs is classified once: full runs, every run, or both', () => {
  const classified = [...SCOPE_VIEWS.full, ...SCOPE_VIEWS.every, ...SCOPE_VIEWS.both];
  assert.equal(new Set(classified).size, classified.length, 'a view in two lists');
  const readers = Object.keys(sql).filter((name) => readsOf(sql[name]).some((t) => TEST_TABLES.includes(t) && t !== name));
  assert.deepEqual([...classified].sort(), [...readers, 'v_trains'].sort());
  assert.deepEqual(Object.keys(SCOPE_COUNTS).sort(), [...SCOPE_VIEWS.every].sort(), 'each process view counts the affected runs by a figure');
});

test('the filter is in each health view and in no process view; test_runs_latest serves the scope', () => {
  for (const name of SCOPE_VIEWS.full.filter((n) => n !== 'v_flaky_files')) assert.match(body(sql[name]), FULL, `${name} keeps full runs`);
  assert.deepEqual(readsOf(sql.v_flaky_files), ['test_files_flaky'], 'v_flaky_files is full through test_files_flaky alone');
  assert.equal([...body(sql.v_coverage_trend).matchAll(new RegExp(FULL, 'g'))].length, 2, 'both parts of the coverage trend');
  for (const name of SCOPE_VIEWS.every) assert.doesNotMatch(body(sql[name]), FULL, `${name} counts every run`);
  assert.match(sql.test_runs_latest, /\[SAFE_OFFSET\(0\)\] AS scope,\n.*\[SAFE_OFFSET\(0\)\] AS files_selected,/);
  const card = body(sql.v_train_scorecard);
  const cte = (name) => card.slice(card.indexOf(`\n${name} AS (`), card.indexOf('\n),', card.indexOf(`\n${name} AS (`)));
  assert.doesNotMatch(cte('runs'), FULL, "the train's run: any scope, its static figures are the tree's");
  // #2179: the coverage build and the nightly are both window_rows' 'coverage' rows.
  assert.match(cte('window_rows'), new RegExp(`'coverage'[\\s\\S]*?WHERE[^\\n]*${FULL.source}`), "the scorecard's coverage and nightly keep full builds");
  assert.match(cte('crap_builds'), FULL, "the scorecard's CRAP builds keep full builds");
});

test('the fixture: two journals that differ by affected runs only, on fixture rows only', () => {
  for (const journal of [SCOPE_BASE, SCOPE_WITH_AFFECTED]) {
    for (const [table, rows] of Object.entries(journal)) for (const row of rows) for (const key of Object.keys(row)) assert.ok(key in schemaTypes(table), `${table}.${key} is no column`);
  }
  assert.ok(SCOPE_BASE.test_runs.every((r) => r.scope !== 'affected'));
  const added = Object.entries(SCOPE_WITH_AFFECTED).flatMap(([t, rows]) => rows.filter((r) => !SCOPE_BASE[t].includes(r)).map((r) => [t, r]));
  assert.deepEqual(added.filter(([t]) => t === 'test_runs').map(([, r]) => [r.run_id, r.scope]), [['a1', 'affected'], ['a2', 'affected'], ['ac', 'affected']]);
  assert.ok(added.every(([t, r]) => t === 'test_runs' || ['a1', 'a2', 'ac'].includes(r.run_id)), 'every added row is an affected run');
  for (const view of [...SCOPE_VIEWS.full, ...SCOPE_VIEWS.every]) {
    const text = scopeSql(sql, view, SCOPE_WITH_AFFECTED);
    assert.ok(!text.includes('{{project}}.'), `${view} reads the project`);
    assert.match(text, /fx_test_(runs|files) AS \(SELECT \* FROM UNNEST/);
  }
  const changed = SCORECARD_SCOPE_CASE.runs.filter((r) => !SCORECARD_CASE.runs.includes(r)).map((r) => [r.run_id, r.scope]);
  assert.deepEqual(changed, [['r-9504-queue', 'affected'], ['c-9502-affected', 'affected']]);
});

test("the weekly report's query 6: health columns full only, runs and cost every run, the marker", () => {
  const text = fs.readFileSync(path.join(root, 'report/queries.sql'), 'utf8');
  const six = text.split(/\n(?=-- \d+\. )/).find((p) => p.startsWith('-- 6. ')).split('\n').filter((l) => !l.startsWith('--')).join('\n');
  for (const col of ['tests_total', 'vitest_seconds', 'wall_seconds']) assert.match(six, new RegExp(`IF\\(IFNULL\\(scope, 'full'\\) = 'full', ${col}, NULL\\)`));
  assert.match(six, /COUNT\(\*\) runs, COUNTIF\(verdict = 'PASSED'\) passed,/);
  assert.match(six, /ROUND\(SUM\(cost_usd\), 2\) cost,/);
  assert.match(six, /MIN\(MIN\(IF\(scope = 'affected', DATE\(started_at, '[^']+'\), NULL\)\)\) OVER \(\) affected_since/);
});
