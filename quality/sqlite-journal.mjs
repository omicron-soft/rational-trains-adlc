// @ts-check
// The SQLite store behind journal.mjs, its only importer (journal-945.test.mjs): rows go in as BigQuery's insertAll
// takes them, all or none per call, and come out as its REST answer gives them.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { renderTemplate } from '../lib/config.mjs';
import { loadSqlite, openDatabase } from '../lib/sqlite.mjs';
import { bqMs } from '../lib/time.mjs';
import { registerBigQueryFunctions } from './sqlite-functions.mjs';
import { ensureTables, journalFile, NOT_PULLED, pulledTables, REPEATED, tableSchema, TYPES } from './sqlite-schema.mjs';
import { cachedNamed, cachedText, ensureMaterialTables, ensureViews, noTwin, rebuildApart, rebuildMaterialised, staleTwins, twinsOf, twinTypes } from './sqlite-views.mjs';

/** @typedef {import('node:sqlite').DatabaseSync} Database */
/** @typedef {import('./sqlite-schema.mjs').Field} Field */
/** @typedef {Record<string, any>} Row */
/** @typedef {string | { bigquery: string, sqlite: string, bools?: string[] }} Sql */

export const DEDUPE_SECONDS = 60;

export class RowsInvalid extends Error {}

/** The `code` of a journal file the pull must not copy into: its own writer wrote it (#1444 L3). */
export const COPY_REFUSED = 'COPY_REFUSED';

/** #1474 */
export const INTO_COPY = 'INTO_COPY';

/** @param {string} message */
const copyRefused = (message) => Object.assign(new Error(message), { code: COPY_REFUSED });

const WRITTEN = 'written_here';
const PULLED = 'pulled_copy';

/** @param {Database} db @param {string} key @returns {string | null} */
const metaOf = (db, key) => {
  const row = db.prepare('SELECT value FROM _meta WHERE key = ?').get(key);
  return row?.value == null ? null : String(row.value);
};

/** Its tables, BigQuery's functions and the views' twins made, and LIKE case-sensitive, as BigQuery's is. @param {Database} db @returns {Database} */
export function readyJournal(db) {
  ensureTables(db);
  db.exec('PRAGMA case_sensitive_like = true');
  registerBigQueryFunctions(db);
  ensureViews(db);
  return db;
}

/**
 * The journal for a read that changes nothing (#798): never made, upgraded or given views. A file with no -wal beside it
 * is opened immutable, as a read-only open would make one; null when there is no file.
 * @param {string} [file] @returns {Database | null}
 */
export function readOnlyJournal(file = journalFile()) {
  if (!fs.existsSync(file)) return null;
  const url = pathToFileURL(path.resolve(file));
  if (!fs.existsSync(`${file}-wal`)) url.searchParams.set('immutable', '1');
  const db = new (loadSqlite().DatabaseSync)(url, { readOnly: true });
  db.exec('PRAGMA case_sensitive_like = true');
  return registerBigQueryFunctions(db);
}

/** @type {Database | undefined} */
let journal;

/** The installation's one store, made ready once per process. */
const openJournal = () => (journal ??= readyJournal(openDatabase(journalFile())));

const INTEGER_TEXT = /^[+-]?\d+$/;
const NUMBER_TEXT = /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i;
const NO_ZONE = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/;

/** @param {any} v */
const finite = (v) => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && NUMBER_TEXT.test(v.trim()) ? Number(v) : NaN;
  return Number.isFinite(n) ? n : undefined;
};

/** A value as its declared type stores it; undefined refuses the row. @type {Record<string, (v: any) => string | number | bigint | undefined>} */
const STORED = {
  TEXT: (v) => (['string', 'number', 'bigint', 'boolean'].includes(typeof v) ? String(v) : undefined),
  INTEGER: (v) => (typeof v === 'bigint' || Number.isInteger(v) ? v : typeof v === 'string' && INTEGER_TEXT.test(v.trim()) ? BigInt(v.trim()) : undefined),
  REAL: finite,
  NUMERIC: finite,
  BOOL: (v) => (v === true || v === 'true' ? 1 : v === false || v === 'false' ? 0 : undefined),
  // No zone is UTC, as BigQuery reads it: Date.parse would read local time.
  TIMESTAMP: (v) => {
    if (typeof v === 'number') return Number.isFinite(v) ? v : undefined;
    const ms = bqMs(typeof v === 'string' && NO_ZONE.test(v.trim()) ? `${v.trim().replace(' ', 'T')}Z` : v);
    return ms == null ? undefined : ms / 1000;
  },
};

