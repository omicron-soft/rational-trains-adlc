// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { body, viewName, flakySql, FLAKY_CASE } from '../../quality/check-views.mjs';
import { dashboardUrl, viewQuery, DASHBOARD_VIEWS } from '../../quality/dashboard-link.mjs';
import { VIEWS as order } from '../../quality/journal-install.mjs';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../../quality');
const views = fs.readdirSync(path.join(root, 'views')).filter((f) => f.endsWith('.sql')).sort();
const read = (name) => fs.readFileSync(path.join(root, 'views', `${name}.sql`), 'utf8');

test("every view is made by journal-install.mjs's list, once, under its own name, after what it reads", () => {
  assert.deepEqual([...order].sort(), views.map((f) => f.replace(/\.sql$/, '')), 'one entry per view file');
  for (const file of views) {
    const name = file.replace(/\.sql$/, '');
    assert.equal(viewName(read(name)), name, `${file} creates another view`);
    for (const used of read(name).matchAll(/`\{\{project\}\}\.\{\{dataset\}\}\.([A-Za-z0-9_]+)`/g)) {
      if (used[1] === name || !order.includes(used[1])) continue;
      assert.ok(order.indexOf(used[1]) < order.indexOf(name), `${name} reads ${used[1]}, which the list makes later`);
    }
  }
  const shownOnGitHubOnly = ['v_train_scorecard', 'v_pr_size', 'v_hot_paths', 'v_cochange', 'v_benchmark', 'v_car_size_effect', 'v_manual_steps_by_kind', 'v_locked_tests'];
  const named = views.filter((f) => f.startsWith('v_')).map((f) => f.replace(/\.sql$/, ''));
  for (const name of shownOnGitHubOnly) assert.ok(named.includes(name) && !DASHBOARD_VIEWS.includes(name), `${name} is no longer a view outside the dashboard's sources`);
  assert.deepEqual(named.filter((name) => !shownOnGitHubOnly.includes(name)).sort(), [...DASHBOARD_VIEWS].sort());
});

test("the flaky fixture runs the views' own SQL on fixture rows only", () => {
  const sql = flakySql(read('test_files_flaky'), read('v_flaky_files'));
  assert.ok(!sql.includes('{{project}}.{{dataset}}'), 'a production table is still read');
  assert.ok(!/CREATE OR REPLACE VIEW/.test(sql));
  assert.match(sql, /HAVING failed_runs > 0 AND passed_runs > 0/);
  assert.equal((sql.match(/STRUCT\('/g) ?? []).length, FLAKY_CASE.files.length + FLAKY_CASE.runs.length);
  assert.equal(body('-- x\nCREATE OR REPLACE VIEW `p.d.v` AS\nSELECT 1'), 'SELECT 1');
});

test('the Linking URL opens the report with one source; every view has its query', () => {
  const url = new URL(dashboardUrl());
  assert.equal(url.origin + url.pathname, 'https://lookerstudio.google.com/reporting/create');
  assert.equal(url.searchParams.get('r.reportName'), 'Example Trains quality', 'its RT_SYSTEM_NAME (#470)');
  assert.equal(url.searchParams.get('ds.connector'), 'bigQuery');
  assert.equal(url.searchParams.get('ds.type'), 'CUSTOM_QUERY');
  assert.equal(url.searchParams.get('ds.billingProjectId'), 'example-project');
  assert.equal(url.searchParams.get('ds.sql'), viewQuery('v_cars'));
  assert.ok(![...url.searchParams.keys()].some((k) => /^ds\.ds\d/.test(k)));
  for (const view of DASHBOARD_VIEWS) assert.equal(viewQuery(view), `SELECT * FROM \`example-project.example_dataset.${view}\``);
});
