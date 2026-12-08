import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { renderTemplate } from '../../lib/config.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { COUPLING_COLUMNS, COUPLING_WANT, couplingRow, couplingSql, couplingTables } from '../../quality/check-views/coupling.mjs';
import { fixtureJournal } from '../../quality/check-views/sqlite.mjs';
import { couplingReport, hotSql, pairsSql, readCoupling } from '../../quality/coupling.mjs';
import { ofRepo } from '../../quality/journal.mjs';
import { BIGQUERY_ONLY, TWINS_DIR, VIEWS_DIR } from '../../quality/sqlite-views.mjs';

const REPO = renderTemplate(/'([^']*)'/.exec(ofRepo())?.[1] ?? '');
const skipList = (/** @type {string} */ text) => /NOT IN \(([^)]+)\)/.exec(text.replace(/--[^\n]*/g, ''))?.[1];
const fileOf = (/** @type {string} */ dir, /** @type {string} */ view) => fs.readFileSync(path.join(dir, `${view}.sql`), 'utf8');

// protects: a twin that drifts from the BigQuery view's pairs, Jaccard, domains, hot paths or train lists
test('[2114-4092f4] v_cochange and v_hot_paths on a SQLite journal give COUPLING_WANT for COUPLING_ROWS, with the BigQuery files\' DOMAIN_SKIP', () => {
  const fx = fixtureJournal({ asRows: couplingTables(REPO) });
  try {
    for (const view of Object.keys(COUPLING_COLUMNS)) assert.deepEqual(fx.query(couplingSql({}, view)).map((r) => couplingRow(r, view)), COUPLING_WANT[view], view);
  } finally {
    fx.close();
  }
  assert.equal(skipList(fileOf(TWINS_DIR, 'v_cochange')), skipList(fileOf(VIEWS_DIR, 'v_cochange')));

  const odd = ['src/we"ird/a.js', 'lib/odd\\dir/b.js'];
  const rows = { cars: [1, 2, 3].map((pr) => ({ pr, car_issue: pr, train_issue: 9300, branch: `feat/${pr}`, merged_at: '2026-10-01T12:00:00Z' })), lines: [1, 2, 3].flatMap((pr) => odd.map((p) => ({ kind: 'diff', pr, path: p, class: 'code', additions: 1, deletions: 0 }))) };
  const quoted = fixtureJournal({ asRows: couplingTables(REPO, rows) });
  try {
    assert.deepEqual(quoted.query('SELECT file_a, file_b, domain_a, domain_b FROM v_cochange').map((r) => [r.file_a, r.file_b, r.domain_a, r.domain_b]), [[odd[1], odd[0], 'odd\\dir', 'we"ird']]);
  } finally {
    quoted.close();
  }
});

// protects: the report on SQLite printing "not this deployment's", or a train filter that misses on the JSON list
test('[2114-3d9697] the coupling report on a SQLite journal prints the pairs and hot paths, filtered by the train', async () => {
  const fx = fixtureJournal({ asRows: couplingTables(REPO) });
  try {
    const of = async (/** @type {number} */ train) => readCoupling({ train, token: 'sqlite', queryImpl: async (sql) => fx.query(sql) });
    const md = couplingReport(await of(9211), { train: 9211 });
    assert.doesNotMatch(md, /not this deployment's|BigQuery only/);
    assert.match(md, /\*\*Cross-domain share: 1 of 3 pairs \(33%\)\*\*/);
    assert.match(md, /\| `src\/pages\/property\/ExpenseFormDialog\.js` \| `src\/pages\/property\/RentReceiptFormDialog\.js` \| 4 \| 4 \/ 4 \| 1\.00 \| property \(one\) \|/);
    assert.match(md, /\| `src\/pages\/myRatioV2\/HeroBand\.js` \| `src\/shared\/domain\/property\/rentTax\.js` \| 4 \| 4 \/ 6 \| 0\.67 \| myRatioV2 → property \|/);
    assert.match(md, /\| `src\/context\/UserContext\.js` \| 3 \| 3 \| 30 \| 6 \|/);
    const at9209 = await of(9209);
    assert.deepEqual([at9209.pairs.length, at9209.hot.map((h) => h.path)], [0, ['src/utils/analytics.js', 'src/context/UserContext.js']]);
    assert.deepEqual((await of(9210)).pairs.map((p) => p.file_a), ['src/pages/property/ExpenseFormDialog.js', 'src/pages/myRatioV2/HeroBand.js']);
  } finally {
    fx.close();
  }
  const run = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', 'quality/coupling.mjs', '--train', '9211'], { cwd: systemRoot(), encoding: 'utf8', env: { ...process.env, RT_GCP_PROJECT: 'none' } });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /^### Coupling in train #9211\n\nTelemetry, never a gate\.[\s\S]*#### Hot paths\n\nNone\./);
});

// protects: the BigQuery reads changed while their SQLite form was added
test('[2114-c7229b] the BigQuery texts of pairsSql and hotSql are unchanged, character for character', () => {
  const repo = ofRepo();
  for (const train of [null, 9211]) {
    const of = train == null ? '' : ` AND ${train} IN UNNEST(train_issues)`;
    assert.equal(pairsSql({ train }).bigquery, `SELECT file_a, file_b, domain_a, domain_b, cross_domain, cochanges, cars_a, cars_b, jaccard
FROM \`{{project}}.{{dataset}}.v_cochange\` WHERE ${repo}${of}
ORDER BY jaccard DESC, cochanges DESC, file_a, file_b`);
    assert.equal(hotSql({ train }).bigquery, `SELECT path, trains, cars, additions, deletions
FROM \`{{project}}.{{dataset}}.v_hot_paths\` WHERE ${repo}${of}
ORDER BY trains DESC, cars DESC, path`);
  }
  assert.match(pairsSql({ train: 9211 }).sqlite, / AND 9211 IN \(SELECT value FROM json_each\(train_issues\)\)\n/);
  assert.throws(() => hotSql({ train: '1; DROP' }), /not a train issue/);
});

// protects: a coupling view left BigQuery's only, or a twin --check cannot make or read
test('[2114-68af88] neither view is BIGQUERY_ONLY, and sqlite-views.mjs --check reads both views and both reads OK', () => {
  assert.deepEqual(['v_cochange', 'v_hot_paths'].filter((v) => Object.hasOwn(BIGQUERY_ONLY, v)), []);
  const check = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', 'quality/sqlite-views.mjs', '--check'], { cwd: systemRoot(), encoding: 'utf8' });
  assert.equal(check.status, 0, check.stdout);
  for (const line of ['OK    view v_cochange', 'OK    view v_hot_paths', 'OK    read quality/coupling.mjs pairsSql', 'OK    read quality/coupling.mjs hotSql']) assert.ok(check.stdout.split('\n').includes(line), line);
});