/** @param {string} table @param {readonly Field[]} fields @param {Row} row @param {number} index @returns {(string | number | bigint | null)[]} */
export function stored(table, fields, row, index) {
  const at = `${table}: row ${index} refused`;
  const known = new Set(fields.map((f) => f.name));
  // BigQuery's words: write-test-run.mjs retries a "no such field" without its newest columns.
  for (const [name, value] of Object.entries(row)) if (value !== undefined && !known.has(name)) throw new Error(`${at}: no such field: ${name}.`);
  return fields.map((field) => {
    const value = row[field.name];
    /** @param {unknown} v */
    const one = (v) => {
      const out = STORED[TYPES[/** @type {keyof typeof TYPES} */ (field.type)]](v);
      if (out === undefined) throw new RowsInvalid(`${at}: ${field.name} is ${field.type}, and ${String(v).slice(0, 60)} is not one`);
      return out;
    };
    if (field.mode === 'REPEATED') {
      if (value === undefined) return '[]';
      if (!Array.isArray(value) || value.some((v) => v == null)) throw new RowsInvalid(`${at}: ${field.name} is REPEATED: a list without nulls, never null`);
      return JSON.stringify(value.map((v) => String(one(v))));
    }
    if (value != null) return one(value);
    if (field.mode === 'REQUIRED') throw new RowsInvalid(`${at}: ${field.name} is REQUIRED and has no value`);
    return null;
  });
}

/** @param {string} name */
const quoted = (name) => `"${name}"`;

/** @template T @param {Database} db @param {() => T} run @returns {T} */
function immediate(db, run) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const out = run();
    db.exec('COMMIT');
    return out;
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // SQLite rolled back by itself (a full disk): the first error is the one to report.
    }
    throw error;
  }
}

/**
 * Rows already stamped. A row whose id this table took within DEDUPE_SECONDS is skipped and counted, as BigQuery counts it.
 * INTO_COPY, in the rows' own transaction, for the pull's copy (#1474).
 * @param {string} table @param {Row[]} rows @param {{ idOf: (row: Row) => string, db?: Database, now?: () => number }} opts
 * @returns {number}
 */
export function insertRows(table, rows, { idOf, db: given, now = Date.now }) {
  const fields = tableSchema(table);
  const values = rows.map((row, i) => stored(table, fields, row, i));
  if (!rows.length) return 0;
  const db = given ?? openJournal();
  const insert = db.prepare(`INSERT INTO ${quoted(table)} (${fields.map((f) => quoted(f.name)).join(', ')}) VALUES (${fields.map(() => '?').join(', ')})`);
  const at = now() / 1000;
  immediate(db, () => {
    const pulled = metaOf(db, PULLED);
    if (pulled != null) throw Object.assign(new Error(`the pull's copy of BigQuery since ${pulled}`), { code: INTO_COPY });
    // In the rows' own transaction, so a pull's replace that comes after them sees it (#1444 L3); a table it never replaces marks nothing.
    if (!NOT_PULLED.includes(table)) db.prepare('INSERT OR IGNORE INTO _meta (key, value) VALUES (?, ?)').run(WRITTEN, new Date(at * 1000).toISOString());
    db.prepare('DELETE FROM _inserts WHERE tbl = ? AND at < ?').run(table, at - DEDUPE_SECONDS);
    const seen = db.prepare('SELECT 1 FROM _inserts WHERE tbl = ? AND id = ?');
    const keep = db.prepare('INSERT INTO _inserts (tbl, id, at) VALUES (?, ?, ?)');
    rows.forEach((row, i) => {
      const id = String(idOf(row));
      if (seen.get(table, id)) return;
      insert.run(...values[i]);
      keep.run(table, id, at);
    });
  });
  return rows.length;
}

