import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const VIEWS = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'quality', 'views');
const KEYWORDS = new Set(['left', 'right', 'inner', 'outer', 'full', 'cross', 'join', 'on', 'using', 'where', 'group', 'order', 'limit', 'union', 'window', 'qualify', 'having', 'unnest', 'with', 'select', 'as']);
const AGGREGATE = /\b(SUM|AVG|MIN|MAX|COUNT|COUNTIF|ANY_VALUE|ARRAY_AGG|LOGICAL_OR|LOGICAL_AND|APPROX_QUANTILES)\s*\(\s*(?:DISTINCT\s+)?(\w+)\s*[),]/gi;

/** Each top-level CTE body, and the query after the last one. @param {string} text */
function scopes(text) {
  const out = [];
  let from = 0;
  for (const m of text.matchAll(/(?:\bWITH|,)\s*\w+\s+AS\s*\(/gi)) {
    if (m.index < from) continue;
    const open = m.index + m[0].length;
    let depth = 1;
    let i = open;
    for (; i < text.length && depth > 0; i += 1) depth += text[i] === '(' ? 1 : text[i] === ')' ? -1 : 0;
    out.push(text.slice(open, i - 1));
    from = i;
  }
  out.push(text.slice(from));
  return out;
}

/** The bare names an aggregate reads that are also a table or alias its own scope selects from: BigQuery reads those as the row (a STRUCT), SQLite as the column. @param {string} sql */
function rowNamesAggregated(sql) {
  return scopes(sql.replace(/--[^\n]*/g, '')).flatMap((scope) => {
    const rows = new Set();
    for (const m of scope.matchAll(/\b(?:FROM|JOIN)\s+([`\w.{}-]+)(?:\s+(?:AS\s+)?(\w+))?/gi)) {
      rows.add(m[1].replace(/`/g, '').split('.').pop().toLowerCase());
      if (m[2] && !KEYWORDS.has(m[2].toLowerCase())) rows.add(m[2].toLowerCase());
    }
    return [...scope.matchAll(AGGREGATE)].filter((m) => rows.has(m[2].toLowerCase())).map((m) => `${m[1]}(${m[2]})`);
  });
}

// protects: an aggregate over a bare name that is also a CTE (#1409: SUM(unverified) failed every v_trains check on BigQuery).
test('no BigQuery view aggregates a name that is also a CTE or table alias of its query', () => {
  const found = fs.readdirSync(VIEWS).filter((f) => f.endsWith('.sql')).flatMap((f) => rowNamesAggregated(fs.readFileSync(path.join(VIEWS, f), 'utf8')).map((hit) => `${f}: ${hit}`));
  assert.deepEqual(found, []);
});

// protects: the check itself catching #1409's text, so an empty result above is not a blind regex.
test('the check reads #1409 text as an aggregate over the CTE row', () => {
  const old = 'WITH unverified AS (SELECT repo, pr, COUNT(*) AS unverified FROM t GROUP BY repo, pr)\nSELECT IFNULL(SUM(unverified), 0) AS findings_unknown FROM cars AS c LEFT JOIN unverified USING (repo, pr)';
  assert.deepEqual(rowNamesAggregated(old), ['SUM(unverified)']);
  assert.deepEqual(rowNamesAggregated(old.replace(/AS unverified FROM/, 'AS unverified_rounds FROM').replace('SUM(unverified)', 'SUM(unverified_rounds)')), []);
  assert.deepEqual(rowNamesAggregated('SELECT COUNT(c) FROM cars AS c'), ['COUNT(c)']);
});
