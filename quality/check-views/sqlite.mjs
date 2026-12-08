// @ts-check
// A ':memory:' journal for a view's fixture case on SQLite: never the installation's store (journal-945.test.mjs).
import { openDatabase } from '../../lib/sqlite.mjs';
import { insertRows, query, readyJournal, stored } from '../sqlite-journal.mjs';
import { declaredType, REPEATED } from '../sqlite-schema.mjs';
import { ensureViews, twinsOf } from '../sqlite-views.mjs';

/** @typedef {import('node:sqlite').DatabaseSync} Database */
/** @typedef {import('../sqlite-schema.mjs').Field} Field */
/** @typedef {Record<string, any>} Row */

const FIELD_TYPE = Object.freeze({ TEXT: 'STRING', INTEGER: 'INT64', REAL: 'FLOAT64', NUMERIC: 'NUMERIC', BOOL: 'BOOL', TIMESTAMP: 'TIMESTAMP' });

/** @param {unknown} v */
const guessed = (v) => (typeof v === 'boolean' ? 'BOOL' : Array.isArray(v) ? REPEATED : Number.isInteger(v) ? 'INTEGER' : typeof v === 'number' ? 'REAL' : 'TEXT');

/** The view's name made a table of `rows`, typed as the twin's columns are, or as the values are where it has none. @param {Database} db @param {string} view @param {Row[]} rows */
function asTable(db, view, rows) {
  /** @type {Map<string, string | null>} */
  const declared = new Map();
  try {
    for (const c of db.prepare(`SELECT * FROM "${view}" LIMIT 0`).columns()) declared.set(c.name, c.type);
  } catch {
    // No twin yet, or one reading a view that has none: the values say the types.
  }
  const twin = twinsOf(db).find((t) => t.name === view);
  const names = [...new Set([...declared.keys(), ...rows.flatMap((r) => Object.keys(r))])];
  /** @param {string} name @returns {Field} */
  const field = (name) => {
    const type = declared.get(name) ?? (twin?.arrays.includes(name) ? REPEATED : twin?.bools.includes(name) ? 'BOOL' : guessed(rows.map((r) => r[name]).find((v) => v != null)));
    return type === REPEATED ? { name, type: 'STRING', mode: 'REPEATED' } : { name, type: /** @type {Record<string, string>} */ (FIELD_TYPE)[type] ?? 'STRING' };
  };
  const fields = names.map(field);
  db.exec(`DROP VIEW IF EXISTS "${view}"`);
  db.exec(`CREATE TABLE "${view}" (${fields.map((f) => `"${f.name}" ${declaredType(f)}`).join(', ')})`);
  const insert = db.prepare(`INSERT INTO "${view}" VALUES (${fields.map(() => '?').join(', ')})`);
  rows.forEach((row, i) => insert.run(...stored(view, fields, row, i)));
}

/**
 * The tables, the functions and the twins (`twins` in place of the system's); `rows` by table through the adapter's insert, `asRows` by view a table instead.
 * @param {{ rows?: Record<string, Row[]>, asRows?: Record<string, Row[]>, twins?: import('../sqlite-views.mjs').Twin[] }} [o]
 * @returns {{ query: (sql: string | { bigquery: string, sqlite: string, bools?: string[] }, params?: Record<string, unknown> | null) => Row[], close: () => void }}
 */
export function fixtureJournal({ rows = {}, asRows = {}, twins } = {}) {
  const db = readyJournal(openDatabase(':memory:'));
  if (twins) ensureViews(db, { all: twins });
  let n = 0;
  for (const [table, list] of Object.entries(rows)) insertRows(table, list, { idOf: () => String((n += 1)), db });
  for (const [view, list] of Object.entries(asRows)) asTable(db, view, list);
  return { query: (sql, params = null) => query(sql, { params, db }), close: () => db.close() };
}