/** @typedef {{ source: string, bootstrapped_at: string | null, synced_at: string | null, watermark: string | null, rows: number | null }} Synced */
/** @typedef {{ source: string, syncedAt: string, bootstrappedAt: string | null, cap: number }} SyncedWrite cap: the pull's start in ms, past which no watermark goes */

/** @param {unknown} v */
const unwrapped = (v) => (Array.isArray(v) ? v.map((e) => (e != null && typeof e === 'object' && 'v' in e ? e.v : e)) : v);

/** @param {unknown} at an ISO moment */
const seconds = (at) => /** @type {number} */ (bqMs(at)) / 1000;

/** @param {unknown} v a stored value, as given or as read back with big integers */
const valueKey = (v) => (v == null ? null : typeof v === 'number' || typeof v === 'bigint' ? `n${v}` : `s${v}`);

/** @param {Database} db @param {string} table */
const advance = (db, table) => db.prepare('UPDATE _gen SET gen = gen + 1 WHERE tbl = ?').run(table);

/**
 * Whether the window holds other rows than `values`, compared as stored: a pull that reads its overlap again changes nothing (#1600).
 * @param {Database} db @param {string} table @param {{ fields: readonly Field[], where: string, args: number[], values: unknown[][] }} window
 */
function windowChanged(db, table, { fields, where, args, values }) {
  const held = /** @type {{ n: number }} */ (db.prepare(`SELECT COUNT(*) AS n FROM ${quoted(table)}${where}`).get(...args));
  if (Number(held.n) !== values.length) return true;
  /** @type {Map<string, number>} */
  const left = new Map();
  for (const v of values) {
    const key = JSON.stringify(v.map(valueKey));
    left.set(key, (left.get(key) ?? 0) + 1);
  }
  const read = db.prepare(`SELECT ${fields.map((f) => quoted(f.name)).join(', ')} FROM ${quoted(table)}${where}`);
  read.setReadBigInts(true);
  read.setReturnArrays(true);
  for (const row of read.iterate(...args)) {
    const key = JSON.stringify(/** @type {unknown[]} */ (/** @type {unknown} */ (row)).map(valueKey));
    const n = left.get(key);
    if (!n) return true;
    left.set(key, n - 1);
  }
  return false;
}

/**
 * The window [from, to) of `table` replaced by `rows`, BigQuery's REST answer as it gave them, and `_synced` written,
 * in one transaction. Past `_inserts` (#1335): BigQuery's rows are past its own dedupe, and a row it holds twice stays two.
 * A column the schema file lacks is left out, and REQUIRED is not asked of BigQuery's own rows. A window whose rows
 * change advances the table's generation in the same transaction, which every materialised twin over it reads (#1600).
 * @param {Database} db @param {string} table @param {Row[]} rows @param {{ column: string, from?: string | null, to?: string | null, synced?: SyncedWrite | null }} o
 */
function replaceWindow(db, table, rows, { column, from = null, to = null, synced = null }) {
  const fields = tableSchema(table).map((f) => (f.mode === 'REQUIRED' ? { ...f, mode: 'NULLABLE' } : f));
  const values = rows.map((row, i) => stored(table, fields, Object.fromEntries(fields.map((f) => [f.name, unwrapped(row[f.name])])), i));
  const bounds = /** @type {[string, string][]} */ ([[from, '>='], [to, '<']].filter(([at]) => at != null));
  const where = bounds.length ? ` WHERE ${bounds.map(([, op]) => `${quoted(column)} ${op} ?`).join(' AND ')}` : '';
  const args = bounds.map(([at]) => seconds(at));
  immediate(db, () => {
    refuseWritten(db);
    if (windowChanged(db, table, { fields, where, args, values })) advance(db, table);
    db.exec('INSERT INTO _gen_hold (held) VALUES (1)');
    db.prepare(`DELETE FROM ${quoted(table)}${where}`).run(...args);
    const insert = db.prepare(`INSERT INTO ${quoted(table)} (${fields.map((f) => quoted(f.name)).join(', ')}) VALUES (${fields.map(() => '?').join(', ')})`);
    for (const v of values) insert.run(...v);
    db.exec('DELETE FROM _gen_hold');
    if (synced) {
      const held = /** @type {{ top: number | null, n: number }} */ (db.prepare(`SELECT MAX(${quoted(column)}) AS top, COUNT(*) AS n FROM ${quoted(table)}`).get());
      const watermark = new Date(Math.min(held.top == null ? synced.cap : held.top * 1000, synced.cap)).toISOString();
      db.prepare(
        'INSERT INTO _synced (tbl, source, bootstrapped_at, synced_at, watermark, rows) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (tbl) DO UPDATE SET source = excluded.source, bootstrapped_at = COALESCE(excluded.bootstrapped_at, bootstrapped_at), synced_at = excluded.synced_at, watermark = excluded.watermark, rows = excluded.rows',
      ).run(table, synced.source, synced.bootstrappedAt, synced.syncedAt, watermark, held.n);
    }
  });
  return rows.length;
}

