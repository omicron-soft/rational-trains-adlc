import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { systemRoot } from '../../lib/system-root.mjs';
import { DASHBOARD_VIEWS } from '../../quality/dashboard-link.mjs';
import { fixtureJournal } from '../../quality/check-views/sqlite.mjs';
import { SIZE_EFFECT_CASE, SIZE_EFFECT_COLUMNS, SIZE_EFFECT_ORDER, SIZE_EFFECT_WANT, checkSizeEffect, sizeEffectRow, sizeEffectSql } from '../../quality/check-views/size-effect.mjs';
import { readsOf } from '../../quality/check-views/unchanged.mjs';
import { twins } from '../../quality/sqlite-views.mjs';
import { VIEWS as order } from '../../quality/journal-install.mjs';

const VIEW = 'v_car_size_effect';
const quality = path.join(systemRoot(), 'quality');
const read = (file) => fs.readFileSync(path.join(quality, file), 'utf8');
const views = () => Object.fromEntries(fs.readdirSync(path.join(quality, 'views')).filter((f) => f.endsWith('.sql')).map((f) => [f.slice(0, -4), read(`views/${f}`)]));

// protects: a view the normal setup path never makes, or makes before what it reads
test('#802 the views step makes v_car_size_effect after every view it reads; it is a twin, and no dashboard source', () => {
  assert.ok(order.includes(VIEW));
  const reads = readsOf(read(`views/${VIEW}.sql`));
  assert.deepEqual(reads.sort(), ['car_commits_latest', 'car_costs_latest', 'car_events_latest', 'cars_latest', 'main_commits_latest', 'railgun_lines', 'review_runs_latest', 'trains_latest', 'v_pr_size']);
  for (const used of reads) assert.ok(order.indexOf(used) < order.indexOf(VIEW), `${used} is made after ${VIEW}`);
  assert.ok(twins().some((t) => t.name === VIEW && t.file));
  assert.ok(!DASHBOARD_VIEWS.includes(VIEW));
});

// protects: the SQLite twin answering otherwise than the case check-views.mjs runs on BigQuery
test('#802 SQLite: a release with cars in three bins, its hotfix and revert the release\'s, a car\'s own revert its escape', () => {
  const db = fixtureJournal({ rows: SIZE_EFFECT_CASE });
  try {
    const got = db.query(`SELECT ${SIZE_EFFECT_COLUMNS.join(', ')} FROM ${VIEW} ORDER BY ${SIZE_EFFECT_ORDER}`).map(sizeEffectRow);
    assert.deepEqual(got, SIZE_EFFECT_WANT);
  } finally {
    db.close();
  }
});

// protects: the BigQuery fixture reading a production table, or check-views judging a wrong answer right
test("#802 BigQuery: the fixture reads only its rows, and check-views' line passes on the want and fails otherwise", async () => {
  const sql = sizeEffectSql(views());
  assert.ok(!sql.includes('{{project}}.{{dataset}}'), 'a production table is read');
  for (const table of Object.keys(SIZE_EFFECT_CASE)) assert.match(sql, new RegExp(`fx_${table} AS \\(`));
  const said = [];
  const asRows = (rows) => rows.map((r) => Object.fromEntries(SIZE_EFFECT_COLUMNS.map((k, i) => [k, r[i]])));
  await checkSizeEffect({ sql: views(), run: async () => asRows(SIZE_EFFECT_WANT), say: (ok, line) => said.push([ok, line]) });
  await checkSizeEffect({ sql: views(), run: async () => asRows(SIZE_EFFECT_WANT.slice(1)), say: (ok, line) => said.push([ok, line]) });
  assert.deepEqual(said.map(([ok]) => ok), [true, false]);
  assert.match(said[1][1], /^v_car_size_effect on fixtures: got /);
});

// protects: a release-level hotfix or revert read as a defect of each car, or an unknown read as 0
test('#802 the case says what each column means: the release association apart, unknowns empty', () => {
  const col = (name) => SIZE_EFFECT_COLUMNS.indexOf(name);
  const bins = Object.fromEntries(SIZE_EFFECT_WANT.map((r) => [`${r[0]} ${r[1]}`, r]));
  const released = ['250 0-100', '250 101-200', '250 301-400'];
  assert.deepEqual(released.map((b) => bins[b][col('release_hotfix_cars')]), [1, 1, 1], "the hotfix after 0.9.8.0 is each of its bins' association");
  assert.deepEqual(released.map((b) => bins[b][col('car_reverts')]), [0, 1, 0], 'only the car reverted on its own escapes');
  assert.equal(bins['500 unknown'][col('car_reverts')], 0, 'a revert before production is no escape');
  assert.deepEqual([bins['500 unknown'][col('code_lines')], bins['500 unknown'][col('dev_tokens_per_car')]], [null, null]);
  assert.deepEqual(['500 401+', '500 unknown'].map((b) => bins[b][col('open_windows')]), [1, 1]);
});
