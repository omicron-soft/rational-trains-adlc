import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { openDatabase } from '../../lib/sqlite.mjs';
import { bqIso } from '../../lib/time.mjs';
import { BIGQUERY_FUNCTIONS, registerBigQueryFunctions, SQLITE_NATIVE } from '../../quality/sqlite-functions.mjs';

const connection = () => registerBigQueryFunctions(openDatabase(':memory:'));
const db = connection();
/** @param {string} sql @param {...any} params */
const one = (sql, ...params) => Object.values(db.prepare(sql).get(...params) ?? {})[0];
const at = (iso) => Date.parse(iso) / 1000;

const SCALAR_ARGS = {
  concat: ['a', 'b', 'c'],
  regexp_contains: ['abc', 'b'],
  regexp_extract: ['abc', 'b'],
  regexp_replace: ['abc', 'b', 'x'],
  starts_with: ['abc', 'a'],
  ends_with: ['abc', 'c'],
  safe_divide: [1, 2],
  safe_int: ['1'],
  safe_float: ['1'],
  split_part: ['a,b', ',', 0],
  json_value: ['{"a":1}', '$.a'],
  date_tz: [0, 'UTC'],
  current_date_tz: ['UTC'],
  date_trunc: ['2026-11-05', 'MONTH'],
  format_timestamp: ['%F', 0, 'UTC'],
  unix_millis: [0],
};
const AGGREGATE_NAMES = ['countif', 'logical_or', 'logical_and', 'any_value', 'newest', 'newest_nonnull', 'oldest', 'oldest_nonnull', 'percentile_cont', 'approx_quantile'];

// protects: a function a twin calls and this module forgot, or a native SQLite one registered over
test('the names are the scalars and aggregates the issue lists, none of them native, and every native one answers unregistered', () => {
  assert.deepEqual([...BIGQUERY_FUNCTIONS].sort(), [...Object.keys(SCALAR_ARGS), ...AGGREGATE_NAMES].sort());
  assert.deepEqual(BIGQUERY_FUNCTIONS.filter((n) => SQLITE_NATIVE.includes(n)), []);
  const bare = openDatabase(':memory:');
  const listed = new Set(bare.prepare('SELECT name FROM pragma_function_list').all().map((r) => r.name));
  assert.deepEqual(SQLITE_NATIVE.filter((n) => !listed.has(n) && n !== 'json_each'), []);
  assert.equal(bare.prepare("SELECT count(*) AS n FROM json_each('[1,2]')").get().n, 2);
  const mine = new Set(db.prepare('SELECT name FROM pragma_function_list').all().map((r) => r.name));
  assert.deepEqual(BIGQUERY_FUNCTIONS.filter((n) => !mine.has(n)), []);
});

test('registerBigQueryFunctions twice on one connection throws nothing, and a second connection gets its own', () => {
  assert.equal(registerBigQueryFunctions(db), db);
  assert.equal(one('SELECT starts_with(?, ?)', 'bar', 'b'), 1);
  assert.equal(connection().prepare('SELECT safe_divide(20, 4) AS v').get().v, 5);
});

test('every scalar is NULL for a NULL in any argument', () => {
  for (const [name, args] of Object.entries(SCALAR_ARGS)) {
    const sql = `SELECT ${name}(${args.map(() => '?').join(', ')})`;
    assert.notEqual(one(sql, ...args), null, name);
    args.forEach((_, i) => assert.equal(one(sql, ...args.map((a, j) => (i === j ? null : a))), null, `${name} with argument ${i} NULL`));
  }
});

test('regexp_contains, regexp_extract and regexp_replace answer as BigQuery documents', () => {
  assert.equal(one("SELECT regexp_contains('foo@example.com', '@[a-zA-Z0-9-]+\\.[a-zA-Z0-9-.]+')"), 1);
  assert.equal(one("SELECT regexp_contains('www.example.net', '@[a-zA-Z0-9-]+\\.[a-zA-Z0-9-.]+')"), 0);
  assert.equal(one("SELECT regexp_extract('foo@example.com', '^[a-zA-Z0-9_.+-]+')"), 'foo');
  assert.equal(one("SELECT regexp_extract('src/a.ts:42', ':(\\d+)$')"), '42');
  assert.equal(one("SELECT regexp_extract('src/a.ts', ':(\\d+)$')"), null);
  assert.equal(one("SELECT regexp_extract('ab', 'a(x)?')"), null);
  assert.equal(one("SELECT regexp_extract('v1.2.3', '^v(?P<n>\\d+)')"), '1');
  assert.equal(one("SELECT regexp_replace('# Heading', '^# ([a-zA-Z0-9\\s]+$)', '<h1>\\1</h1>')"), '<h1>Heading</h1>');
  assert.equal(one("SELECT regexp_replace('a-b-c', '-', '$&\\\\')"), 'a$&\\b$&\\c');
  assert.equal(one("SELECT regexp_replace('ab', '(a)', '[\\0]')"), '[a]b');
  assert.throws(() => one("SELECT regexp_replace('ab', '(a)', '\\2')"), /names group 2/);
});

