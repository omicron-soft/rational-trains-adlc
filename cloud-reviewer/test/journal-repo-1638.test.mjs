import { NAMES_ENV, REPO } from '../../lib/test-names.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { loadConfig } from '../../lib/config.mjs';
import { append, ID_OF, manualStepRow, PROVENANCE_COLUMNS, REPO_COLUMN, repoStamp, trainEventRow, trainStateRow, writersColumns } from '../../quality/journal.mjs';
import { record } from '../../quality/record.mjs';
import { appendRuns } from '../../quality/write-test-run.mjs';
import { checkJournal, checkRepos, FIRST_DEPLOYMENT, repoColumnSql, repoLines, repoRowsSql, TABLES } from '../../quality/journal-check.mjs';
import { productRoot, systemRoot } from '../../lib/system-root.mjs';

const root = productRoot();
const quality = (file) => fs.readFileSync(path.join(systemRoot(), 'quality', file), 'utf8');
const AT = '2026-10-25T12:00:00.000Z';
const OTHER = 'example-owner/rational-delivery';

const FIRST_ROWS = Object.freeze({
  trains: [trainStateRow({ train: 1647, state: 'running', from: 'ready', source: 'signal', recordedAt: AT, kind: 'standard', shortName: 'Second Deployment', version: '0.5.34' })],
  manual_steps: [manualStepRow({ train: 1647, step: '1647:m1', status: 'open', title: 'setup.sh --tables', source: 'manual-step', recordedAt: AT })],
  train_events: [trainEventRow({ train: 1647, stage: 'lease_taken', key: '1647-1638-1-1', ts: AT, carIssue: 1638, lane: '1', source: 'gate', recordedAt: AT })],
});

const bodyBefore = (table, rows) => JSON.stringify({ skipInvalidRows: false, ignoreUnknownValues: false, rows: rows.map((json) => ({ insertId: ID_OF[table](json), json })) });

// A table's schema comes from `columns` (missing: a 404), `schemaStatus` fails the read; insertAll always accepts.
function warehouse({ columns = {}, schemaStatus = 200 } = {}) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const u = String(url);
    const method = init.method ?? 'GET';
    calls.push({ method, url: u, body: init.body ?? null });
    if (method === 'POST' && u.endsWith('/insertAll')) return new Response('{}', { status: 200 });
    const table = /\/tables\/([^/?]+)$/.exec(u)?.[1];
    if (method === 'GET' && table) {
      if (schemaStatus !== 200) return new Response('{"error":{"message":"Access Denied"}}', { status: schemaStatus });
      if (!columns[table]) return new Response(`{"error":{"message":"Not found: Table ${table}"}}`, { status: 404 });
      return new Response(JSON.stringify({ schema: { fields: columns[table].map((name) => ({ name, type: 'STRING', mode: 'NULLABLE' })) } }), { status: 200 });
    }
    throw new Error(`unexpected request ${method} ${u}`);
  };
  return { calls, fetchImpl, inserts: () => calls.filter((c) => c.url.endsWith('/insertAll')), reads: () => calls.filter((c) => c.method === 'GET') };
}

