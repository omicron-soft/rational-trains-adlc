import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { askFirst, bind, dryRunAll, dryRunQueries, dryRunViews, NOT_BIGQUERY, QUERIES } from '../../quality/check-views/queries.mjs';
import { dryRun } from '../../quality/bigquery.mjs';
import { pinZone } from '../../quality/check-views/fixture.mjs';
import { PENDING_COLUMNS } from '../../quality/check-views/unchanged.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const TABLES = fs.readdirSync(path.join(ROOT, 'quality/schema')).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5));
const VIEWS = pinZone(Object.fromEntries(fs.readdirSync(path.join(ROOT, 'quality/views')).filter((f) => f.endsWith('.sql')).map((f) => [f.slice(0, -4), fs.readFileSync(path.join(ROOT, 'quality/views', f), 'utf8')])));
const bigQuery = (code, message) => new Error(`{ "error": { "code": ${code}, "message": "${message}", "errors": [ { "reason": "invalidQuery" } ] } }`);

function ctx(plan, sql = VIEWS) {
  const all = new Set([...TABLES, ...Object.keys(sql)]);
  const lines = [];
  const have = new Map(PENDING_COLUMNS.flatMap((e) => [...e.columns, ...e.views]).map((n) => [n, all]));
  const said = (mark) => (line) => lines.push(`${mark}${line}`);
  return { lines, sql, tables: TABLES, haveRepo: all, have, keyed: [], plan, say: (ok, line) => lines.push(`${ok ? 'OK' : 'FAIL'}  ${line}`), hold: said('HOLD  '), note: said('') };
}

const CODE = /\.(m?js)$/;
/** @param {string} root @param {string} [dir] @returns {string[]} */
function modules(root, dir = '') {
  return fs.readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap((e) => {
    const rel = path.posix.join(dir, e.name);
    if (e.isDirectory()) return ['node_modules', '.git', 'test'].includes(e.name) ? [] : modules(root, rel);
    return CODE.test(e.name) && !/\.test\./.test(e.name) ? [rel] : [];
  });
}

const specs = (list) => list.split(',').map((s) => s.trim()).filter(Boolean).map((s) => s.split(/\s+as\s+/));
const from = (file, spec) => path.posix.normalize(path.posix.join(path.posix.dirname(file), spec));

function exportsOf(file, text) {
  const own = [...text.matchAll(/export\s+(?:async\s+)?(?:function\s*\*?|const|let|var)\s*(\w+Sql)\b/g)].map((m) => [file, m[1], m[1]]);
  const imported = new Map([...text.matchAll(/import\s*\{([^}]*)\}\s*from\s*['"]([^'"]+)['"]/g)].flatMap((m) => specs(m[1]).map(([name, local = name]) => [local, [from(file, m[2]), name]])));
  const again = [...text.matchAll(/export\s*\{([^}]*)\}\s*(?:from\s*['"]([^'"]+)['"])?/g)].flatMap((m) =>
    specs(m[1])
      .filter(([name, as = name]) => as.endsWith('Sql'))
      .map(([name, as = name]) => [...(m[2] ? [from(file, m[2]), name] : (imported.get(name) ?? [file, name])), as]),
  );
  return [...own, ...again];
}

/** The exports neither registered nor exempt; a re-export is its origin's. */
function unregistered(root, { queries = QUERIES, exempt = NOT_BIGQUERY } = {}) {
  const covered = (file, name) => queries.some((q) => q.file === file && q.name === name) || exempt.some((n) => file === n.file || (n.file.endsWith('/') && file.startsWith(n.file)));
  return modules(root).flatMap((file) => exportsOf(file, fs.readFileSync(path.join(root, file), 'utf8')).filter(([origin, name]) => !covered(origin, name)).map(([origin, name, as]) => `${file} ${as}${origin === file && name === as ? '' : ` (${origin} ${name})`}`));
}

// protects: #1480 a module's exported query that only the close-out's BigQuery run would ever see
test('every exported …Sql builder of the system is registered for the dry run or named in NOT_BIGQUERY with its reason', () => {
  assert.deepEqual(unregistered(ROOT), []);
  assert.ok(NOT_BIGQUERY.every((n) => n.why.length > 20));
});

