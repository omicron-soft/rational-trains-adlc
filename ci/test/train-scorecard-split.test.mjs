import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { systemRoot } from '../../lib/system-root.mjs';
import { body } from '../../quality/check-views/fixture.mjs';
import { SCORECARD_SCHEMA } from '../../quality/check-views/scorecard.mjs';

const VIEW = path.join(systemRoot(), 'quality', 'views', 'v_train_scorecard.sql');
const code = (sql) => body(sql).replace(/--[^\n]*/g, '');

/** Each CTE's text by name, and the statement's own SELECT after the last. @param {string} sql */
function partsOf(sql) {
  const heads = [...sql.matchAll(/^(?:WITH )?([a-z_]+) AS \($/gm)];
  const ctes = Object.fromEntries(heads.map((m, i) => [m[1], sql.slice(m.index + m[0].length, heads[i + 1]?.index ?? sql.length)]));
  const last = heads.at(-1)[1];
  const [own, final] = ctes[last].split(/^\)\nSELECT\b/m);
  return { ctes: { ...ctes, [last]: own }, final: `SELECT${final}` };
}

/** A SELECT list's items, split at its top-level commas. @param {string} list */
function itemsOf(list) {
  const items = [];
  let depth = 0;
  let quoted = false;
  let item = '';
  for (const ch of list) {
    if (ch === "'") quoted = !quoted;
    if (!quoted && ch === '(') depth += 1;
    if (!quoted && ch === ')') depth -= 1;
    if (!quoted && depth === 0 && ch === ',') {
      items.push(item.trim());
      item = '';
    } else item += ch;
  }
  return [...items, item.trim()].filter(Boolean);
}

const nameOf = (item) => /\bAS ([a-z0-9_]+)$/.exec(item)?.[1] ?? /^[a-z]+\.([a-z0-9_]+)$/.exec(item)?.[1] ?? item;

/** The view's columns in order, read off its `figures` and its own SELECT. @param {string} sql */
function columnsOf(sql) {
  const { ctes, final } = partsOf(code(sql));
  const figures = itemsOf(/^\s*SELECT\b([\s\S]*?)\n {2}FROM /.exec(ctes.figures)[1]).map(nameOf);
  return itemsOf(/^SELECT\b([\s\S]*?)\nFROM /.exec(final)[1]).flatMap((item) => (item === 'f.* EXCEPT (repo)' ? figures.filter((c) => c !== 'repo') : [nameOf(item)]));
}

/** How many times BigQuery expands `source` in the view: a CTE is expanded again at every read. @param {string} sql @param {string} source */
function expansionsOf(sql, source) {
  const { ctes, final } = partsOf(code(sql));
  /** @type {Record<string, number>} */
  const memo = {};
  const count = (/** @type {string} */ text) => {
    let n = text.split(`\`{{project}}.{{dataset}}.${source}\``).length - 1;
    for (const cte of Object.keys(ctes)) {
      const reads = (text.match(new RegExp(`\\b(?:FROM|JOIN) ${cte}\\b`, 'g')) ?? []).length;
      if (reads) n += reads * (memo[cte] ??= count(ctes[cte]));
    }
    return n;
  };
  return count(final);
}

// protects: a column of v_train_scorecard lost, renamed or moved on BigQuery by its rewrite (#2179)
test('[2179-20cbce] the BigQuery view returns every column it had before #2179, by name and in order', () => {
  assert.deepEqual(columnsOf(fs.readFileSync(VIEW, 'utf8')), SCORECARD_SCHEMA.map(([name]) => name));
});

// protects: v_train_scorecard read again per window, which BigQuery refused to plan (#2179)
test('v_train_scorecard expands v_trains once: every window of a train is one join of it', () => {
  const view = fs.readFileSync(VIEW, 'utf8');
  assert.equal(expansionsOf(view, 'v_trains'), 1);
  assert.ok(expansionsOf(view, 'test_runs_cars') <= 4, `test_runs_cars expanded ${expansionsOf(view, 'test_runs_cars')} times`);
});

// protects: the two readers above passing a view they misread, the count stuck at 1 or a column list read short
test('the readers count a CTE at each read, through the CTEs that read it, and list the columns as the view returns them', () => {
  const sql = [
    'CREATE OR REPLACE VIEW `{{project}}.{{dataset}}.x` AS',
    'WITH a AS (',
    '  SELECT * FROM `{{project}}.{{dataset}}.v_trains`',
    '),',
    'b AS (',
    '  SELECT * FROM a JOIN a AS a2 USING (k)',
    '),',
    'figures AS (',
    '  SELECT',
    "    b.k,",
    "    IF(b.x, 'a, b', NULL) AS two,",
    '    b.repo',
    '  FROM b',
    ')',
    'SELECT',
    '  f.* EXCEPT (repo),',
    '  f.k > 1 AS k_worse,',
    '  f.repo',
    'FROM figures AS f',
    'JOIN b USING (k)',
  ].join('\n');
  assert.equal(expansionsOf(sql, 'v_trains'), 4);
  assert.deepEqual(columnsOf(sql), ['k', 'two', 'k_worse', 'repo']);
});