test('#1638 every journal table has the nullable repo column, and setup.sh makes every one', () => {
  const files = fs.readdirSync(path.join(systemRoot(), 'quality/schema')).filter((f) => f.endsWith('.json'));
  assert.ok(files.length >= 20, 'the journal has its tables');
  const setup = quality('setup.sh');
  for (const file of files) {
    const name = file.replace(/\.json$/, '');
    const columns = JSON.parse(quality(`schema/${file}`));
    const repo = columns.filter((c) => c.name === REPO_COLUMN);
    assert.equal(repo.length, 1, `${name} has one ${REPO_COLUMN} column`);
    assert.deepEqual([repo[0].type, repo[0].mode], ['STRING', 'NULLABLE'], `${name}.${REPO_COLUMN} is a nullable string`);
    assert.match(repo[0].description, /RT_DEPLOYMENT[\s\S]*NULL is the first deployment's/, `${name}.${REPO_COLUMN} says what NULL is`);
    assert.match(setup, new RegExp(`^table ${name} `, 'm'), `setup.sh makes ${name}`);
    assert.ok(!writersColumns(columns).includes(REPO_COLUMN), 'no writer sends it');
    assert.equal(writersColumns(columns).length, columns.filter((c) => c.name !== 'rt_version' && !PROVENANCE_COLUMNS.includes(c.name)).length - 1);
  }
  assert.deepEqual([...TABLES], files.map((f) => f.replace(/\.json$/, '')).sort(), 'journal-check reads back every table');
  assert.match(setup, /--tables goes before[\s\S]*journal-check\.mjs --repos/, 'setup.sh names the read-back');
});

// protects: the first deployment's new rows left NULL for good, or its write refused where a table lacks the column
test('#941 unset: the first deployment stamps its own repository; a table without the column, or a schema it cannot read, takes the row without it and throws nothing', async () => {
  const first = loadConfig({ env: { ...NAMES_ENV }, root: null });
  assert.equal(first.deployment, null, 'no RT_DEPLOYMENT: the first deployment');
  assert.equal(repoStamp(first), REPO, 'its owner/name, with no install id');
  const columns = Object.fromEntries(Object.keys(FIRST_ROWS).map((t) => [t, ['event_id', REPO_COLUMN]]));
  const w = warehouse({ columns });
  for (const [table, rows] of Object.entries(FIRST_ROWS)) assert.equal(await append(table, rows, { token: 't', fetchImpl: w.fetchImpl, project: 'p-unset', dataset: 'd', repo: repoStamp(first), version: null }), 1);
  assert.deepEqual(w.inserts().map((c) => JSON.parse(c.body).rows[0].json.repo), [REPO, REPO, REPO]);
  const lacking = [['p-no-column', { columns: Object.fromEntries(Object.keys(FIRST_ROWS).map((t) => [t, ['event_id']])) }], ['p-no-table', {}], ['p-denied', { columns, schemaStatus: 403 }]];
  for (const [project, o] of lacking) {
    const bare = warehouse(o);
    for (const [table, rows] of Object.entries(FIRST_ROWS)) assert.equal(await append(table, rows, { token: 't', fetchImpl: bare.fetchImpl, project, dataset: 'd', repo: repoStamp(first), version: null }), 1, project);
    assert.deepEqual(bare.inserts().map((c) => c.body), Object.entries(FIRST_ROWS).map(([table, rows]) => bodyBefore(table, rows)), `${project}: the row as it was, with no repo`);
  }
  const strangers = warehouse({ columns: { trains: ['event_id'] } });
  await assert.rejects(append('trains', FIRST_ROWS.trains, { token: 't', fetchImpl: strangers.fetchImpl, project: 'p-other', dataset: 'd', repo: OTHER, version: null }), /^Error: trains has no repo column yet/, "another repository's row from the first deployment's process is never left to read as its own");
  const given = warehouse({ columns });
  const left = warehouse({ columns });
  const viaRecord = warehouse({ columns });
  const own = repoStamp();
  for (const [table, rows] of Object.entries(FIRST_ROWS)) {
    await append(table, rows, { token: 't', fetchImpl: given.fetchImpl, project: 'p-default', dataset: 'd', repo: own });
    await append(table, rows, { token: 't', fetchImpl: left.fetchImpl, project: 'p-default', dataset: 'd' });
  }
  assert.deepEqual(left.inserts(), given.inserts(), 'no repo given: the process default');
  const done = await record(FIRST_ROWS, { token: 't', fetchImpl: viaRecord.fetchImpl, env: {} });
  assert.equal(done.ok, true, done.error);
  assert.deepEqual(
    viaRecord.inserts().map((c) => c.body),
    given.inserts().map((c) => c.body),
  );
});

test('#1638 unset: a null repo is left out, never sent to a table without the column', async () => {
  const w = warehouse();
  const row = { ...FIRST_ROWS.trains[0], [REPO_COLUMN]: null };
  await append('trains', [row], { token: 't', fetchImpl: w.fetchImpl, project: 'p-null', dataset: 'd', repo: null, version: null });
  assert.equal(w.inserts()[0].body, bodyBefore('trains', FIRST_ROWS.trains), 'sent as if the row never had it');
  assert.ok(Object.hasOwn(row, REPO_COLUMN), "the writer's row is not changed");
  const mine = warehouse();
  await append('trains', [{ ...FIRST_ROWS.trains[0], [REPO_COLUMN]: OTHER }], { token: 't', fetchImpl: mine.fetchImpl, project: 'p-null', dataset: 'd', repo: null, version: null });
  assert.equal(JSON.parse(mine.inserts()[0].body).rows[0].json.repo, OTHER);
  assert.equal(mine.reads().length, 0);
});

test("#1638 set: every row carries the deployment's repo, and the schema is read once per table", async () => {
  const second = loadConfig({ env: { ...NAMES_ENV, RT_DEPLOYMENT: 'rational-delivery' }, root: null });
  assert.equal(second.deployment, 'rational-delivery');
  assert.equal(repoStamp(second), REPO, 'its own owner/name');
  const repo = repoStamp(second);
  const columns = Object.fromEntries(Object.keys(FIRST_ROWS).map((t) => [t, ['event_id', 'recorded_at', REPO_COLUMN]]));
  const w = warehouse({ columns });
  for (const [table, rows] of Object.entries(FIRST_ROWS)) await append(table, rows, { token: 't', fetchImpl: w.fetchImpl, project: 'p-set', dataset: 'd', repo, version: null });
  for (const [table, rows] of Object.entries(FIRST_ROWS)) await append(table, rows, { token: 't', fetchImpl: w.fetchImpl, project: 'p-set', dataset: 'd', repo, version: null });
  assert.deepEqual(
    w.reads().map((c) => c.url.replace(/^.*\/projects\//, '')),
    Object.keys(FIRST_ROWS).map((t) => `p-set/datasets/d/tables/${t}`),
    'one schema read per table in a process',
  );
  assert.equal(w.inserts().length, 6);
  for (const c of w.inserts()) {
    const table = /\/tables\/([^/]+)\/insertAll$/.exec(c.url)[1];
    const [sent] = JSON.parse(c.body).rows;
    const [given] = FIRST_ROWS[table];
    assert.deepEqual(sent.json, { ...given, [REPO_COLUMN]: REPO }, `${table}: the row and its repo`);
    assert.equal(sent.insertId, ID_OF[table](given), `${table}: the insertId the row always had`);
  }
  const over = warehouse({ columns });
  await append('trains', [{ ...FIRST_ROWS.trains[0], [REPO_COLUMN]: OTHER }], { token: 't', fetchImpl: over.fetchImpl, project: 'p-over', dataset: 'd', repo });
  assert.equal(JSON.parse(over.inserts()[0].body).rows[0].json.repo, REPO);
});

test('#1638 set, the column missing: refused loudly before any row is sent, until setup.sh adds it', async () => {
  const columns = { trains: ['event_id', 'recorded_at'] };
  const w = warehouse({ columns });
  await assert.rejects(append('trains', FIRST_ROWS.trains, { token: 't', fetchImpl: w.fetchImpl, project: 'p-missing', dataset: 'd', repo: OTHER }), (error) => {
    assert.match(error.message, /^trains has no repo column yet/);
    assert.match(error.message, /bash rational-trains\/quality\/setup\.sh --tables/);
    assert.match(error.message, /nothing written/);
    assert.doesNotMatch(error.message, /no such field/i);
    return true;
  });
  assert.equal(w.inserts().length, 0, 'no row sent');
  await assert.rejects(append('trains', FIRST_ROWS.trains, { token: 't', fetchImpl: w.fetchImpl, project: 'p-missing', dataset: 'd', repo: OTHER }), /^Error: trains has no repo column yet/);
  assert.deepEqual([w.reads().length, w.inserts().length], [2, 0]);
  columns.trains.push(REPO_COLUMN);
  assert.equal(await append('trains', FIRST_ROWS.trains, { token: 't', fetchImpl: w.fetchImpl, project: 'p-missing', dataset: 'd', repo: OTHER }), 1);
  assert.equal(JSON.parse(w.inserts().at(-1).body).rows[0].json.repo, OTHER);
  const gone = warehouse();
  await assert.rejects(append('trains', FIRST_ROWS.trains, { token: 't', fetchImpl: gone.fetchImpl, project: 'p-gone', dataset: 'd', repo: OTHER }), /trains: its schema could not be read \(404[\s\S]*nothing was written/);
  const denied = warehouse({ columns: { trains: [REPO_COLUMN] }, schemaStatus: 403 });
  await assert.rejects(append('trains', FIRST_ROWS.trains, { token: 't', fetchImpl: denied.fetchImpl, project: 'p-denied', dataset: 'd', repo: OTHER }), /its schema could not be read \(403/);
  assert.equal(gone.inserts().length + denied.inserts().length, 0);
  const runs = warehouse({ columns: { test_runs: ['run_id', 'recorded_at'] } });
  await assert.rejects(appendRuns([{ run_id: 'r1', source: 'build', recorded_at: AT, provision_seconds: 3 }], { token: 't', fetchImpl: runs.fetchImpl, project: 'p-runs', dataset: 'd', repo: OTHER, idOf: (row) => `${row.run_id}:${row.source}` }), /test_runs has no repo column yet/);
  assert.deepEqual([runs.reads().length, runs.inserts().length], [1, 0], 'one schema read, no retry, nothing sent');
});

test('#1638 journal-check: the column on every table, and the rows by repository', async () => {
  assert.match(repoColumnSql().bigquery, /INFORMATION_SCHEMA\.COLUMNS` WHERE column_name = 'repo'$/);
  const sql = repoRowsSql(['cars', 'trains', 'no_such_table; DROP']);
  assert.equal(sql.split('UNION ALL').length, 2, 'only schema tables');
  assert.match(sql, /SELECT 'cars' AS table_name, repo AS repo, COUNT\(\*\) AS n FROM `\{\{project\}\}\.\{\{dataset\}\}\.cars` GROUP BY repo/);
  assert.doesNotMatch(sql, /DROP/);

  const all = [...TABLES];
  const rows = [
    { table_name: 'cars', repo: null, n: '812' },
    { table_name: 'car_events', repo: null, n: '9120' },
    { table_name: 'cars', repo: OTHER, n: '3' },
    { table_name: 'review_runs', repo: OTHER, n: '19' },
  ];
  assert.deepEqual(repoLines({ have: all, rows, deployment: null }), [
    `OK    repo column: on all ${TABLES.length} journal tables`,
    `OK    rows of ${FIRST_DEPLOYMENT}: 9932 (car_events 9120, cars 812)`,
    `OK    rows of ${OTHER}: 22 (cars 3, review_runs 19)`,
  ]);
  const none = repoLines({ have: [], rows: [], deployment: null });
  assert.deepEqual(none.length, 1);
  assert.match(none[0], /^WAIT {2}repo column: not yet on any journal table \(bash rational-trains\/quality\/setup\.sh --tables adds it/);
  const some = repoLines({ have: all.filter((t) => t !== 'gate_runs'), rows: [], deployment: 'rational-delivery' });
  assert.match(some[0], /^!! {4}repo column: not yet on gate_runs, and this deployment \(rational-delivery\) writes nothing there until it is/);

  const seen = [];
  const queryImpl = async (q) => (seen.push(q), q.bigquery?.includes('INFORMATION_SCHEMA') ? [...all, 'cars_latest'].map((t) => ({ table_name: t })) : rows);
  assert.deepEqual(await checkRepos({ token: 't', queryImpl, deployment: null }), repoLines({ have: all, rows, deployment: null }));
  assert.equal(seen.length, 2);
  assert.doesNotMatch(seen[1], /cars_latest/, 'a view is no table of the journal');
  const failed = await checkRepos({ token: 't', queryImpl: async () => { throw new Error('403 Access Denied'); }, deployment: null });
  assert.deepEqual(failed, ['!!    the repository key could not be read (403 Access Denied)']);
  const gh = (args) => (args[0] === 'pr' ? [] : args[1].endsWith('/sub_issues?per_page=100') ? [] : { body: '**State:** running\n' });
  const whole = await checkJournal({ trains: [1647], token: 't', queryImpl: async () => [], gh, deployment: 'rational-delivery' });
  assert.match(whole.lines.at(-1), /^!! {4}repo column: not yet on any journal table/);
  assert.ok(whole.gaps >= 1, 'a gap for a deployment that writes there');
});