// protects: #1480 the registry check passing because it cannot see one of the four shapes an export takes
test('the check finds a function declaration, an exported arrow or function expression and a re-export, and passes one registered', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'queries-1480-'));
  const put = (file, text) => {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
  };
  put('a.mjs', 'export function oneSql() {}\nexport async function twoSql() {}\n');
  put('b.mjs', "export const threeSql = () => '';\nexport const fourSql = function () {};\n");
  put('c.mjs', "import { oneSql as first } from './a.mjs';\nconst fiveSql = () => '';\nexport { fiveSql, first as sixSql };\nexport { twoSql as sevenSql } from './a.mjs';\n");
  put('test/d.mjs', 'export function testSql() {}\n');
  put('e.test.mjs', 'export function testSql() {}\n');
  assert.deepEqual(unregistered(root, { queries: [], exempt: [] }), ['a.mjs oneSql', 'a.mjs twoSql', 'b.mjs threeSql', 'b.mjs fourSql', 'c.mjs fiveSql', 'c.mjs sixSql (a.mjs oneSql)', 'c.mjs sevenSql (a.mjs twoSql)']);
  const queries = [{ file: 'a.mjs', name: 'oneSql' }, { file: 'a.mjs', name: 'twoSql' }];
  assert.deepEqual(unregistered(root, { queries, exempt: [{ file: 'b.mjs' }, { file: 'c.mjs' }] }), []);
  fs.rmSync(root, { recursive: true, force: true });
});

