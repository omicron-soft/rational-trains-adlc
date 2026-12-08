import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { readMoments } from '../../quality/policy-moments.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
// GoogleSQL's reserved keywords: a column of one of these names is read only as `name`.
const RESERVED = new Set('all and any array as asc assert_rows_modified at between by case cast collate contains create cross cube current default define desc distinct else end enum escape except exclude exists extract false fetch following for from full group grouping groups hash having if ignore in inner intersect interval into is join lateral left like limit lookup merge natural new no not null nulls of on or order outer over partition preceding proto qualify range recursive respect right rollup rows select set some struct tablesample then to treat true unbounded union unnest using when where window with within'.split(' '));
// The keyword's own use beside a column of its name: AT only in AT TIME ZONE.
const AS_KEYWORD = Object.freeze({ at: /^\s+TIME\s+ZONE\b/i });

const reservedColumns = () =>
  fs.readdirSync(path.join(ROOT, 'quality/schema')).filter((f) => f.endsWith('.json')).flatMap((f) => JSON.parse(fs.readFileSync(path.join(ROOT, 'quality/schema', f), 'utf8')).map((c) => c.name.toLowerCase())).filter((n) => RESERVED.has(n));

/** The SQL with its comments, strings and quoted names blanked. @param {string} sql */
const bare = (sql) => sql.replace(/--.*$/gm, '').replace(/'(?:[^'\\]|\\.)*'/g, "''").replace(/`[^`]*`/g, '``');

/** @param {string} sql @param {string} name */
const bareUses = (sql, name) => {
  const text = bare(sql);
  return [...text.matchAll(new RegExp(`(?<![\\w.])${name}(?!\\w)`, 'gi'))].filter((m) => !AS_KEYWORD[name]?.test(text.slice(m.index + name.length))).map((m) => text.slice(0, m.index).split('\n').length);
};

// protects: a column named as a reserved keyword (policy_moments.at) read bare, which BigQuery's dry run refuses ("Unexpected keyword AT") and SQLite takes
test('every column named as a GoogleSQL reserved keyword is read quoted, in every BigQuery view and in readMoments', async () => {
  const columns = [...new Set(reservedColumns())];
  assert.deepEqual(columns.filter((c) => !(c in AS_KEYWORD)), [], 'a reserved column name with no rule for its keyword use here');
  const dir = path.join(ROOT, 'quality/views');
  const hits = fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).flatMap((f) => columns.flatMap((c) => bareUses(fs.readFileSync(path.join(dir, f), 'utf8'), c).map((line) => `${f}:${line} ${c}`)));
  assert.deepEqual(hits, []);
  assert.deepEqual(bareUses('SELECT moment, at FROM t WHERE x AT TIME ZONE "UTC"', 'at'), [1], 'the check finds a bare at and passes AT TIME ZONE');

  const asked = [];
  await readMoments({ token: 't', queryImpl: async (/** @type {string} */ sql) => (asked.push(sql), []) });
  assert.deepEqual(columns.flatMap((c) => bareUses(asked[0], c)), [], asked[0]);
});
