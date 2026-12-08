import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { CAR_ISSUE_TABLES } from '../../lib/car-issue.mjs';
import { openDatabase } from '../../lib/sqlite.mjs';
import { CAR_STAGES_CASE } from '../../quality/check-views/car-stages.mjs';
import { CAR_IDENTITY_CASE, CAR_IDENTITY_WANT, carIdentityRow, carIdentitySelect, carIdentitySql, FINDINGS_TRAIN, FINDINGS_WANT, findingsRow, findingsToolSql } from '../../quality/check-views/car-identity.mjs';
import { fixtureJournal } from '../../quality/check-views/sqlite.mjs';
import { addedOf, IDENTITY_COLUMNS, missingOf, pendingColumnsSql, readsOf, unchangedSql, withoutIdentity } from '../../quality/check-views/unchanged.mjs';
import { installViews, VIEWS } from '../../quality/journal-install.mjs';
import { insertRows, query, readyJournal } from '../../quality/sqlite-journal.mjs';
import { journalTables } from '../../quality/sqlite-schema.mjs';
import { cachedText, journalStatements, readTwin, rebuildMaterialised, staleTwins, twins, viewsUnder } from '../../quality/sqlite-views.mjs';
import * as quality from '../../train/status/quality-view.mjs';
import { fakeTables } from './fixtures/bigquery-tables.mjs';

const VIEWS_DIR = path.join(import.meta.dirname, '..', '..', 'quality', 'views');
const sql = Object.fromEntries(fs.readdirSync(VIEWS_DIR).filter((f) => f.endsWith('.sql')).map((f) => [f.slice(0, -'.sql'.length), fs.readFileSync(path.join(VIEWS_DIR, f), 'utf8')]));
const LATEST = CAR_ISSUE_TABLES.map((t) => `${t}_latest`);
const READERS = [...LATEST, 'test_runs_cars'];
const sorted = (/** @type {Record<string, unknown>[]} */ rows) => rows.map((r) => JSON.stringify(r)).sort();
/** @param {import('node:sqlite').DatabaseSync} db */
const rebuilt = (db) => {
  db.exec('BEGIN IMMEDIATE');
  const names = rebuildMaterialised(db);
  db.exec('COMMIT');
  return names;
};
/** @param {import('node:sqlite').DatabaseSync} db @param {Record<string, Record<string, unknown>[]>} rows */
const filled = (db, rows) => {
  let n = 0;
  for (const [table, list] of Object.entries(rows)) insertRows(table, list, { idOf: () => String((n += 1)), db });
  return db;
};

// protects: an old row's latest view without its car or train, a car a row names overridden by its PR's, a run or event before its PR read by another PR than its branch's newest
test('[1996-3e3199] in both stores a row from before part 1 takes its car and train from car_identity, a row that names its car keeps it, a run or event before its PR goes by its branch\'s newest PR', () => {
  const db = fixtureJournal({ rows: CAR_IDENTITY_CASE });
  for (const view of /** @type {(keyof typeof CAR_IDENTITY_WANT)[]} */ (Object.keys(CAR_IDENTITY_WANT))) {
    assert.deepEqual(db.query(carIdentitySelect(view, view)).map((r) => carIdentityRow(view, r)), CAR_IDENTITY_WANT[view], view);
    assert.ok(!carIdentitySql(sql, view).includes('{{project}}.{{dataset}}'), `${view}: the BigQuery fixture reads the journal`);
  }
  db.close();
  for (const view of LATEST) assert.match(sql[view], /LEFT JOIN `\{\{project\}\}\.\{\{dataset\}\}\.car_identity` AS i ON i\.repo = \w\.repo AND i\.pr = /, view);
  assert.match(sql.car_identity, /FROM `\{\{project\}\}\.\{\{dataset\}\}\.cars_latest`/);
});

