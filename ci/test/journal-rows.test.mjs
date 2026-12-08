// Imported first: the made-up names, before the code it tests.
import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { runRow, wrapperRow } from '../../quality/testRuns.mjs';
import { carLines, settingsColumns } from '../../train/settings.mjs';
import { SYSTEM_VERSIONS_COLUMNS, SYSTEM_VERSIONS_WANT } from '../../quality/check-views/rt-versions.mjs';
import { productRoot, systemPrefix } from '../../lib/system-root.mjs';

const root = productRoot();
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const RUN = '2026-10-31T10-00-00Z_fix-2087-journal-rows_abc12345_1a2b3c';
const SUMMARY = { verdict: 'PASSED', run: RUN, commit: 'abc12345', tests: { total: 10, passed: 10, failed: 0, skipped: 0 }, files: { total: 2, failed: 0 }, vitest: { status: 0, wroteReport: true }, lint: { status: 0, errors: 0, warnings: 3 } };
const lint = (part) => {
  const row = runRow({ ...SUMMARY, lint: part }, { runId: RUN });
  return [row.lint_errors, row.lint_warnings];
};

test('#2087 lint that never ran has no counts', () => {
  assert.deepEqual(lint({ present: false, status: null, errors: 0, warnings: 0 }), [null, null], 'no lint script');
  assert.deepEqual(lint({ status: null, errors: 0, warnings: 0 }), [null, null], 'no status');
  assert.deepEqual(lint({ status: 'absent', errors: 0, warnings: 0 }), [null, null], 'an older summary');
  assert.deepEqual(lint({ status: 0, errors: 0, warnings: 0 }), [0, 0], 'a clean lint');
  assert.deepEqual(lint({ status: 1, errors: 2, warnings: 5 }), [2, 5], 'a lint that found errors');
  assert.deepEqual(lint(undefined), [null, null], 'a summary with no lint');
});

test('#2087 a Feature flag line that says none is no flag', () => {
  const DEFAULTS = { developerEffort: 'high', reviewEffort: 'high', reviewers: ['sonnet'], runsAlone: false, reviewRounds: 2, developerModel: 'm', conductorModel: 'm' };
  for (const word of ['none', 'n/a', 'no', 'None', 'N/A']) {
    assert.deepEqual(carLines(`**Feature flag:** ${word}`, 1), { set: {}, refused: [] }, word);
    const row = settingsColumns({ car: 1, carBody: `**Runs alone:** yes\n**Feature flag:** ${word}`, defaults: DEFAULTS });
    assert.deepEqual([row.set_feature_flag, row.set_by_issue], [null, 'runs_alone'], word);
  }
  assert.deepEqual(carLines('**Feature flag:** nonesuch', 1), { set: { featureFlag: 'nonesuch' }, refused: [] });
});

test('#2087 the cost per car counts only cars with every part known', () => {
  const sql = read(`${systemPrefix()}quality/views/v_rt_versions.sql`);
  assert.match(sql, /AVG\(IF\(k\.unknown_parts = 0, k\.total_usd, NULL\)\) AS cost_per_car_usd/);
  assert.match(sql, /COUNT\(IF\(k\.unknown_parts = 0, k\.total_usd, NULL\)\) AS cost_cars/);
  const at = (col) => SYSTEM_VERSIONS_COLUMNS.v_rt_versions.findIndex((c) => c.split(' AS ').at(-1) === col);
  assert.deepEqual(
    SYSTEM_VERSIONS_WANT.v_rt_versions.map((r) => [r[0], r[at('cost_per_car_usd')], r[at('cost_cars')]]),
    [
      ['0.1.0', 3.1, 1],
      ['0.2.0', null, 0],
      ['0.3.0', null, 0],
    ],
  );
});

test('#2087 a crashed affected run keeps its scope in the wrapper row', () => {
  const crashed = wrapperRow({ run: RUN, exit: 1, commit: 'abc12345', branch: 'fix/2087-journal-rows', selection: { scope: 'affected', reason: 'RT_TEST_SCOPE=affected', testFiles: 4 } });
  assert.deepEqual([crashed.from_summary, crashed.verdict, crashed.scope, crashed.files_selected], [false, 'FAILED', 'affected', null]);
  assert.equal(wrapperRow({ run: RUN, exit: 1, selection: null }).scope, null, 'no selection: the run tested everything');
  assert.match(read(`${systemPrefix()}ci/cloud-test.sh`), /coverageBuild: coverage === "1", selection, \.\.\.s, run/);
  assert.match(read(`${systemPrefix()}quality/views/v_tests_trend.sql`), /IFNULL\(scope, 'full'\) = 'full'/);
});