const ASIDE = 'move it aside, and the next pull lays a fresh copy';

/** @param {Database} db */
function refuseWritten(db) {
  const since = metaOf(db, WRITTEN);
  if (since != null) throw copyRefused(`a journal written here since ${since}, never a copy: ${ASIDE}`);
}

/**
 * A file is a copy from the pull's first use of it, never a journal written here (#1444 L3): one holding rows of a
 * table the pull replaces and no copy's mark was written before the mark existed. NOT_PULLED's rows are never at risk.
 * @param {Database} db
 */
function claimCopy(db) {
  refuseWritten(db);
  if (metaOf(db, PULLED) != null) return;
  const held = pulledTables().find((table) => db.prepare(`SELECT 1 FROM ${quoted(table)} LIMIT 1`).get());
  if (held) throw copyRefused(`its ${held} rows were written here, never pulled: ${ASIDE}`);
  db.prepare('INSERT OR IGNORE INTO _meta (key, value) VALUES (?, ?)').run(PULLED, new Date().toISOString());
}

/**
 * The pull's side of a journal file (#1335). `views` only for the process's own journal: the views are rendered with
 * this checkout's repository. The connection stays open, as openDatabase keeps one per file per process. COPY_REFUSED
 * for a journal written here, here and at each replace.
 * @param {string} file @param {{ views: boolean }} o
 */