// protects: SQLite's own concat, which reads NULL as '', answering where BigQuery's CONCAT is NULL
test('concat is NULL when any part is NULL, as BigQuery\'s CONCAT is', () => {
  assert.equal(one("SELECT concat('a', 1, 'b')"), 'a1b');
  assert.equal(one("SELECT concat('one')"), 'one');
  assert.equal(one("SELECT concat(NULL, ':tests_start')"), null);
  assert.equal(openDatabase(':memory:').prepare("SELECT concat(NULL, 'x') AS v").get().v, 'x');
});

test('starts_with, ends_with, safe_divide, safe_int, safe_float and split_part answer as BigQuery documents', () => {
  assert.deepEqual(['foo', 'bar', 'baz'].map((s) => one('SELECT starts_with(?, ?)', s, 'b')), [0, 1, 1]);
  assert.deepEqual(['apple', 'banana', 'orange'].map((s) => one('SELECT ends_with(?, ?)', s, 'e')), [1, 0, 1]);
  assert.deepEqual([[20, 4], [0, 20], [20, 0]].map(([a, b]) => one('SELECT safe_divide(?, ?)', a, b)), [5, 0, null]);
  assert.deepEqual(['x', '', '4.5', ' 42 ', '+7', '0x123', '-0x123', '9223372036854775808'].map((s) => one('SELECT safe_int(?)', s)), [null, null, null, 42, 7, 291, -291, null]);
  assert.equal(one("SELECT safe_int('9223372036854775807') = 9223372036854775807"), 1);
  assert.deepEqual([4.5, -4.5, 2.4].map((x) => one('SELECT safe_int(?)', x)), [5, -5, 2]);
  assert.deepEqual(['3.5', ' 1e3 ', '.5', 'x', '', '1.2.3', '-inf', 'nan'].map((s) => one('SELECT safe_float(?)', s)), [3.5, 1000, 0.5, null, null, null, -Infinity, null]);
  assert.deepEqual([0, 1, 2, 3, -1].map((i) => one("SELECT split_part('a/b/c', '/', ?)", i)), ['a', 'b', 'c', null, null]);
  assert.equal(one("SELECT split_part('', ',', 0)"), '');
  assert.equal(one("SELECT split_part('abc', '', 2)"), 'c');
});

test('json_value gives a scalar as text and NULL for anything else', () => {
  const j = JSON.stringify({ name: 'Jakob', age: '6', pr: 214, big: 0, ok: true, none: null, a: { b: [1, 'two'] }, 'x.y': 'dotted' }).replace('"big":0', '"big":9007199254740993');
  const cases = { '$.name': 'Jakob', '$.age': '6', '$.pr': '214', '$.big': '9007199254740993', '$.ok': 'true', '$.none': null, '$.a': null, '$.a.b': null, '$.a.b[1]': 'two', "$['a'].b[0]": '1', '$."x.y"': 'dotted', '$.missing': null, '$.a.b.c': null, '$[0]': null };
  for (const [path, want] of Object.entries(cases)) assert.equal(one('SELECT json_value(?, ?)', j, path), want, path);
  assert.equal(one("SELECT json_value('[\"a\", 3]', '$[1]')"), '3');
  assert.equal(one("SELECT json_value('{not json', '$.a')"), null);
  assert.throws(() => one("SELECT json_value('{}', 'a')"), /not a JSONPath/);
});

test('date_tz takes the day in the zone across both 2026 DST changes in Europe/Berlin, and in UTC', () => {
  const moments = ['2026-03-28T22:59:59Z', '2026-03-28T23:30:00Z', '2026-03-29T21:59:59Z', '2026-03-29T22:30:00Z', '2026-10-24T22:30:00Z', '2026-10-25T22:59:59Z', '2026-10-25T23:00:00Z'];
  const day = (zone) => moments.map((iso) => one('SELECT date_tz(?, ?)', at(iso), zone));
  assert.deepEqual(day('Europe/Berlin'), ['2026-03-28', '2026-03-29', '2026-03-29', '2026-03-30', '2026-10-25', '2026-10-25', '2026-10-26']);
  assert.deepEqual(day('UTC'), ['2026-03-28', '2026-03-28', '2026-03-29', '2026-03-29', '2026-10-24', '2026-10-25', '2026-10-25']);
  const before = new Date().toISOString().slice(0, 10);
  assert.ok([before, new Date().toISOString().slice(0, 10)].includes(one("SELECT current_date_tz('UTC')")));
  assert.throws(() => one("SELECT date_tz(0, 'Mars/Olympus')"), RangeError);
});