// protects: a car's finding reported without its car, a train-level one given a car, a journal before the column refused
test('[1996-3e3199] the findings tool, on both stores: a car\'s finding, old or new, names its car; a train-level one its train and no car; a journal before the column reads its PR\'s car', async () => {
  const fx = fixtureJournal({ rows: CAR_IDENTITY_CASE });
  const found = await quality.findings(async (view, text) => ({ journal: { read: view }, rows: fx.query(text) }), { train: FINDINGS_TRAIN });
  fx.close();
  assert.deepEqual(found.rows.map(findingsRow), FINDINGS_WANT);
  const bigquery = await findingsToolSql(sql);
  assert.ok(!bigquery.includes('{{project}}.{{dataset}}'), 'the BigQuery fixture reads the journal');
  assert.match(bigquery, /IF\(f\.round IS NULL, NULL, COALESCE\(f\.car_issue, c\.car_issue\)\) AS car_issue/);

  /** @type {string[]} */
  const sent = [];
  const before = async (/** @type {string} */ view, /** @type {string} */ text) => {
    sent.push(text);
    if (text.includes('f.car_issue')) throw new Error('Unrecognized name: car_issue at [1:310]');
    return { journal: { read: view }, rows: [{ finding_id: 'S1', car_issue: 9611 }] };
  };
  assert.deepEqual((await quality.findings(before, { train: FINDINGS_TRAIN })).rows, [{ finding_id: 'S1', car_issue: 9611 }]);
  assert.equal(sent.length, 2);
  assert.match(sent[1], /IF\(f\.round IS NULL, NULL, c\.car_issue\) AS car_issue/);
  assert.match(sent[1], /f\.finding_key/, 'the key is still read');
});

// protects: a materialised or cached reader serving the old car after a cars row moved a PR, or the identity refreshed after its readers
test('[1996-3e3199] car_identity is materialised on (repo, pr) over cars; a cars row alone makes it and its readers stale, read live until the refresh, then from their tables', () => {
  const { plans, cached } = journalStatements();
  const plan = (/** @type {string} */ name) => plans.find((p) => p.name === name);
  assert.deepEqual([plan('car_identity')?.keys, plan('car_identity')?.sources], [['repo', 'pr'], ['cars']]);
  for (const name of ['findings_latest', 'review_runs_latest', 'car_events_latest', 'test_runs_latest']) assert.ok(plan(name)?.sources.includes('cars'), name);
  assert.ok(plans.findIndex((p) => p.name === 'cars_latest') < plans.findIndex((p) => p.name === 'car_identity'));
  for (const name of ['car_proofs_latest', 'finding_status_latest', 'gemini_runs_latest', 'review_rounds_latest']) assert.ok(cached.find((c) => c.name === name)?.under.includes('car_identity'), `${name} is cached over car_identity`);

  const db = filled(readyJournal(openDatabase(':memory:')), CAR_IDENTITY_CASE);
  rebuilt(db);
  assert.deepEqual(staleTwins(db), []);
  const read = 'SELECT car_issue, train_issue FROM car_proofs_latest WHERE pr = 9601';
  assert.equal(cachedText(db, read), 'SELECT car_issue, train_issue FROM car_proofs_latest__cached AS car_proofs_latest WHERE pr = 9601');
  insertRows('cars', [{ pr: 9601, recorded_at: '2026-11-03T10:00:00Z', source: 'fixture', car_issue: 9615, train_issue: 9602, branch: 'feat/9611-a' }], { idOf: () => 'moved', db });
  const stale = staleTwins(db);
  for (const name of ['cars_latest', 'car_identity', ...READERS.filter((v) => plan(v))]) assert.ok(stale.includes(name), `${name} is stale`);
  assert.ok(!stale.includes('static_findings_latest'), 'a twin over no cars row stays current');
  assert.ok(stale.indexOf('car_identity') < Math.min(...READERS.filter((v) => plan(v)).map((v) => stale.indexOf(v))), 'the identity before its readers');
  assert.equal(cachedText(db, read), read, 'the cached form is not taken over a stale identity');
  const moved = [{ car_issue: '9615', train_issue: '9602' }];
  assert.deepEqual(query(read, { db }), moved, 'read live');
  assert.deepEqual(query('SELECT car_issue, train_issue FROM findings_latest WHERE pr = 9601', { db }), moved);
  const built = rebuilt(db);
  assert.ok(built.indexOf('cars_latest') < built.indexOf('car_identity') && built.indexOf('car_identity') < built.indexOf('findings_latest'), built.join(' '));
  assert.deepEqual(staleTwins(db), []);
  assert.equal(cachedText(db, read), 'SELECT car_issue, train_issue FROM car_proofs_latest__cached AS car_proofs_latest WHERE pr = 9601');
  assert.deepEqual(query(read, { db }), moved, 'from the cached form');
  assert.deepEqual(query('SELECT car_issue, train_issue FROM mv_car_identity WHERE pr = 9601', { db }), moved);
  db.close();
});

