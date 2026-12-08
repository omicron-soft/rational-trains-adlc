import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { config } from '../../lib/config.mjs';
import { TEST_REAL_HOME } from '../../lib/settings.mjs';
import { openDatabase, toWal } from '../../lib/sqlite.mjs';
import { systemRoot } from '../../lib/system-root.mjs';
import { bqIso } from '../../lib/time.mjs';
import { rtVersion } from '../../lib/version.mjs';
import { heavyViewsOf } from '../../quality/bounded-read.mjs';
import { append, dryRun, gcloudToken, ID_OF, query, readStore, RowsRefused, sqliteViews, trainStateRow, writeStore } from '../../quality/journal.mjs';
import { record } from '../../quality/record.mjs';
import { DEDUPE_SECONDS, insertRows, readyJournal, refreshWritten } from '../../quality/sqlite-journal.mjs';
import { journalFile } from '../../quality/sqlite-schema.mjs';
import { cachedText, twins } from '../../quality/sqlite-views.mjs';

process.env.RT_GCP_PROJECT = 'none';

const AT = '2026-10-15T12:00:00.123Z';
const REPO = 'example-owner/example-repo';
const token = 'sqlite';
// This checkout's rational-trains.env may name the machine's deployment; a cloud run has none.
// Under the test's own HOME, which lib/test-names.mjs removes at exit.
const tmp = () => fs.mkdtempSync(path.join(os.homedir(), 'rt-216-'));
const T = (table) => `\`{{project}}.{{dataset}}.${table}\``;
const event = (id, extra = {}) => ({ event_id: id, recorded_at: AT, source: 's', ts: AT, stage: 'merged', ...extra });
const RUN = { run_id: 'r216', recorded_at: AT, source: 'cloud-test', verdict: 'PASSED', from_summary: true };

/** The journal's modules alone, outside any checkout and with a HOME of their own: RT_GCP_PROJECT and RT_DEPLOYMENT are the environment's. */
const isolated = () => {
  const dir = path.join(tmp(), 'rational-trains');
  for (const part of ['lib', 'quality', 'train/release-files.mjs', 'VERSION', 'settings.defaults.conf']) fs.cpSync(path.join(systemRoot(), part), path.join(dir, part), { recursive: true });
  const home = tmp();
  return { cwd: dir, home, env: { HOME: home, [TEST_REAL_HOME]: home } };
};
/** @param {string} script @param {Record<string, string | undefined>} env @param {string} cwd @returns {any} its last stdout line */
const child = (script, env = {}, cwd = systemRoot()) => {
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], { cwd, encoding: 'utf8', env: { ...process.env, ...env } });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout.trim().split('\n').at(-1) ?? 'null');
};

// protects: a row read back from SQLite in another shape than BigQuery's REST answer, which every reader parses
test("append then query: trains, test_runs with failed_gates and car_events come back as BigQuery's REST answer gives them", async () => {
  assert.deepEqual([writeStore(), readStore()], ['sqlite', 'sqlite']);
  const train = trainStateRow({ train: 9216, state: 'running', from: 'ready', source: 'signal', recordedAt: AT, kind: 'cart', shortName: 'SQLite Store', version: '0.7.10' });
  const runs = [{ ...RUN, started_at: new Date(AT), dirty: false, pr: 261, cost_usd: '0.125', coverage_lines_pct: 81.5, failed_gates: ['lint', 'typecheck'] }, { ...RUN, run_id: 'r216b', verdict: 'FAILED', from_summary: false }];
  const written = [await append('trains', [train], { token }), await append('test_runs', runs, { token }), await append('car_events', [event('e216', { ts: Date.parse(AT) / 1000, pr: 261, detail: '#216' })], { token })];
  assert.deepEqual(written, [1, 2, 1]);
  const [t] = await query(`SELECT train_issue, recorded_at, state, forced, kind, repo, rt_version FROM ${T('trains')} WHERE train_issue = 9216`, { token });
  assert.deepEqual({ ...t, recorded_at: bqIso(t.recorded_at) }, { train_issue: '9216', recorded_at: AT, state: 'running', forced: 'false', kind: 'cart', repo: REPO, rt_version: rtVersion() });
  const r = await query(`SELECT run_id, started_at, dirty, from_summary, pr, cost_usd, coverage_lines_pct, failed_gates FROM ${T('test_runs')} WHERE run_id IN UNNEST(['r216', 'r216b']) ORDER BY run_id`, { token });
  assert.deepEqual(r.map((x) => ({ ...x, started_at: bqIso(x.started_at) })), [
    { run_id: 'r216', started_at: AT, dirty: 'false', from_summary: 'true', pr: '261', cost_usd: '0.125', coverage_lines_pct: '81.5', failed_gates: [{ v: 'lint' }, { v: 'typecheck' }] },
    { run_id: 'r216b', started_at: null, dirty: null, from_summary: 'false', pr: null, cost_usd: null, coverage_lines_pct: null, failed_gates: [] },
  ]);
  const [e] = await query(`SELECT event_id, ts, pr, detail FROM ${T('car_events')} WHERE event_id = @id`, { token, params: { id: 'e216' } });
  assert.deepEqual({ ...e, ts: bqIso(e.ts) }, { event_id: 'e216', ts: AT, pr: '261', detail: '#216' });
});

