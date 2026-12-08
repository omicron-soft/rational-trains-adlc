import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { CAR_IDENTITY_WANT, carIdentitySelect, checkCarIdentity, FINDINGS_WANT } from '../../quality/check-views/car-identity.mjs';
import { body } from '../../quality/check-views/fixture.mjs';
import { scorecardSql, SCORECARD_TYPES } from '../../quality/check-views/scorecard.mjs';
import { addedOf, compareView, IDENTITY_COLUMNS, PENDING_COLUMNS, unchangedSql } from '../../quality/check-views/unchanged.mjs';
import { journalTables } from '../../quality/sqlite-schema.mjs';

const VIEWS_DIR = path.join(import.meta.dirname, '..', '..', 'quality', 'views');
const sql = Object.fromEntries(fs.readdirSync(VIEWS_DIR).filter((f) => f.endsWith('.sql')).map((f) => [f.slice(0, -'.sql'.length), fs.readFileSync(path.join(VIEWS_DIR, f), 'utf8')]));
const tables = journalTables();
const haveRepo = new Set([...tables, ...Object.keys(sql)]);
const ASKED = [...new Set([...PENDING_COLUMNS.flatMap((e) => [...e.columns, ...e.views]), ...IDENTITY_COLUMNS])];
/** Deployed metadata as pendingColumnsSql reads it: every asked column on each of `names`. @param {string[]} names */
const haveOn = (names) => new Map(ASKED.map((c) => [c, new Set(names)]));
const EMPTY_IDENTITY = /_car_identity AS \(\nSELECT CAST\(NULL AS STRING\) AS repo, CAST\(NULL AS INT64\) AS pr, CAST\(NULL AS INT64\) AS car_issue, CAST\(NULL AS INT64\) AS train_issue LIMIT 0\n\)/;
const removed = (/** @type {string} */ text) => [...text.matchAll(/JSON_REMOVE\([^\n]*?\)\) AS j/g)].map((m) => m[0]);
const comparesIdentity = (/** @type {string} */ text) => removed(text).every((r) => IDENTITY_COLUMNS.every((c) => !r.includes(`'$.${c}'`)));
const preIdentity = Object.fromEntries(Object.entries(sql).filter(([v]) => v !== 'car_identity'));

// protects: every scorecard fixture check failing on syntax at the policy column `at`, a word GoogleSQL reserves
test('[2063-a1a0ed] the scorecard fixture SQL backquotes every alias its rows and empty tables write, `at` included', () => {
  const text = scorecardSql(sql.v_train_scorecard);
  const written = [...text.matchAll(/STRUCT\(.*\)(?=,?$)/gm), ...text.matchAll(/SELECT CAST\(NULL AS [^\n]*? LIMIT 0/g)].map((m) => m[0]);
  assert.ok(written.length > 10, `the fixture writes its rows: ${written.length}`);
  for (const part of written) assert.doesNotMatch(part, / AS [A-Za-z_]\w*(?=, |\)$| LIMIT 0$)/, part);
  assert.ok(text.includes('AS `at`'), 'the policy moment column');
  const keys = new Set(Object.values(SCORECARD_TYPES).flatMap((t) => [...Object.keys(t), 'repo']));
  assert.deepEqual([...keys].filter((k) => !text.includes(`AS \`${k}\``)), []);
});

// protects: --unchanged failing car_identity and every view over it once deployed, or comparing a pre-identity side with the files' identity
test('[2063-2763f2] --unchanged keeps the identity on both sides when both carry it and compares its columns; against a side without it, the files read none', () => {
  const deployed = unchangedSql('findings_latest', sql, { tables, haveRepo, have: haveOn(['findings_latest', 'car_identity']), added: addedOf('findings_latest', haveOn(['findings_latest', 'car_identity'])) });
  assert.doesNotMatch(deployed, EMPTY_IDENTITY);
  assert.ok(deployed.includes('f_cars_latest'), 'the files read their own identity, as the deployed view reads its');
  assert.ok(comparesIdentity(deployed), removed(deployed).join(' | '));

  const before = haveOn(['findings_latest']);
  const old = unchangedSql('findings_latest', sql, { tables, haveRepo, have: before, added: addedOf('findings_latest', before) });
  assert.match(old, EMPTY_IDENTITY, 'deployed metadata with no car_identity: the files read none');
  assert.ok(!old.includes('f_cars_latest'));
  assert.ok(!unchangedSql('findings_latest', sql, { tables, haveRepo }).includes('f_cars_latest'), 'no metadata at all: none');

  const asked = addedOf('findings_latest', before, { against: true });
  const both = unchangedSql('findings_latest', sql, { tables, haveRepo, have: before, against: { ...sql }, added: asked });
  assert.doesNotMatch(both, EMPTY_IDENTITY);
  assert.ok(both.includes('f_cars_latest') && both.includes('o_cars_latest'), 'two directories with the identity: each reads its own');
  assert.ok(comparesIdentity(both), 'their shared identity columns are compared');
  assert.ok(removed(both).every((r) => r.includes("'$.set_feature_flag'")), 'the other pending columns stay out');

  assert.ok(!IDENTITY_COLUMNS.some((c) => body(sql.test_runs_cars).split(/\W+/).includes(c)), 'test_runs_cars takes them through t.* alone');
  const wildcard = unchangedSql('test_runs_cars', sql, { tables, haveRepo, have: before, against: { ...sql }, added: addedOf('test_runs_cars', before, { against: true }) });
  assert.ok(comparesIdentity(wildcard), 'a column a view carries through SELECT * is compared too');

  const pre = unchangedSql('findings_latest', sql, { tables, haveRepo, have: before, against: preIdentity, added: asked });
  assert.match(pre, EMPTY_IDENTITY, 'against a directory before the identity, the files read none');
  assert.ok(!pre.includes('f_cars_latest'));
  assert.ok(removed(pre).every((r) => IDENTITY_COLUMNS.every((c) => r.includes(`'$.${c}'`))), 'and its columns are the files\' own');
});