// protects: a key, a row count or a figure of a view moved by the identity, beyond the car and train it adds
test('[1996-4b53a0] every SQLite view over car_identity answers the same rows with it as with none, but the car and train it adds', () => {
  const rows = Object.fromEntries(journalTables().flatMap((t) => {
    const list = [...(CAR_IDENTITY_CASE[/** @type {keyof typeof CAR_IDENTITY_CASE} */ (t)] ?? []), ...(CAR_STAGES_CASE[/** @type {keyof typeof CAR_STAGES_CASE} */ (t)] ?? [])];
    return list.length ? [[t, list]] : [];
  }));
  const none = readTwin('car_identity', 'CREATE VIEW car_identity AS\nSELECT CAST(NULL AS TEXT) AS repo, CAST(NULL AS INTEGER) AS pr, CAST(NULL AS INTEGER) AS car_issue, CAST(NULL AS INTEGER) AS train_issue WHERE 0');
  const all = twins();
  const [withIt, without] = [fixtureJournal({ rows }), fixtureJournal({ rows, twins: all.map((t) => (t.name === 'car_identity' ? none : t)) })];
  const enriched = new Set([...READERS, 'review_runs_facts']);
  const drop = (/** @type {string} */ view, /** @type {Record<string, unknown>[]} */ list) => list.map((r) => Object.fromEntries(Object.entries(r).filter(([c]) => !enriched.has(view) || !IDENTITY_COLUMNS.includes(c))));
  let read = 0;
  const over = all.filter((t) => t.name !== 'car_identity' && viewsUnder(t.name, all).includes('car_identity'));
  assert.ok(['v_cars', 'v_trains', 'review_runs_facts', 'v_train_scorecard', 'v_car_stages'].every((v) => over.some((t) => t.name === v)));
  for (const { name } of over) {
    const [a, b] = [withIt, without].map((db) => db.query(`SELECT * FROM ${name}`));
    assert.deepEqual(sorted(drop(name, a)), sorted(drop(name, b)), name);
    read += a.length;
  }
  assert.ok(read > 40, `the fixture reaches the views: ${read} rows`);
  const findings = withIt.query('SELECT head, car_issue, train_issue FROM findings_latest WHERE head = \'h1\'');
  assert.deepEqual(findings, [{ head: 'h1', car_issue: '9611', train_issue: '9600' }], 'the identity is there to drop');
  assert.deepEqual(without.query('SELECT car_issue, train_issue FROM findings_latest WHERE head = \'h1\''), [{ car_issue: null, train_issue: null }]);
  withIt.close();
  without.close();
});

