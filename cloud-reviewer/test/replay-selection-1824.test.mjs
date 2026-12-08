import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { CANDIDATE, evidenceSql, missesOf, redRunsSql, render } from '../../quality/replay-selection.mjs';

const RUN = { run_id: 'r1', pr: '7', branch: 'feat/7-x', commit: 'aaaa1111', started_at: '1.7933E9', failed: ['src/test/a.test.js', 'src/test/b.test.js', 'src/test/c.test.js'] };
const AFFECTED = { scope: 'affected', reason: 'x', changed: ['apps/web/src/a.js'], always: [] };
const at = (hours) => String(1.7933e9 + hours * 3600);

test('missesOf: the failed files the selection left out, with the journal evidence', () => {
  const evidence = [
    { path: 'src/test/b.test.js', commit: 'aaaa1111', status: 'passed', branch: 'feat/7-x', started_at: at(1) },
    { path: 'src/test/c.test.js', commit: 'bbbb2222', status: 'passed', branch: 'feat/7-x', started_at: at(1) },
    { path: 'src/test/c.test.js', commit: 'cccc3333', status: 'failed', branch: 'feat/7-x', started_at: at(2) },
    { path: 'src/test/c.test.js', commit: 'dddd4444', status: 'failed', branch: 'fix/9-y', started_at: at(-30) },
    { path: 'src/test/c.test.js', commit: 'eeee5555', status: 'failed', branch: 'feat/8-z', started_at: at(72) },
  ];
  assert.deepEqual(missesOf(RUN, AFFECTED, ['src/test/a.test.js'], evidence), [
    { file: 'src/test/b.test.js', flaky: true, elsewhere: [] },
    { file: 'src/test/c.test.js', flaky: false, elsewhere: ['fix/9-y'] },
  ]);
  assert.deepEqual(missesOf(RUN, { ...AFFECTED, scope: 'full' }, [], evidence), []);
});

test('render: the counts and a row for each run', () => {
  const out = render([
    { ...RUN, selection: AFFECTED, selected: ['src/test/a.test.js'], misses: [{ file: 'src/test/b.test.js', flaky: false, elsewhere: [] }] },
    { ...RUN, run_id: 'r2', selection: { ...AFFECTED, scope: 'full', reason: 'a|b changed' }, selected: [], misses: [] },
    { ...RUN, run_id: 'r3', skipped: 'commit or base not here' },
  ]);
  assert.match(out, /^Runs replayed: 2 \(1 full by the selector's own rules, 1 affected\); skipped: 1\./);
  assert.match(out, /misses: 1 \(flaky on their commit: 0; red on another branch within 48 h: 0; neither: 1\)/);
  assert.match(out, /\| `r1` \| #7 \| affected \(1 changed\) \| 1 \| 3 \| `src\/test\/b\.test\.js` \|/);
  assert.match(out, /full \(a\\\|b changed\) \| all \|/);
  assert.match(out, /\| `r3` \| #7 \| skipped: commit or base not here \|/);
});

test('the runs it reads and the facts it replays', () => {
  const sql = redRunsSql(100);
  for (const part of [/r\.repo = '\{\{repo\}\}'/, /NOT IFNULL\(r\.dirty, FALSE\)/, /NOT IFNULL\(r\.coverage_build, FALSE\)/, /r\.branch != 'main'/, /NOT STARTS_WITH\(r\.branch, 'train\/'\)/, /f\.status = 'failed'/, /IFNULL\(r\.scope, 'full'\) = 'full'/, /LIMIT 100$/]) assert.match(sql, part);
  assert.doesNotMatch(redRunsSql(100, { scoped: false }), /scope/, 'a journal whose views predate scope is read without it');
  assert.match(evidenceSql, /NOT IFNULL\(r\.dirty, FALSE\)/);
  assert.match(evidenceSql, /f\.repo = '\{\{repo\}\}'/);
  assert.deepEqual(CANDIDATE, { always: 'src/test/doctrine/**', triggers: 'vite.config.mjs src/test/setup.js src/test/utils/** **/__mocks__/** **/*.generated.*' });
});