const STAMPS = `
import { insertRows } from './quality/bigquery.mjs';
import { append, ID_OF, query, trainStateRow } from './quality/journal.mjs';
import { journalFile } from './quality/sqlite-schema.mjs';
const sent = [];
const fetchImpl = async (url, init = {}) => (init.body && sent.push(JSON.parse(init.body).rows[0].json), new Response(init.body ? '{}' : JSON.stringify({ schema: { fields: [{ name: 'repo' }, { name: 'rt_version' }] } })));
const rows = { trains: trainStateRow({ train: 9216, state: 'running', source: 'signal', recordedAt: ${JSON.stringify(AT)} }), test_files: { run_id: 'f216', path: 'a.test.mjs', recorded_at: ${JSON.stringify(AT)}, source: 'cloud-test', status: 'passed' } };
const out = { file: journalFile() };
for (const [table, row] of Object.entries(rows)) {
  await insertRows(table, [row], { token: 't', idOf: ID_OF[table], fetchImpl, project: 'example-project', dataset: 'example_dataset' });
  await append(table, [row], { token: 'sqlite' });
  const [back] = await query('SELECT * FROM ' + table, { token: 'sqlite' });
  out[table] = [sent.at(-1), back].map((r) => ({ repo: r.repo ?? null, rt_version: r.rt_version ?? null }));
}
console.log(JSON.stringify(out));
`;

// protects: a SQLite row stamped otherwise than BigQuery's writer stamps the same row, or a deployment writing another's store
test("the stamps: every deployment's owner/name, the first's too (#941), rt_version on SYSTEM_VERSION_TABLES only, as BigQuery stamps the same row", () => {
  const { cwd, home, env } = isolated();
  const first = child(STAMPS, { ...env, RT_GCP_PROJECT: 'none', RT_DEPLOYMENT: undefined }, cwd);
  const second = child(STAMPS, { ...env, RT_GCP_PROJECT: 'none', RT_DEPLOYMENT: 'second' }, cwd);
  const root = path.join(home, '.rational-trains');
  assert.deepEqual([first.file, second.file], [path.join(root, 'journal.db'), path.join(root, 'deployments', 'second', 'journal.db')]);
  for (const [out, repo] of [[first, REPO], [second, REPO]]) {
    assert.deepEqual(out.trains, [{ repo, rt_version: rtVersion() }, { repo, rt_version: rtVersion() }], 'BigQuery, then SQLite');
    assert.deepEqual(out.test_files, [{ repo, rt_version: rtVersion() }, { repo, rt_version: rtVersion() }], 'a table stamped since #937');
  }
});

