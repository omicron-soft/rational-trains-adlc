import '../../lib/test-names.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { BIGQUERY_READS, QUERIES } from '../../quality/check-views/queries.mjs';
import { twins } from '../../quality/sqlite-views.mjs';

const CTE = /\bWITH\s+(?:RECURSIVE\s+)?[A-Za-z_]\w*\s+AS\s*\(/i;
const PASSES = "prepared on SQLite 3.54.1 (Node 24.22.3 and 26.13.1) by the sqlite-node job's sqlite-views.mjs --check";

/** `{ "<file> <name>": why }`: the reads whose CTE over a view SQLite 3.54.1 still takes, each by name. */
const CTE_OVER_VIEW = Object.freeze({
  'quality/history.mjs lanesSql': PASSES,
  'quality/journal-check.mjs prRowsSql': PASSES,
  'quality/journal-check.mjs gateSql': PASSES,
  'quality/journal-check.mjs ledgerSql': PASSES,
  'quality/journal-check.mjs testParitySql': PASSES,
  'quality/journal-check.mjs reviewParitySql': PASSES,
});

/** @param {unknown} out @returns {string[]} */
const sqliteTexts = (out) => (out == null ? [] : typeof out === 'string' ? [out] : typeof out === 'object' && 'sqlite' in out ? [String(out.sqlite)] : Object.values(out).flatMap(sqliteTexts));

const views = () => twins().map((t) => t.name);

/** @param {string} text @param {readonly string[]} names */
const viewsIn = (text, names) => names.filter((n) => new RegExp(`\\b${n}\\b`).test(text));

// protects: a reader's own CTE over a view, which SQLite 3.54 refuses past a view's cursors (#664, #2111)
test("[2111-1d10a6] no registered read's SQLite form reads a CTE over a view, but the named list, each with its reason", async () => {
  const names = views();
  const found = [];
  for (const q of QUERIES) {
    const key = `${q.file} ${q.name}`;
    if (Object.hasOwn(BIGQUERY_READS, key)) continue;
    for (const text of sqliteTexts(await q.sql({}))) if (CTE.test(text) && viewsIn(text, names).length) found.push(key);
  }
  assert.deepEqual([...new Set(found)].filter((k) => !Object.hasOwn(CTE_OVER_VIEW, k)), [], `a new read with a CTE over a view: split it, or name it in CTE_OVER_VIEW once it passes on SQLite 3.54.1 (${PASSES})`);
  assert.deepEqual(Object.keys(CTE_OVER_VIEW).filter((k) => !found.includes(k)), [], 'a named read with no CTE over a view left: take it off the list');
  assert.ok(Object.values(CTE_OVER_VIEW).every((why) => why.length > 20));
});

// protects: the rule's own scan, which a CTE named in lower case or a view named in a longer word would pass or fail wrongly
test('[2111-1d10a6] the scan finds a CTE over a view in any case, and not a view name inside a longer word', () => {
  const names = ['v_cars', 'car_events_latest'];
  assert.ok(CTE.test('with q as (select 1) select * from q'));
  assert.deepEqual(viewsIn('WITH q AS (SELECT * FROM `v_cars`) SELECT * FROM q', names), ['v_cars']);
  assert.deepEqual(viewsIn('SELECT * FROM v_cars_extra JOIN my_car_events_latest_x', names), []);
  assert.ok(!CTE.test('SELECT * FROM v_cars'));
});