// protects: #1480 a registry entry that names a builder its file does not export, or one whose sample arguments build nothing
test('--dry-run-only lists every registered query as dry-run: each builds BigQuery text offline from its own file', async () => {
  const texts = [];
  const c = ctx(async (sql) => void texts.push(typeof sql === 'string' ? sql : sql.bigquery));
  const { planned, total } = await dryRunQueries(QUERIES, c);
  assert.deepEqual(c.lines.filter((l) => !l.startsWith('OK')), []);
  assert.deepEqual([planned, total], [QUERIES.length, QUERIES.length]);
  for (const q of QUERIES) assert.ok(c.lines.some((l) => l.startsWith(`OK  ${q.file} ${q.name}`)), `${q.file} ${q.name}`);
  assert.ok(texts.every((t) => /\bSELECT\b/i.test(t) && !/@[a-z]\w*/i.test(t.replace(/'[^']*'/g, ''))), 'no parameter left unbound');
  assert.deepEqual(bind({ bigquery: 'x IN UNNEST(SPLIT(@files, ","))', sqlite: "x IN (SELECT value FROM json_each('[' || @files || ']'))", bools: ['b'] }, { files: 'a.json' }), {
    bigquery: 'x IN UNNEST(SPLIT(\'a.json\', ","))',
    sqlite: "x IN (SELECT value FROM json_each('[' || 'a.json' || ']'))",
    bools: ['b'],
  });
});

// protects: #1480 a query reading a view this car changes failing on the deployed view, or a failure the files' chain repeats passing
test("a query that fails as deployed and reads a view file is planned over the files' chain, which decides", async () => {
  const query = { file: 'q.mjs', name: 'readsSql', sql: async () => 'SELECT new_column FROM `{{project}}.{{dataset}}.v_trains`' };
  const deployedOnly = ctx(async (sql) => {
    if (!sql.includes('fresh AS')) throw bigQuery(400, 'Unrecognized name: new_column at [1:8]');
  });
  assert.deepEqual(await dryRunQueries([query], deployedOnly), { planned: 1, total: 1 });
  assert.deepEqual(deployedOnly.lines, ["OK  q.mjs readsSql: dry run over the files of the views it reads"]);
  const both = ctx(async () => {
    throw bigQuery(400, 'Unrecognized name: new_column at [1:8]');
  });
  assert.deepEqual(await dryRunQueries([query], both), { planned: 0, total: 1 });
  assert.deepEqual(both.lines, ['FAIL  q.mjs readsSql: Unrecognized name: new_column at [1:8]']);
});

// protects: #1480 S1 a query that reads a view this car changes passing on the deployed view the car's file breaks
test('with --for, a query that reads a changed view is planned over the changed view files, never over the deployed view', async () => {
  const query = { file: 'q.mjs', name: 'readsSql', sql: async () => 'SELECT findings_unknown FROM `{{project}}.{{dataset}}.v_trains`' };
  const c = ctx(async (sql) => {
    if (String(sql).includes('fresh AS')) throw bigQuery(400, 'Unrecognized name: findings_unknown at [1:8]');
  });
  assert.deepEqual(await dryRunQueries([query], { ...c, changed: new Set(['v_trains']) }), { planned: 0, total: 1 });
  assert.deepEqual(c.lines, ['FAIL  q.mjs readsSql: Unrecognized name: findings_unknown at [1:8]']);
  const other = ctx(async () => {});
  await dryRunQueries([query], { ...other, changed: new Set(['v_cars']) });
  assert.deepEqual(other.lines, ['OK  q.mjs readsSql: dry run']);
});

// protects: #1480 no answer from BigQuery read as a FAIL or a pass; a builder that throws or builds nothing passing
test('no answer from BigQuery holds; a missing table waits; a builder that throws or builds nothing fails', async () => {
  const c = ctx(async (sql) => {
    if (String(sql).includes('t1')) throw new Error('fetch failed');
    if (String(sql).includes('t2')) throw bigQuery(404, 'Not found: Table example-project:example_dataset.train_inputs was not found in location EU');
    throw bigQuery(403, 'Access Denied: User does not have bigquery.jobs.create permission');
  });
  const entries = [
    { file: 'h.mjs', name: 'aSql', sql: async () => 'SELECT 1 AS t1' },
    { file: 'h.mjs', name: 'bSql', sql: async () => ['SELECT 2 AS t2', 'SELECT 3 AS t3'] },
    { file: 'h.mjs', name: 'cSql', sql: async () => { throw new Error('no train'); } },
    { file: 'h.mjs', name: 'dSql', sql: async () => null },
  ];
  assert.deepEqual(await dryRunQueries(entries, c), { planned: 0, total: 4 });
  assert.deepEqual(c.lines, [
    'HOLD  h.mjs aSql: BigQuery gave no answer about the SQL: fetch failed',
    'WAIT  h.mjs bSql [1/2]: its table train_inputs is not created yet (the activation\'s machine step after the release (journal-install.mjs --tables, then --views) makes it): not checked',
    'HOLD  h.mjs bSql [2/2]: BigQuery gave no answer about the SQL: { "error": { "code": 403, "message": "Access Denied: User does not have bigquery.jobs.create permission", "errors": [ { "reason": "invalidQuery" } ] } }',
    'FAIL  h.mjs cSql: its builder threw: no train',
    'FAIL  h.mjs dSql: built no SQL',
  ]);
});

// protects: #1480 the full dry run's fallback over the files' chain for a view whose dependency is not made yet
test("a view reading one not made yet is planned over the files' chain; a removed view file is said, never planned", async () => {
  const sql = { ...VIEWS, v_new: 'CREATE OR REPLACE VIEW `{{project}}.{{dataset}}.v_new` AS\nSELECT 1 AS x', v_reads: 'CREATE OR REPLACE VIEW `{{project}}.{{dataset}}.v_reads` AS\nSELECT x FROM `{{project}}.{{dataset}}.v_new`' };
  const c = ctx(async (text) => {
    if (!text.includes('fresh AS')) throw bigQuery(404, 'Not found: Table example-project:example_dataset.v_new was not found in location EU');
  }, sql);
  await dryRunViews(['v_reads', 'v_gone'], null, c);
  assert.deepEqual(c.lines, ["OK  v_reads: dry run over the files' chain (v_new is not made yet: the activation's machine step after the release (journal-install.mjs --tables, then --views) makes it)", 'NOTE  v_gone: its file is gone: nothing to plan']);
  const all = ctx(async () => {});
  assert.deepEqual(await dryRunAll(null, all), { planned: QUERIES.length, total: QUERIES.length });
  assert.equal(all.lines.filter((l) => / dry run$/.test(l) && !l.includes('.mjs ')).length, Object.keys(VIEWS).length, 'every view, as deployed');
});

// protects: #1554 a correct car whose changed view reads a column its other changed view file adds, held as failed
test("a view that fails as deployed and reads another view file is planned over the files' chain, which decides", async () => {
  const sql = { ...VIEWS, v_one: 'CREATE OR REPLACE VIEW `{{project}}.{{dataset}}.v_one` AS\nSELECT 1 AS y', v_two: 'CREATE OR REPLACE VIEW `{{project}}.{{dataset}}.v_two` AS\nSELECT y FROM `{{project}}.{{dataset}}.v_one`' };
  const deployedOnly = ctx(async (text) => {
    if (!text.includes('fresh AS')) throw bigQuery(400, 'Unrecognized name: y at [2:8]');
  }, sql);
  await dryRunViews(['v_two'], null, deployedOnly);
  assert.deepEqual(deployedOnly.lines, ["OK  v_two: dry run over the files' chain (it reads the files of v_one)"]);
  const broken = ctx(async () => {
    throw bigQuery(400, 'Unrecognized name: y at [2:8]');
  }, sql);
  await dryRunViews(['v_two', 'v_one'], null, broken);
  assert.deepEqual(broken.lines, ['FAIL  v_two: Unrecognized name: y at [2:8]', 'FAIL  v_one: Unrecognized name: y at [2:8]']);
});

// protects: [1810-f6b3d5] a view file whose CREATE names another view passing as OK once the files' chain decides
test("[1810-f6b3d5] over the files' chain too, a view file that creates another view fails, naming it", async () => {
  const sql = { ...VIEWS, v_one: 'CREATE OR REPLACE VIEW `{{project}}.{{dataset}}.v_one` AS\nSELECT 1 AS y', v_two: 'CREATE OR REPLACE VIEW `{{project}}.{{dataset}}.v_other` AS\nSELECT y FROM `{{project}}.{{dataset}}.v_one`' };
  const c = ctx(async (text) => {
    if (!text.includes('fresh AS')) throw bigQuery(400, 'Unrecognized name: y at [2:8]');
  }, sql);
  await dryRunViews(['v_two'], null, c);
  assert.deepEqual(c.lines, ["FAIL  v_two: dry run over the files' chain (it reads the files of v_one) (the file creates v_other)"]);
});

// protects: #1480 a run that could not reach BigQuery at all ending as a stack trace and exit 1, read as a FAIL
test('askFirst holds the whole run, exit 2, when BigQuery cannot be asked before any check', async () => {
  const lines = [];
  const code = await askFirst(async () => {
    throw new Error('gcloud gave no access token for the active account');
  }, { log: (l) => lines.push(l), exit: (n) => n });
  assert.equal(code, 2);
  assert.deepEqual(lines, ['HOLD  BigQuery could not be asked (gcloud gave no access token for the active account): nothing was checked\n\n1 check(s) could not ask BigQuery']);
  assert.equal(await askFirst(async () => 'token'), 'token');
});

/** A stand-in BigQuery: no answer before try `answersOn`, then `answer`. @param {number} answersOn @param {() => Response | Promise<Response>} [answer] */
function slowBigQuery(answersOn, answer = () => new Response('{}')) {
  const tries = [];
  const fetchImpl = async (_url, init) => {
    tries.push(1);
    if (tries.length >= answersOn) return answer();
    return new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason)));
  };
  return { tries, plan: (sql) => dryRun(sql, { token: 't', fetchImpl, project: 'p', timeoutMs: 30 }) };
}