// protects: a row BigQuery refuses landing in SQLite, or a part of one call landing without the rest
test('RowsRefused for the rows BigQuery refuses, no such field for a column the table lacks, and a refused call writes no row', async () => {
  for (const [table, row, why] of [
    ['car_events', event('x216', { source: null }), /row 0 refused: source is REQUIRED/],
    ['car_events', event('x216', { ts: 'yesterday' }), /ts is TIMESTAMP, and yesterday is not one/],
    ['car_events', event('x216', { pr: 2.5 }), /pr is INTEGER/],
    ['test_runs', { ...RUN, failed_gates: null }, /failed_gates is REPEATED/],
    ['test_runs', { ...RUN, coverage_lines_pct: Infinity }, /coverage_lines_pct is FLOAT64/],
    ['test_runs', { ...RUN, dirty: 'yes' }, /dirty is BOOL/],
  ]) await assert.rejects(append(table, [row], { token }), (e) => e instanceof RowsRefused && why.test(e.message), String(why));
  await assert.rejects(append('car_events', [event('x216', { nope: 1 })], { token }), (e) => !(e instanceof RowsRefused) && /car_events: row 0 refused: no such field: nope\./.test(e.message));
  await assert.rejects(append('car_events', [event('good216'), event('bad216', { ts: null })], { token }), /row 1 refused: ts is REQUIRED/);
  const db = readyJournal(openDatabase(':memory:'));
  const idOf = (r) => (r.event_id === 'b' ? assert.fail('no id') : r.event_id);
  assert.throws(() => insertRows('car_events', [event('a'), event('b')], { idOf, db }), /no id/);
  assert.equal(insertRows('car_events', [event('c')], { idOf, db }), 1, 'no transaction is left open');
  assert.deepEqual(db.prepare('SELECT event_id FROM car_events').all().map((x) => x.event_id), ['c']);
  assert.deepEqual(await query(`SELECT event_id FROM ${T('car_events')} WHERE event_id IN UNNEST(['x216', 'good216', 'bad216'])`, { token }), []);
});

// protects: a retried write landing twice, the id table growing with the journal, or another process's write not seen
test('one id twice within 60 s is one row; 61 s apart it is two and the old ids are pruned; a second process on the file dedupes too', () => {
  const file = path.join(tmp(), 'journal.db');
  const db = readyJournal(openDatabase(file));
  const t0 = Date.parse(AT);
  const write = (ids, s) => insertRows('car_events', ids.map((id) => event(id)), { idOf: ID_OF.car_events, db, now: () => t0 + s * 1000 });
  const counts = () => Object.fromEntries(db.prepare('SELECT event_id, COUNT(*) AS n FROM car_events GROUP BY event_id').all().map((x) => [x.event_id, x.n]));
  const ids = () => db.prepare('SELECT id, at FROM _inserts ORDER BY id').all().map((x) => [x.id.split(':')[0], Math.round(x.at - t0 / 1000)]);
  assert.equal(DEDUPE_SECONDS, 60);
  assert.deepEqual([write(['a', 'a'], 0), write(['a'], 60), write(['b'], 30)], [2, 1, 1], 'a skipped row is counted as written');
  assert.deepEqual(counts(), { a: 1, b: 1 });
  write(['a'], 61);
  assert.deepEqual(counts(), { a: 2, b: 1 });
  assert.deepEqual(ids(), [['a', 61], ['b', 30]]);
  write(['c'], 91);
  assert.deepEqual(ids(), [['a', 61], ['c', 91]], "b's id is gone, 61 s old");
  const other = child(`
import { openDatabase } from './lib/sqlite.mjs';
import { ID_OF } from './quality/journal.mjs';
import { insertRows } from './quality/sqlite-journal.mjs';
const event = (id) => ({ event_id: id, recorded_at: ${JSON.stringify(AT)}, source: 's', ts: ${JSON.stringify(AT)}, stage: 'merged' });
console.log(insertRows('car_events', ['c', 'd'].map(event), { idOf: ID_OF.car_events, db: openDatabase(${JSON.stringify(file)}), now: () => ${t0 + 120_000} }));
`);
  assert.equal(other, 2);
  assert.deepEqual(counts(), { a: 2, b: 1, c: 1, d: 1 });
});