export function mirrorJournal(file, { views }) {
  const db = openDatabase(file);
  if (views) readyJournal(db);
  else ensureTables(db);
  ensureMaterialTables(db);
  claimCopy(db);
  return {
    /** @param {string} table @returns {Synced | null} */
    synced: (table) => /** @type {Synced | undefined} */ (db.prepare('SELECT source, bootstrapped_at, synced_at, watermark, rows FROM _synced WHERE tbl = ?').get(table)) ?? null,
    /** @param {string} table @param {string} column @returns {{ day: string, repo: string | null, n: number }[]} */
    days: (table, column) => /** @type {any[]} */ (db.prepare(`SELECT strftime('%Y-%m-%d', ${quoted(column)}, 'unixepoch') AS day, repo, COUNT(*) AS n FROM ${quoted(table)} GROUP BY day, repo`).all()),
    /** @param {string} table @param {Row[]} rows @param {Parameters<typeof replaceWindow>[3]} o */
    replace: (table, rows, o) => replaceWindow(db, table, rows, o),
    /** The materialised twins not current, rebuilt from one snapshot and published with their generations at once (#1600). @returns {string[]} */
    refresh: () =>
      immediate(db, () => {
        refuseWritten(db);
        registerBigQueryFunctions(db);
        return rebuildMaterialised(db);
      }),
    /** @param {string} key @param {string} [value] @returns {string | null} */
    meta(key, value) {
      if (value !== undefined) db.prepare('INSERT INTO _meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(key, value);
      return metaOf(db, key);
    },
  };
}

const SQLITE_BUSY = 5;
const PASSES = 3;

/**
 * #1602: a journal written here has no pull, and an insert's triggers leave every twin over its tables not current in
 * its own transaction. This rebuilds each outside the write lock and puts it in place in a transaction of its own,
 * giving way the moment another writer holds the journal: that writer refreshes after its write, and a refresh looks
 * again once through. A pull's copy is its pull's to refresh.
 * @param {Database} [db] @returns {string[]} the twins rebuilt
 */
export function refreshWritten(db = openJournal()) {
  if (metaOf(db, PULLED) != null) return [];
  registerBigQueryFunctions(db);
  const waits = Number(Object.values(db.prepare('PRAGMA busy_timeout').get() ?? {})[0] ?? 0);
  /** @type {string[]} */
  const built = [];
  db.exec('PRAGMA busy_timeout = 0');
  try {
    for (let pass = 0, due = staleTwins(db); pass < PASSES && due.length; pass += 1, due = staleTwins(db)) {
      for (const name of due) built.push(...rebuildApart(db, name, (swap) => immediate(db, swap)));
    }
  } catch (error) {
    if ((Number(/** @type {{ errcode?: unknown }} */ (error)?.errcode) & 0xff) !== SQLITE_BUSY) throw error;
  } finally {
    db.exec(`PRAGMA busy_timeout = ${waits}`);
  }
  return built;
}

/** Counts alone: VACUUM may renumber rowids, and while `written_here` holds no pull deletes a row, so a change is a row that came. @param {Database} db */
const tally = (db) => pulledTables().map((t) => /** @type {{ n: number }} */ (db.prepare(`SELECT COUNT(*) AS n FROM ${quoted(t)}`).get()));

/** @param {Database} db @param {(table: string) => string} whenOf */
const pastWatermarks = (db, whenOf) =>
  pulledTables().reduce((sum, t) => {
    const mark = /** @type {{ watermark?: string | null } | undefined} */ (db.prepare('SELECT watermark FROM _synced WHERE tbl = ?').get(t))?.watermark;
    const past = mark == null ? [] : [seconds(mark)];
    return sum + Number(db.prepare(`SELECT COUNT(*) AS n FROM ${quoted(t)}${past.length ? ` WHERE ${quoted(whenOf(t))} > ?` : ''}`).get(...past)?.n);
  }, 0);

/** @param {string} base @returns {string} */
const freeName = (base) => {
  let name = base;
  for (let n = 1; fs.existsSync(name) || fs.existsSync(`${name}-wal`); n += 1) name = `${base}-${n}`;
  return name;
};

/**
 * #1474: no file is replaced, so every open connection reads on; a throw leaves the copy as it was.
 * @param {string} file @param {{ whenOf: (table: string) => string, copied?: () => void }} o
 * @returns {{ since: string, aside: string, rows: number, past: number } | null}
 */
export function setAsideCopy(file, { whenOf, copied = () => {} }) {
  const db = openDatabase(file);
  ensureTables(db);
  ensureMaterialTables(db);
  const since = metaOf(db, WRITTEN);
  if (since == null || metaOf(db, PULLED) == null) return null;
  const aside = freeName(`${file}.written-${since.replace(/:/g, '-')}`);
  fs.rmSync(`${aside}.part`, { force: true });
  db.prepare('VACUUM INTO ?').run(`${aside}.part`);
  fs.renameSync(`${aside}.part`, aside);
  const kept = /** @type {Database} */ (readOnlyJournal(aside));
  let counts;
  let past;
  try {
    counts = tally(kept);
    past = pastWatermarks(kept, whenOf);
  } finally {
    kept.close();
  }
  copied();
  try {
    immediate(db, () => {
      if (JSON.stringify(tally(db)) !== JSON.stringify(counts)) throw copyRefused('rows came while it was copied aside: it stays as it was, and the next pull sets it aside again');
      for (const t of pulledTables()) db.exec(`DELETE FROM ${quoted(t)}`);
      db.exec('DELETE FROM _synced; DELETE FROM _inserts');
      db.prepare('DELETE FROM _meta WHERE key = ?').run(WRITTEN);
    });
  } catch (error) {
    fs.rmSync(aside, { force: true });
    throw error;
  }
  return { since, aside, rows: counts.reduce((sum, t) => sum + Number(t.n), 0), past };
}

/**
 * #1600's bench: `file` copied whole into `to` and never written; the copy made ready as this checkout makes a journal,
 * its materialised twins built unless `live`, so every twin reads its own SQL.
 * @param {string} file @param {string} to @param {{ live: boolean }} o @returns {{ built: string[], seconds: number }}
 */
export function benchCopy(file, to, { live }) {
  const from = readOnlyJournal(file);
  if (!from) throw new Error(`no journal at ${file}`);
  try {
    fs.rmSync(to, { force: true });
    from.prepare('VACUUM INTO ?').run(to);
  } finally {
    from.close();
  }
  const db = readyJournal(openDatabase(to));
  ensureMaterialTables(db);
  db.exec('UPDATE _mv SET gen = NULL');
  const started = performance.now();
  const built = live ? [] : immediate(db, () => rebuildMaterialised(db));
  return { built, seconds: (performance.now() - started) / 1000 };
}

/** query() on another journal file, opened as readOnlyJournal opens it. @param {string} file @param {Sql} sql @returns {Row[]} */
export function fileQuery(file, sql) {
  const db = readOnlyJournal(file);
  if (!db) throw new Error(`no journal at ${file}`);
  try {
    return query(sql, { db });
  } finally {
    db.close();
  }
}

/**
 * Each of `tables` copied from a source that starts with `prefix` is loaded again in full at the next pull: its
 * watermark cleared, `bootstrapped_at` kept, so reads stay local meanwhile. No file, or one from before `_synced`, is 0.
 * @param {string} file @param {readonly string[]} tables @param {string} prefix @returns {number} the tables marked
 */
export function markReload(file, tables, prefix) {
  if (!tables.length || !fs.existsSync(file)) return 0;
  const db = openDatabase(file);
  try {
    return Number(db.prepare(`UPDATE _synced SET watermark = NULL WHERE instr(source, ?) = 1 AND tbl IN (${tables.map(() => '?').join(', ')})`).run(prefix, ...tables).changes);
  } catch (error) {
    if (/no such table: _synced/.test(String(/** @type {Error} */ (error).message))) return 0;
    throw error;
  }
}

const TABLE = /`\{\{project\}\}\.\{\{dataset\}\}\.([A-Za-z0-9_]+)`/g;
// A comment or quoted name kept, a raw string, a string, then the forms rewritten or refused; none inside a string.
const TOKEN = /(--[^\n]*|\/\*[\s\S]*?\*\/|`[^`]*`)|\b[rR]'([^']*)'|('(?:[^'\\]|\\.)*')|\bIN\s+UNNEST\s*\(\s*\[([^\]]*)\]\s*\)|(\bAS\s+STRING\s*\))|(\bDATE\s*\(|\bAS\s+(?:TIMESTAMP|DATETIME|DATE|BOOL|BOOLEAN)\s*\)|\bCURRENT_TIMESTAMP\b)/gi;

/** @param {string} text */
const head = (text) => text.replace(/\s+/g, ' ').trim().slice(0, 80);

/** @param {string} why @param {Sql} sql */
const refusal = (why, sql) =>
  new Error(typeof sql === 'string' ? `query: ${why}: this query needs a dialect pair { bigquery, sqlite } (${head(sql)})` : `query: the pair's sqlite text: ${why} (${head(sql.sqlite)})`);

/** @param {string} form */
const named = (form) => (/^date/i.test(form) ? 'DATE(…)' : /^as/i.test(form) ? `CAST(… ${form.replace(/\s+/g, ' ').replace(/\s*\)$/, '').toUpperCase()})` : 'CURRENT_TIMESTAMP');

/** @param {string} text @param {string} sql @returns {string} */
function portable(text, sql) {
  return text.replace(TOKEN, (_, kept, raw, string, list, cast, refused) => {
    if (kept) return kept;
    if (raw !== undefined) return `'${raw}'`;
    if (string?.includes('\\')) throw refusal('a backslash in a string, an escape in BigQuery and a character in SQLite', sql);
    if (string) return string;
    if (list !== undefined) return `IN (${portable(list, sql)})`;
    if (cast) return 'AS TEXT)';
    throw refusal(`${named(refused)} answers otherwise in SQLite, and with no error`, sql);
  });
}

/** @param {Sql} sql @returns {string} */
function sqliteText(sql) {
  const bare = (typeof sql === 'string' ? sql : sql.sqlite).replace(TABLE, '`$1`');
  if (/\{\{\s*(?:project|dataset)\s*\}\}/.test(bare)) throw refusal('a SQLite journal has no project or dataset: a table is `{{project}}.{{dataset}}.<name>`, or its name alone', sql);
  return renderTemplate(typeof sql === 'string' ? portable(bare, sql) : bare);
}

// A comment, a quoted name or a string first: an apostrophe in a comment hides no parameter after it.
const PARAM = /--[^\n]*|\/\*[\s\S]*?\*\/|`[^`]*`|"(?:[^"]|"")*"|'(?:[^']|'')*'|@([A-Za-z_]\w*)/g;

/** BigQuery's NAMED STRING parameters: one the text names and `params` lacks is an error, never a NULL. @param {string} text @param {Record<string, unknown> | null} params */
function bound(text, params) {
  /** @type {Record<string, string>} */
  const out = {};
  for (const [, name] of text.matchAll(PARAM)) {
    if (name === undefined) continue;
    if (params == null || !Object.hasOwn(params, name)) throw new Error(`query: @${name} has no value in params`);
    out[name] = String(params[name]);
  }
  return out;
}

/** @param {unknown} v @param {string | null} type */
function cell(v, type) {
  if (type === REPEATED) return v == null ? [] : JSON.parse(String(v)).map((/** @type {unknown} */ e) => ({ v: e == null ? null : String(e) }));
  if (v == null) return null;
  if (type === 'BOOL') return Number(v) ? 'true' : 'false';
  return String(v);
}

/**
 * A portable string's computed boolean comes back '1'/'0'; a pair names its own in `bools`, which come back 'true'/'false',
 * as a twin's `-- bool:` and `-- array:` columns come back as BigQuery's.
 * @param {Sql} sql @param {{ params?: Record<string, unknown> | null, bools?: string[], db?: Database }} [opts]
 * @returns {Row[]}
 */
export function query(sql, { params = null, bools = [], db = openJournal() } = {}) {
  const text = sqliteText(sql);
  const read = (/** @type {string} */ run) => rowsOf(db, run, { text, sql, bools, params });
  if (!cachedNamed(db, text).length) return read(text);
  if (db.isTransaction) return read(cachedText(db, text));
  db.exec('BEGIN');
  try {
    return read(cachedText(db, text));
  } finally {
    db.exec('COMMIT');
  }
}

/**
 * @param {Database} db @param {string} run the text prepared
 * @param {{ text: string, sql: Sql, bools: string[], params: Record<string, unknown> | null }} o text: as the caller wrote it, which names the twins
 * @returns {Row[]}
 */
function rowsOf(db, run, { text, sql, bools, params }) {
  let statement;
  try {
    statement = db.prepare(run);
  } catch (error) {
    const message = /** @type {Error} */ (error).message;
    const why = noTwin(message, twinsOf(db));
    throw why ? new Error(why) : refusal(`SQLite cannot read it (${message})`, sql);
  }
  statement.setReadBigInts(true);
  const typed = new Set([...bools, ...(typeof sql === 'string' ? [] : (sql.bools ?? []))]);
  const twin = twinTypes(text, twinsOf(db));
  /** @param {{ name: string, type: string | null }} c */
  const typeOf = (c) => (typed.has(c.name) ? 'BOOL' : (c.type ?? (twin.arrays.has(c.name) ? REPEATED : twin.bools.has(c.name) ? 'BOOL' : null)));
  const columns = statement.columns().map((c) => [c.name, typeOf(c)]);
  return statement.all(bound(text, params)).map((row) => Object.fromEntries(columns.map(([name, type]) => [name, cell(row[/** @type {string} */ (name)], type)])));
}

/** What query() would run, prepared; SQLite's own message thrown, but for a view with no twin. @param {Sql} sql @param {{ db?: Database }} [opts] */
export function dryRun(sql, { db = openJournal() } = {}) {
  try {
    db.prepare(sqliteText(sql));
  } catch (error) {
    const why = noTwin(/** @type {Error} */ (error).message, twinsOf(db));
    throw why ? new Error(why) : error;
  }
}