// protects: --unchanged failing every enriched view on its backfill, or passing a changed train-level attribution unseen
test('[1996-4b53a0] --unchanged reads the files with no identity, so each row is compared on its own car and train; a column the deployed view lacks is the files\' own; the tables\' car_issue is pending until setup.sh --tables', () => {
  const tables = journalTables();
  const text = unchangedSql('findings_latest', sql, { tables, haveRepo: new Set([...tables, ...Object.keys(sql)]) });
  assert.match(text, /f_car_identity AS \(\nSELECT CAST\(NULL AS STRING\) AS repo, CAST\(NULL AS INT64\) AS pr, CAST\(NULL AS INT64\) AS car_issue, CAST\(NULL AS INT64\) AS train_issue LIMIT 0\n\)/);
  assert.ok(!text.includes('f_cars_latest'), 'the identity reads no car row');
  assert.deepEqual(Object.keys(withoutIdentity(sql)).filter((v) => withoutIdentity(sql)[v] !== sql[v]), ['car_identity']);
  assert.equal(readsOf(withoutIdentity(sql).car_identity).length, 0);

  const have = new Map([
    ['train_issue', new Set(['findings', 'review_runs', 'findings_latest', 'review_runs_latest', 'v_cars'])],
    ['car_issue', new Set([...CAR_ISSUE_TABLES, 'car_proofs_latest', 'findings_latest', 'review_runs_latest', 'car_events_latest'])],
  ]);
  assert.deepEqual(['car_proofs_latest', 'test_runs_latest', 'findings_latest', 'v_cars'].map((v) => IDENTITY_COLUMNS.filter((c) => addedOf(v, have).includes(c))), [['train_issue'], ['car_issue', 'train_issue'], [], ['car_issue']]);
  assert.match(pendingColumnsSql(), /'car_issue'.*'train_issue'\)$/);
  assert.deepEqual(missingOf('findings', new Map()).filter(([c]) => c === 'car_issue'), [['car_issue', 'INT64']], 'a table before setup.sh --tables reads it as NULL');
  assert.deepEqual(missingOf('findings', have).filter(([c]) => c === 'car_issue'), []);
});

const view = (/** @type {string} */ q, labels = {}) => ({ type: 'VIEW', view: { query: q }, labels });
const install = (/** @type {ReturnType<typeof fakeTables>} */ fake) =>
  installViews({ env: { ...process.env, RT_QUALITY_OFF: '0', HOME: fs.mkdtempSync(path.join(os.tmpdir(), 'rt-1996-')) }, token: 't', fetchImpl: fake.fetchImpl, version: '0.8.0', log: () => {}, pause: async () => {}, billing: null });

// protects: a reader of car_identity made before it, fresh or on an upgrade, or made over a car_identity that failed
test('[1996-4b53a0] the installer makes car_identity after cars_latest and before every view that reads it, fresh and on an upgrade; one it cannot make stops its readers', async () => {
  VIEWS.forEach((v, i) => {
    for (const read of readsOf(sql[v]).filter((r) => r !== v && VIEWS.includes(r))) assert.ok(VIEWS.indexOf(read) < i, `${v} is made before ${read}, which it reads`);
  });
  const readers = VIEWS.filter((v) => readsOf(sql[v]).includes('car_identity'));
  assert.deepEqual(readers.sort(), [...LATEST].sort());

  const fresh = fakeTables({});
  assert.equal((await install(fresh)).ok, true);
  const made = fresh.writes('POST').map((w) => w.table);
  assert.ok(made.indexOf('cars_latest') < made.indexOf('car_identity'));
  for (const v of readers) assert.ok(made.indexOf('car_identity') < made.indexOf(v), `fresh: ${v}`);

  const old = fakeTables(Object.fromEntries(VIEWS.filter((v) => v !== 'car_identity').map((v) => [v, view(`SELECT 0.7.47 ${v}`, { rt_version: '0_7_47' })])));
  assert.equal((await install(old)).ok, true);
  const order = old.writes().map((w) => `${w.method} ${w.table}`);
  assert.ok(order.indexOf('PATCH cars_latest') < order.indexOf('POST car_identity'), order.join(', '));
  for (const v of readers) assert.ok(order.indexOf('POST car_identity') < order.indexOf(`PATCH ${v}`), `upgrade: ${v}`);

  const held = fakeTables({ car_identity: { type: 'TABLE', schema: { fields: [] } } });
  const r = await install(held);
  const written = held.writes().map((w) => w.table);
  assert.equal(r.ok, false);
  assert.ok(written.includes('cars_latest') && !readers.some((v) => written.includes(v)), written.join(', '));
  assert.match(r.left[0], /not made: car_identity \(view car_identity: a TABLE in the journal, not a view\)/);
});