// protects: #1572 a slow but answering dry run holding the release queue; one that never answers passing unchecked
test('a dry run answered after its first deadline passes on the retry; one never answered holds and says so; a 4xx is asked once', async () => {
  const trains = QUERIES.filter((q) => q.name === 'trainsSql');
  const slow = slowBigQuery(2);
  const late = ctx(async (sql) => {
    slow.tries.length = 0;
    await slow.plan(sql);
  });
  await dryRunQueries(trains, late);
  assert.deepEqual(late.lines, ['OK  quality/railgun-report.mjs trainsSql [1/2]: dry run', 'OK  quality/railgun-report.mjs trainsSql [2/2]: dry run']);
  const never = slowBigQuery(Infinity);
  const silent = ctx(never.plan);
  await dryRunQueries(trains, silent);
  assert.deepEqual(silent.lines, [1, 2].map((i) => `HOLD  quality/railgun-report.mjs trainsSql [${i}/2]: BigQuery gave no answer about the SQL: no answer within 0.03 s, asked twice`));
  assert.equal(never.tries.length, 4);
  const refused = slowBigQuery(1, () => new Response('{"error": {"code": 400}}', { status: 400 }));
  await assert.rejects(refused.plan('SELECT 1'), /"code": 400/);
  const offline = slowBigQuery(1, () => Promise.reject(new TypeError('fetch failed')));
  await assert.rejects(offline.plan('SELECT 1'), /^Error: BigQuery not reached: fetch failed$/);
  assert.deepEqual([refused.tries.length, offline.tries.length], [1, 1]);
});