test('date_trunc to DAY, ISOWEEK, WEEK(MONDAY) and MONTH', () => {
  const trunc = (date, unit) => one('SELECT date_trunc(?, ?)', date, unit);
  assert.equal(trunc('2008-12-25', 'MONTH'), '2008-12-01');
  assert.equal(trunc('2015-06-15', 'ISOWEEK'), '2015-06-15');
  assert.deepEqual(['2026-11-02', '2026-11-05', '2026-11-08'].map((d) => trunc(d, 'ISOWEEK')), ['2026-11-02', '2026-11-02', '2026-11-02']);
  assert.equal(trunc('2026-01-01', 'week(monday)'), '2025-12-29');
  assert.equal(trunc('2026-11-05', 'DAY'), '2026-11-05');
  assert.throws(() => trunc('2026-11-05', 'YEAR'), /not one of DAY, ISOWEEK, WEEK\(MONDAY\), MONTH/);
  assert.throws(() => trunc(at('2026-11-05T00:00:00Z'), 'DAY'), /not a DATE/);
});

test("format_timestamp's ISO form equals bqIso for the same moment; unix_millis truncates to the millisecond", () => {
  for (const ts of [at('2026-03-29T01:00:00Z'), 1792071163.067, 0]) {
    assert.equal(one("SELECT format_timestamp('%Y-%m-%dT%H:%M:%SZ', ?)", ts), bqIso(ts).replace(/\.\d{3}Z$/, 'Z'));
  }
  const ts = at('2050-12-25T15:30:55Z');
  assert.equal(one("SELECT format_timestamp('%F %T %%', ?)", ts), '2050-12-25 15:30:55 %');
  assert.equal(one("SELECT format_timestamp('%F %T', ?, 'Europe/Berlin')", ts), '2050-12-25 16:30:55');
  assert.equal(one("SELECT format_timestamp('%d.%m.%Y %H:%M', ?, 'Europe/Berlin')", at('2026-10-24T23:59:00Z')), '25.10.2026 01:59');
  assert.throws(() => one("SELECT format_timestamp('%b', 0)"), /%b is not one of/);
  assert.equal(one('SELECT unix_millis(?)', at('2008-12-25T15:30:00Z')), 1230219000000);
  assert.equal(one('SELECT unix_millis(?)', 1230219000.0019), 1230219000001);
  assert.throws(() => one("SELECT unix_millis('yesterday')"), /REAL epoch seconds/);
});

test('countif, logical_or, logical_and and any_value answer as BigQuery documents', () => {
  db.exec('CREATE TABLE xs (x); INSERT INTO xs VALUES (5), (-2), (3), (6), (-10), (-7), (4), (0)');
  assert.deepEqual({ ...db.prepare('SELECT countif(x < 0) AS neg, countif(x > 0) AS pos, logical_or(x < -9) AS some, logical_and(x < 7) AS every, logical_and(x > 0) AS none FROM xs').get() }, { neg: 3, pos: 4, some: 1, every: 1, none: 0 });
  assert.equal(one('SELECT any_value(x) FROM (SELECT NULL AS x UNION ALL SELECT 7)'), 7);
});

test('each aggregate over an all-NULL group and over no rows answers as BigQuery does: countif 0, every other NULL', () => {
  db.exec('CREATE TABLE nulls (g, x, k); INSERT INTO nulls VALUES (1, NULL, NULL), (1, NULL, NULL)');
  const calls = { countif: 'countif(x)', logical_or: 'logical_or(x)', logical_and: 'logical_and(x)', any_value: 'any_value(x)', newest: 'newest(x, k)', newest_nonnull: 'newest_nonnull(x, k)', oldest: 'oldest(x, k)', oldest_nonnull: 'oldest_nonnull(x, k)', percentile_cont: 'percentile_cont(x, 0.5)', approx_quantile: 'approx_quantile(x, 2, 1)' };
  assert.deepEqual(Object.keys(calls), AGGREGATE_NAMES);
  for (const [name, call] of Object.entries(calls)) {
    const want = name === 'countif' ? 0 : null;
    assert.equal(one(`SELECT ${call} FROM nulls GROUP BY g`), want, name);
    assert.equal(one(`SELECT ${call} FROM nulls WHERE 0`), want, `${name} over no rows`);
  }
});

