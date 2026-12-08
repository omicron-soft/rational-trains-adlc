import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { systemPrefix } from '../../lib/system-root.mjs';
import { BIGQUERY_ONLY, checkTwins, coverageGaps, noTwin, readTwin, twins, VIEWS_DIR } from '../../quality/sqlite-views.mjs';

const copyOfViews = (extra) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-views-'));
  fs.cpSync(VIEWS_DIR, dir, { recursive: true });
  for (const [name, sql] of Object.entries(extra)) fs.writeFileSync(path.join(dir, `${name}.sql`), sql);
  return dir;
};

// protects: a BigQuery view with neither a twin nor a stated reason, a twin of a view that is gone, or a helper no twin reads
test('every BigQuery view has a twin or a BIGQUERY_ONLY reason, never both, and every helper is read by a twin', () => {
  assert.deepEqual(coverageGaps(), []);
  assert.equal(Object.keys(BIGQUERY_ONLY).length, 10);
});

// protects: the coverage rule passing a BigQuery view added with no twin and no reason
test('the coverage rule fails a BigQuery view added with neither, and one with both', () => {
  const dir = copyOfViews({ v_new_view: 'CREATE OR REPLACE VIEW `{{project}}.{{dataset}}.v_new_view` AS SELECT 1 AS x' });
  try {
    assert.deepEqual(coverageGaps({ views: dir }), [`v_new_view: no twin and no BIGQUERY_ONLY entry: write its twin in ${systemPrefix()}quality/views-sqlite/v_new_view.sql, or its reason in BIGQUERY_ONLY`]);
    assert.deepEqual(coverageGaps({ views: dir, only: { ...BIGQUERY_ONLY, v_new_view: 'why', v_trains: 'why' } }), ['v_trains: a twin and a BIGQUERY_ONLY entry, never both']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// protects: a helper left behind when the view that read it is gone
test('the coverage rule fails a helper no twin reads, and a reason for a view that is gone', () => {
  const all = [...twins(), readTwin('_orphan', '-- helper of v_trains\nCREATE VIEW _orphan AS SELECT 1 AS x')];
  assert.deepEqual(coverageGaps({ all, only: { ...BIGQUERY_ONLY, v_gone: 'why' } }), ['BIGQUERY_ONLY names v_gone, and quality/views/v_gone.sql is gone', '_orphan: a helper no twin reads']);
});

// protects: --check printing a NOTE for a view that is BigQuery's only on purpose, or a read of one saying "no twin yet"
test('--check prints SKIP with the reason for a BigQuery-only view, and a read of one says why', () => {
  const lines = [];
  assert.equal(checkTwins({ log: (line) => lines.push(line) }), 0);
  assert.deepEqual(lines.filter((l) => /^(NOTE|FAIL)/.test(l)), []);
  assert.ok(lines.includes(`SKIP  view v_costs: ${BIGQUERY_ONLY.v_costs}`));
  assert.ok(lines.includes('OK    view v_train_scorecard'));
  assert.equal(noTwin('no such table: v_costs'), `v_costs is BigQuery's only: ${BIGQUERY_ONLY.v_costs}`);
});