// protects: a journal written here whose materialised twins go stale at its first insert and are read live from then on (#1602)
test('written here: an insert voids the twins over its table in its own transaction, the seam rebuilds them within a second, and the heavy views read their cached forms', async () => {
  const heavy = heavyViewsOf(twins().map((t) => t.name).join(' '));
  const db = openDatabase(journalFile());
  const cached = (/** @type {string} */ view) => cachedText(db, `SELECT * FROM ${view}`) !== `SELECT * FROM ${view}`;
  await append('car_events', [event('e1602', { pr: 1602 })], { token });
  await new Promise((done) => setTimeout(done, 1100));
  assert.deepEqual(heavy.filter((v) => !cached(v)), [], 'every heavy view current within a second of a write through the seam');
  insertRows('car_events', [event('e1602b', { pr: 1602 })], { idOf: ID_OF.car_events, db });
  assert.deepEqual(heavy.filter(cached), [], 'car_events is under every heavy view');
  assert.deepEqual(await query(`SELECT COUNT(*) AS n FROM ${T('car_events_latest')} WHERE pr = 1602`, { token }), [{ n: '2' }], 'read live meanwhile');
  assert.ok(refreshWritten(db).includes('v_trains'));
  assert.deepEqual(heavy.filter((v) => !cached(v)), []);
  const twice = `import { append } from './quality/journal.mjs';
const e = (id) => (${JSON.stringify(event('x', { pr: 1602 }))});
for (const id of ['e1602c', 'e1602d']) await append('car_events', [{ ...e(), event_id: id }], { token: 'sqlite' });
console.log(1);`;
  assert.equal(child(twice), 1);
  assert.deepEqual(heavy.filter((v) => !cached(v)), [], "a process's last write within the second is rebuilt as it exits");
  db.exec("UPDATE _meta SET value = 'an older system' WHERE key = 'views'");
  sqliteViews();
  assert.deepEqual(heavy.filter((v) => !cached(v)), [], "the views step of an upgrade builds a populated journal's twins");
  assert.deepEqual(await query(`SELECT COUNT(*) AS n FROM ${T('car_events_latest')} WHERE pr = 1602`, { token }), [{ n: '4' }]);
});

// protects: a journal write on a machine without gcloud failing before its first row
test("gcloudToken() is 'sqlite' with no gcloud on PATH; record() writes to SQLite, and nothing under RT_QUALITY_OFF=1", async () => {
  const PATH = process.env.PATH;
  process.env.PATH = tmp();
  try {
    assert.equal(gcloudToken(), 'sqlite');
  } finally {
    process.env.PATH = PATH;
  }
  const row = trainStateRow({ train: 9218, state: 'ready', source: 'signal', recordedAt: AT });
  assert.deepEqual(await record({ trains: [row] }, { env: {}, warn: assert.fail }), { ok: true, written: { trains: 1 } });
  assert.deepEqual(await record({ trains: [{ ...row, event_id: 'off' }] }, { env: { RT_QUALITY_OFF: '1' } }), { ok: true, skipped: true, written: {} });
  assert.deepEqual(await query(`SELECT event_id FROM ${T('trains')} WHERE train_issue = 9218`, { token }), [{ event_id: row.event_id }]);
});

