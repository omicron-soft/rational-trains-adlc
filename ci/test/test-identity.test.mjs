import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { openDatabase } from '../../lib/sqlite.mjs';
import { flakySql, FLAKY_CASE } from '../../quality/check-views.mjs';
import { IDENTITY_CASE, IDENTITY_WANT, identityRow, identitySelect, identitySql } from '../../quality/check-views/identity.mjs';
import { fixtureJournal } from '../../quality/check-views/sqlite.mjs';
import { append, ID_OF } from '../../quality/journal.mjs';
import { planTable, tableDescriptions } from '../../quality/journal-install.mjs';
import { insertRows, query, readyJournal } from '../../quality/sqlite-journal.mjs';
import { ensureTables, SCHEMA_DIR, tableSchema } from '../../quality/sqlite-schema.mjs';
import { renderHistory } from '../../quality/summary.mjs';

const VIEWS = path.join(SCHEMA_DIR, '..', 'views');
const sql = Object.fromEntries(fs.readdirSync(VIEWS).filter((f) => f.endsWith('.sql')).map((f) => [f.slice(0, -'.sql'.length), fs.readFileSync(path.join(VIEWS, f), 'utf8')]));
const IDENTITY = ['suite', 'component', 'target'];
const row = (o = {}) => ({ run_id: 'r1', path: 'x.test.js', recorded_at: '2026-10-05T10:00:00Z', source: 'build', status: 'passed', ...o });

// protects: two targets of one file in one run folding into one row, or a target that always fails read as a flake beside one that always passes
test('on SQLite, the identity case gives the want check-views.mjs holds BigQuery to, through its own fixture SQL', () => {
  const db = fixtureJournal({ rows: IDENTITY_CASE });
  for (const view of /** @type {const} */ (['test_files_latest', 'v_flaky_files'])) {
    assert.deepEqual(db.query(identitySelect(view, view)).map((r) => identityRow(view, r)), IDENTITY_WANT[view], view);
    assert.ok(!identitySql(sql, view).includes('{{project}}.{{dataset}}'), `${view}: the BigQuery fixture still reads a journal table`);
  }
  db.close();
  assert.match(flakySql(sql.test_files_flaky, sql.v_flaky_files, FLAKY_CASE), /'' AS suite, '' AS component, '' AS target/, 'the flaky case is rows from before the identity');
});

// protects: a second target's row dropped by the insert dedupe, in either store, or a retried request of an old row no longer collapsing
test("the insert id: an empty identity keeps the id from before #1197, each identity is its own, NULL and '' are one", async () => {
  assert.equal(ID_OF.test_files(row()), 'r1:x.test.js:build');
  assert.equal(ID_OF.test_files(row({ suite: '', component: null, target: '' })), 'r1:x.test.js:build');
  const ids = [{ target: 'linux' }, { target: 'windows' }, { suite: 'linux' }, { component: 'linux' }].map((o) => ID_OF.test_files(row(o)));
  assert.equal(new Set(ids).size, 4);
  assert.ok(ID_OF.test_files(row({ path: `src/test/${'deep/'.repeat(40)}x.test.js`, target: 'linux' })).length <= 128, "BigQuery's cap on an insertId");

  const sent = [];
  const fetchImpl = async (url, init) => (String(url).includes('/test_files/') && sent.push(...JSON.parse(init.body).rows.map((r) => r.insertId)), new Response('{}', { status: 200 }));
  await append('test_files', [row({ target: 'linux', status: 'failed' }), row({ target: 'windows' }), row()], { token: 't', fetchImpl });
  assert.deepEqual(sent, [ID_OF.test_files(row({ target: 'linux' })), ID_OF.test_files(row({ target: 'windows' })), 'r1:x.test.js:build']);

  const db = readyJournal(openDatabase(':memory:'));
  const both = [row({ target: 'linux', status: 'failed' }), row({ target: 'windows' })];
  assert.equal(insertRows('test_files', both, { idOf: ID_OF.test_files, db }), 2);
  insertRows('test_files', both, { idOf: ID_OF.test_files, db });
  assert.deepEqual(query('SELECT target, status FROM test_files_latest ORDER BY target', { db }), [{ target: 'linux', status: 'failed' }, { target: 'windows', status: 'passed' }], 'a retry within the dedupe window adds nothing');
  db.close();
});

// protects: the upgrade dropping or retyping a column, or a row from before it reading as another identity than one written with none
test('the upgrade only adds the three columns, NULLABLE, in both stores; an old row reads as the empty identity, a new target beside it', () => {
  const now = tableSchema('test_files');
  const old = now.filter((f) => !IDENTITY.includes(f.name));
  const plan = planTable('test_files', now, { type: 'TABLE', fields: old }, tableDescriptions());
  assert.deepEqual([plan.changes, plan.refused], [IDENTITY.map((c) => `test_files.${c}: added, STRING NULLABLE`), []]);
  assert.deepEqual(plan.patch?.map((f) => f.name), [...old.map((f) => f.name), ...IDENTITY], 'every live column kept, in its place');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rt-1197-'));
  for (const f of fs.readdirSync(SCHEMA_DIR)) fs.copyFileSync(path.join(SCHEMA_DIR, f), path.join(dir, f));
  fs.writeFileSync(path.join(dir, 'test_files.json'), JSON.stringify(old));
  const db = openDatabase(':memory:');
  ensureTables(db, { dir });
  db.prepare('INSERT INTO test_files (run_id, path, recorded_at, source, status) VALUES (?, ?, ?, ?, ?)').run('r1', 'x.test.js', 1, 'build', 'failed');
  assert.deepEqual(ensureTables(db).added, IDENTITY.map((c) => `test_files.${c}`));
  readyJournal(db);
  insertRows('test_files', [row({ target: 'linux' })], { idOf: ID_OF.test_files, db });
  assert.deepEqual(query('SELECT suite, component, target, status FROM test_files_latest ORDER BY target', { db }), [
    { suite: '', component: '', target: '', status: 'failed' },
    { suite: '', component: '', target: 'linux', status: 'passed' },
  ]);
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

// protects: the history's flaky table showing one file's two identities as two lines nothing tells apart
test("the Quality history names a flaky file's identity where it has one, and an old file as before", () => {
  const flaky = [
    { path: 'a.test.js', suite: '', component: '', target: '', flaky_commits: 1, failed_runs: 1, passed_runs: 1 },
    { path: 'b.test.js', suite: 'unit', component: '', target: 'linux', flaky_commits: 2, failed_runs: 2, passed_runs: 3 },
    { path: 'c.test.js', flaky_commits: 1, failed_runs: 1, passed_runs: 2 },
  ];
  const lines = renderHistory({ flaky }).split('\n').filter((l) => /^\| `[abc]\.test\.js`/.test(l));
  assert.deepEqual(lines, ['| `a.test.js` | 1 | 1 / 1 | – |', '| `b.test.js` (suite unit, target linux) | 2 | 2 / 3 | – |', '| `c.test.js` | 1 | 1 / 2 | – |']);
});