test('newest and oldest pick by the keys in order, a NULL key lowest; the _nonnull ones skip a NULL value; two groups keep their own state', () => {
  db.exec(`CREATE TABLE ev (g, v, k1, k2); INSERT INTO ev VALUES
    ('a', 'old', 1, 0), ('a', 'tie-low', 3, 1), ('a', 'tie-high', 3, 2), ('a', NULL, 4, 0), ('a', 'unkeyed', NULL, 9),
    ('b', 'b-new', 2, 0), ('b', 'b-old', 1, 5)`);
  const rows = db.prepare('SELECT g, newest(v, k1, k2) AS n, newest_nonnull(v, k1, k2) AS nn, oldest(v, k1) AS o, oldest_nonnull(v, k1, k2) AS onn, newest(v, k1) AS n1 FROM ev GROUP BY g ORDER BY g').all();
  assert.deepEqual(rows.map((r) => ({ ...r })), [
    { g: 'a', n: null, nn: 'tie-high', o: 'unkeyed', onn: 'unkeyed', n1: null },
    { g: 'b', n: 'b-new', nn: 'b-new', o: 'b-old', onn: 'b-old', n1: 'b-new' },
  ]);
  assert.equal(one("SELECT newest(v, k) FROM (SELECT 'num' AS v, 99 AS k UNION ALL SELECT 'text', 'a')"), 'text');
  assert.throws(() => one('SELECT newest(v) FROM ev'), /at least one key/);
});

// protects: a whole-number result stored REAL, whose text ('PR #259.0') no longer matches the id it builds
test('#269 whole-number results are INTEGER: their typeof() and their text cast', () => {
  const calls = {
    "safe_int('259')": '259',
    'safe_int(258.6)': '259',
    "regexp_contains('abc', 'b')": '1',
    "starts_with('abc', 'a')": '1',
    "ends_with('abc', 'x')": '0',
    'unix_millis(1.5)': '1500',
    'countif(x > 1) FROM (SELECT 1 AS x UNION ALL SELECT 2)': '1',
    'logical_or(x > 1) FROM (SELECT 1 AS x UNION ALL SELECT 2)': '1',
    'logical_and(x > 1) FROM (SELECT 1 AS x UNION ALL SELECT 2)': '0',
    'any_value(259)': '259',
    'newest(7, 1)': '7',
    'newest_nonnull(7, 1)': '7',
    'oldest(7, 1)': '7',
    'oldest_nonnull(7, 1)': '7',
    'approx_quantile(x, 2, 1) FROM (SELECT 7 AS x UNION ALL SELECT 9)': '7',
  };
  for (const [call, text] of Object.entries(calls)) {
    const [fn, from = ''] = call.split(' FROM ');
    assert.deepEqual({ ...db.prepare(`SELECT typeof(${fn}) AS type, CAST(${fn} AS TEXT) AS text ${from && `FROM ${from}`}`).get() }, { type: 'integer', text }, call);
  }
  assert.deepEqual({ ...db.prepare("SELECT typeof(newest(2.5, 1)) AS type, typeof(newest('a', 1)) AS text").get() }, { type: 'real', text: 'text' }, 'a pick keeps any other type');
});

test('percentile_cont interpolates as BigQuery documents; approx_quantile gives the documented quantiles', () => {
  db.exec('CREATE TABLE pc (x); INSERT INTO pc VALUES (0), (3), (NULL), (1), (2)');
  const pct = [0, 0.01, 0.5, 0.9, 1].map((p) => one('SELECT percentile_cont(x, ?) FROM pc', p));
  [0, 0.03, 1.5, 2.7, 3].forEach((want, i) => assert.ok(Math.abs(pct[i] - want) < 1e-9, `${pct[i]} for ${want}`));
  assert.equal(one('SELECT percentile_cont(x, 0.5) FROM (SELECT 1 AS x UNION ALL SELECT 2 UNION ALL SELECT 3 UNION ALL SELECT 4)'), 2.5);
  assert.throws(() => one('SELECT percentile_cont(x, 2) FROM pc'), /p must be in \[0, 1\]/);
  db.exec('CREATE TABLE aq (s, x); INSERT INTO aq VALUES (1, 1), (1, 1), (1, 1), (1, 4), (1, 5), (1, 6), (1, 7), (1, 8), (1, 9), (1, 10), (1, NULL)');
  db.exec('INSERT INTO aq VALUES (2, 1), (2, 2), (2, 3), (2, 4), (2, 5), (2, 6), (2, 7), (2, 8), (2, 9), (2, 10)');
  assert.deepEqual([0, 1, 2, 3].map((k) => one('SELECT approx_quantile(x, 2, ?) FROM aq WHERE s = 1', k)), [1, 5, 10, null]);
  assert.equal(one('SELECT approx_quantile(x, 100, 90) FROM aq WHERE s = 2'), 9);
  assert.throws(() => one('SELECT approx_quantile(x, 0, 0) FROM aq'), /buckets must be a positive integer/);
});