// protects: the fingerprint and shallow fallbacks emptying a deployed identity the single query keeps
test('[2063-2763f2] both compareView fallbacks follow the same identity rule as the single query', async () => {
  const complex = new Error('query is too complex');
  const over = async (/** @type {Record<string, any>} */ o) => {
    /** @type {string[]} */
    const asked = [];
    let n = 0;
    const result = await compareView('findings_latest', sql, { tables, haveRepo, other: 'x', ...o, run: async (q) => (asked.push(q), ++n <= o.fail ? Promise.reject(complex) : [{ n: '3', h: '1' }]) });
    return { result, asked };
  };
  const have = haveOn(['findings_latest', 'car_identity']);
  const split = await over({ have, added: addedOf('findings_latest', have), fail: 1 });
  assert.equal(split.result.ok, true);
  assert.ok(split.asked[1].includes('f_cars_latest') && comparesIdentity(split.asked[1]), split.asked[1]);
  const deep = await over({ have, added: addedOf('findings_latest', have), fail: 2 });
  assert.match(deep.result.line, /compared on its own/);
  assert.doesNotMatch(deep.asked[2], EMPTY_IDENTITY);

  const before = haveOn(['findings_latest']);
  const asked = addedOf('findings_latest', before, { against: true });
  const against = await over({ have: before, against: { ...sql }, added: asked, fail: 1 });
  assert.ok(against.asked[1].includes('f_cars_latest') && against.asked[2].includes('o_cars_latest'), 'each directory keeps its identity');
  assert.ok(comparesIdentity(against.asked[2]));
  assert.doesNotMatch(against.result.line, /car_issue|train_issue/, 'no identity column said to be new');
  const pre = await over({ have: before, against: preIdentity, added: asked, fail: 1 });
  assert.match(pre.asked[1], EMPTY_IDENTITY);
  assert.match(pre.result.line, /new in the files, not compared: .*car_issue, train_issue/);
});

const VIEWS = /** @type {(keyof typeof CAR_IDENTITY_WANT)[]} */ (Object.keys(CAR_IDENTITY_WANT));
/** The rows wanted of the n-th query: the views in their order, then the findings tool. @param {number} n @param {(want: unknown[][]) => unknown[][]} bend */
const answer = (n, bend) => {
  const view = VIEWS[n];
  const [columns, want] = view ? [carIdentitySelect(view, 'fresh').replace(/^SELECT /, '').split(' FROM ')[0].split(', '), CAR_IDENTITY_WANT[view]] : [['finding_id', 'pr', 'round', 'car_issue', 'train_issue'], FINDINGS_WANT];
  return bend(/** @type {unknown[][]} */ (want)).map((r) => Object.fromEntries(columns.map((c, i) => [c, r[i] == null ? null : String(r[i])])));
};

// protects: a car identity check that says pass on wrong rows, or stops at the first view whose query fails
test('[2063-ac8575] checkCarIdentity passes the wanted rows, names a wrong row and a failed query, and checks every view and the findings tool', async () => {
  const run = async (/** @type {(n: number) => Promise<Record<string, any>[]>} */ send) => {
    /** @type {[boolean, string][]} */
    const said = [];
    let n = 0;
    await checkCarIdentity({ sql, run: () => send(n++), say: (ok, line) => said.push([ok, line]) });
    return said;
  };
  const right = await run(async (n) => answer(n, (w) => w));
  assert.equal(right.length, Object.keys(CAR_IDENTITY_WANT).length + 1);
  assert.deepEqual(right.filter(([ok]) => !ok), []);
  assert.match(right.at(-1)?.[1] ?? '', /^the findings tool on fixtures, by round \(#1996\): a car's finding/);

  const wrong = await run(async (n) => answer(n, (w) => w.slice(1)));
  assert.ok(wrong.every(([ok, line]) => !ok && / got .*, want /.test(line)), JSON.stringify(wrong[0]));

  const failed = await run(async () => Promise.reject(new Error('Access Denied')));
  assert.equal(failed.length, right.length);
  assert.ok(failed.every(([ok, line]) => !ok && line.endsWith(': Access Denied')));
});