// protects: a BigQuery query SQLite would answer wrongly with no error, or a portable one it cannot run
test('a portable string takes four rewrites and the template; the forms SQLite answers otherwise are refused, asking for a pair', async () => {
  const one = async (sql, params) => (await query(sql, { token, params }))[0];
  assert.deepEqual(await one(`SELECT COUNT(*) AS n FROM ${T('trains')} WHERE train_issue = 1`), { n: '0' }, 'no project or dataset is read');
  assert.deepEqual(await one("SELECT x FROM (SELECT 2 AS x) WHERE x IN UNNEST([1, 2, 3]) AND 'b' NOT IN UNNEST(['a', r'c'])"), { x: '2' });
  assert.deepEqual(await one("SELECT r'a\\d' AS re, typeof(CAST(7 AS STRING)) AS t"), { re: 'a\\d', t: 'text' });
  assert.deepEqual(await one("SELECT '{{repo}}' AS repo, '{{deployment}}' AS d"), { repo: REPO, d: config().deployment ?? '' });
  assert.deepEqual(await one("SELECT 'IN UNNEST([1]) AS STRING) DATE( @x' AS s -- the car's row"), { s: 'IN UNNEST([1]) AS STRING) DATE( @x' });
  assert.deepEqual(await one('SELECT @a AS a, typeof(@a) AS t', { a: 7 }), { a: '7', t: 'text' });
  assert.deepEqual(await one("SELECT 1 = 1 AS b, 'Abc' LIKE 'abc' AS ci, 'abc' LIKE 'a_c' AS cs"), { b: '1', ci: '0', cs: '1' }, "a computed boolean, and LIKE is BigQuery's, case-sensitive");
  const sqlite = `SELECT 1 = 1 AS b, 2 > 1 AS c, (SELECT COUNT(*) FROM ${T('trains')} WHERE 1 = 0) AS n`;
  assert.deepEqual(await query({ bigquery: 'SELECT TRUE AS b, 2 > 1 AS c, 0 AS n', sqlite, bools: ['b'] }, { token }), [{ b: 'true', c: '1', n: '0' }]);
  await assert.rejects(query('SELECT @a AS a', { token }), /@a has no value in params/);
  const commented = "SELECT @a AS a -- the car's row, @nope\n, @b AS b, 'x' AS c";
  assert.deepEqual(await one(commented, { a: 1, b: 2 }), { a: '1', b: '2', c: 'x' }, 'an apostrophe in a comment hides no parameter, and a comment asks for none');
  await assert.rejects(query(commented, { token, params: { a: 1 } }), /@b has no value in params/);
  const pair = /needs a dialect pair \{ bigquery, sqlite \}/;
  for (const [sql, why] of [
    [`SELECT DATE(recorded_at, 'Europe/Berlin') AS d FROM ${T('trains')}`, /DATE\(…\) answers otherwise in SQLite/],
    [`SELECT CAST(recorded_at AS TIMESTAMP) AS t FROM ${T('trains')}`, /CAST\(… AS TIMESTAMP\) answers otherwise/],
    ["SELECT CAST('true' AS bool) AS b, CAST(x AS DATE) AS d", /CAST\(… AS BOOL\)/],
    [`SELECT DATE(recorded_at) AS d FROM ${T('trains')}`, /DATE\(…\)/],
    ['SELECT CURRENT_TIMESTAMP AS now', /CURRENT_TIMESTAMP answers otherwise/],
    ["SELECT 'a\\nb' AS s", /a backslash in a string/],
    ['SELECT 1 FROM `{{project}}.{{dataset}}.INFORMATION_SCHEMA.COLUMNS`', /a SQLite journal has no project or dataset/],
  ]) await assert.rejects(query(sql, { token }), (e) => why.test(e.message) && pair.test(e.message), sql);
  const qualify = `SELECT train_issue, state FROM ${T('trains')} QUALIFY ROW_NUMBER() OVER (PARTITION BY train_issue ORDER BY recorded_at DESC) = 1`;
  await assert.rejects(query(qualify, { token }), (e) => pair.test(e.message) && /SQLite cannot read it/.test(e.message) && e.message.includes(`(${qualify.slice(0, 80)})`));
  await assert.rejects(query({ bigquery: 'SELECT 1', sqlite: 'SELEKT 1' }, { token }), /the pair's sqlite text: SQLite cannot read it/);
  await assert.rejects(query({ sqlite: 'SELECT 1' }, { token }), /a dialect pair is \{ bigquery, sqlite, bools\? \}/);
  assert.equal(await dryRun(`SELECT state FROM ${T('trains')}`, { token }), undefined);
  await assert.rejects(dryRun(qualify, { token }), (e) => /syntax error/.test(e.message) && !pair.test(e.message), "dryRun throws SQLite's own message");
});

const BIGQUERY = `
import fs from 'node:fs';
import { insertRows, query as direct } from './quality/bigquery.mjs';
import { append, ID_OF, query, readStore, writeStore } from './quality/journal.mjs';
import { journalFile } from './quality/sqlite-schema.mjs';
const sent = [];
const answer = (url, body) => (!body ? { schema: { fields: [{ name: 'repo' }, { name: 'rt_version' }] } } : url.endsWith('/queries') ? { jobComplete: true, schema: { fields: [] }, rows: [] } : {});
const fetchImpl = async (url, init = {}) => (sent.push([String(url), init.body ?? null]), new Response(JSON.stringify(answer(String(url), init.body))));
const row = { event_id: 'e216', recorded_at: ${JSON.stringify(AT)}, source: 's', ts: ${JSON.stringify(AT)}, stage: 'merged' };
let error = null;
try {
  await append('car_events', [row], { token: 't', fetchImpl });
  await insertRows('car_events', [row], { token: 't', idOf: ID_OF.car_events, fetchImpl });
  await query('SELECT @a AS a', { token: 't', fetchImpl, params: { a: 'b' } });
  await direct('SELECT @a AS a', { token: 't', fetchImpl, params: { a: 'b' } });
} catch (e) {
  error = e.message;
}
console.log(JSON.stringify({ store: writeStore(), reads: readStore(), posts: sent.filter(([, body]) => body), error, sqlite: fs.existsSync(journalFile()) }));
`;

// protects: a cloud installation's journal changed by the switch, or one that lost its env turning local in silence
test('a project, or unset with a probe that finds one: the insertAll body and the query request as before; unset with no answer refuses, with no SQLite', () => {
  const { cwd, env: home } = isolated();
  const answers = tmp();
  fs.writeFileSync(path.join(answers, 'gcloud.out'), 'probed-project\n');
  const unset = { ...home, RT_GCP_PROJECT: undefined, GCE_METADATA_HOST: '127.0.0.1:9' };
  for (const [env, project] of [[{ ...home, RT_GCP_PROJECT: 'example-project' }, 'example-project'], [{ ...unset, RT_STUB_ANSWERS: answers }, 'probed-project']]) {
    const { store, reads, posts, error, sqlite } = child(BIGQUERY, env, cwd);
    assert.deepEqual([store, reads, error, sqlite, posts.length], ['bigquery', 'bigquery', null, false, 4], project);
    assert.equal(posts[0][0], `https://bigquery.googleapis.com/bigquery/v2/projects/${project}/datasets/example_dataset/tables/car_events/insertAll`);
    assert.deepEqual(posts[0], posts[1], 'the insertAll body');
    const submitted = (/** @type {[string, string]} */ [url, body]) => {
      const { requestId, ...rest } = JSON.parse(body);
      return [url, rest, typeof requestId];
    };
    assert.deepEqual(submitted(posts[2]), submitted(posts[3]), 'the query request, its requestId one per call (#2050)');
  }
  const lost = child(BIGQUERY, unset, cwd);
  assert.deepEqual([lost.store, lost.posts, lost.sqlite], ['bigquery', [], false]);
  assert.match(lost.error, /is not configured \(RT_GCP_PROJECT\)/);
});

const OPENER = `
import { openDatabase } from './lib/sqlite.mjs';
while (Date.now() < Number(process.env.AT));
try {
  const db = openDatabase(process.env.FILE);
  db.exec('BEGIN IMMEDIATE; CREATE TABLE IF NOT EXISTS t (a); INSERT INTO t VALUES (1); COMMIT;');
  console.log('ok');
} catch (error) {
  console.log(error.message);
}
`;

/** @param {string} file @param {number} at @returns {Promise<string>} */
const opener = (file, at) =>
  new Promise((resolve) => {
    const c = spawn(process.execPath, ['--no-warnings', '--input-type=module', '-e', OPENER], { cwd: systemRoot(), env: { ...process.env, FILE: file, AT: String(at) } });
    let out = '';
    c.stdout.on('data', (d) => (out += d));
    c.on('close', () => resolve(out.trim()));
  });

// protects: a process that opens a new journal beside another failing "database is locked" at once, never waiting
test('six processes opening one new journal.db at the same instant all write; toWal waits out SQLITE_BUSY alone, and only within the busy timeout', async () => {
  for (let round = 0; round < 4; round++) {
    const file = path.join(tmp(), 'journal.db');
    const at = Date.now() + 500;
    assert.deepEqual(await Promise.all(Array.from({ length: 6 }, () => opener(file, at))), Array(6).fill('ok'), `round ${round}`);
  }
  const busy = Object.assign(new Error('database is locked'), { errcode: 5 });
  let clock = 0;
  let tries = 0;
  const flaky = { exec: () => (++tries < 3 ? assert.fail(busy) : undefined) };
  toWal(/** @type {any} */ (flaky), { now: () => clock, sleep: (ms) => (clock += ms) });
  assert.equal(tries, 3);
  const always = { exec: () => assert.fail(busy) };
  assert.throws(() => toWal(/** @type {any} */ (always), { now: () => clock, sleep: (ms) => (clock += ms) }), /database is locked/);
  const other = { exec: () => assert.fail(Object.assign(new Error('disk I/O error'), { errcode: 10 })) };
  assert.throws(() => toWal(/** @type {any} */ (other), { sleep: () => assert.fail('no wait for another error') }), /disk I\/O error/);
});
