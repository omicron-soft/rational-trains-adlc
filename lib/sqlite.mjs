// @ts-check
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

/** @typedef {import('node:sqlite').DatabaseSync} Database */
/** @typedef {typeof import('node:sqlite')} Sqlite */

/** @type {readonly number[]} the first with the native if(), concat() and string_agg() the ported SQL calls */
export const MIN_SQLITE = Object.freeze([3, 48]);
export const EXPERIMENTAL = 'SQLite is an experimental feature';

export class SqliteRefused extends Error {}

/** @param {string} why */
const refused = (why) => new SqliteRefused(`the SQLite journal needs Node 24 LTS: ${why}`);

/** @type {readonly number[]} the newest SQLite CI reads the journal's views on: Node 26.13's (#664) */
export const TESTED_SQLITE = Object.freeze([3, 54]);

/** @param {string} version @param {readonly number[]} than @returns {number} below 0 older, above 0 newer, by major and minor */
const compared = (version, than) => {
  const [major = 0, minor = 0] = version.split('.').map(Number);
  return major - than[0] || minor - than[1];
};

/** @param {string} version @returns {boolean} */
export const oldSqlite = (version) => compared(version, MIN_SQLITE) < 0;

/** Why a SQLite newer than TESTED_SQLITE is untested, or null. @param {string} version @returns {string | null} */
export const untestedSqlite = (version) =>
  compared(version, TESTED_SQLITE) > 0 ? `SQLite ${version} is newer than ${TESTED_SQLITE.join('.')}, the newest the journal's views are tested on` : null;

/** @param {(id: string) => unknown} require */
function quietly(require) {
  const emit = process.emitWarning;
  /** @type {(warning: string | Error, ...rest: any[]) => void} */
  const filtered = (warning, ...rest) => {
    if (String(typeof warning === 'string' ? warning : warning?.message).startsWith(EXPERIMENTAL)) return;
    Reflect.apply(emit, process, [warning, ...rest]);
  };
  process.emitWarning = /** @type {typeof process.emitWarning} */ (filtered);
  try {
    return require('node:sqlite');
  } finally {
    process.emitWarning = emit;
  }
}

/**
 * node:sqlite, checked for what the journal needs; loaded only when called, never at import.
 * @param {(id: string) => unknown} [require]
 * @returns {Sqlite}
 */
export function loadSqlite(require = createRequire(import.meta.url)) {
  let sqlite;
  try {
    sqlite = /** @type {any} */ (quietly(require));
  } catch {
    throw refused(`this Node (${process.version}) has no node:sqlite`);
  }
  for (const [kind, method] of [['DatabaseSync', 'aggregate'], ['StatementSync', 'columns']]) {
    if (typeof sqlite?.[kind]?.prototype?.[method] !== 'function') throw refused(`its node:sqlite has no ${kind}.${method}()`);
  }
  const probe = new sqlite.DatabaseSync(':memory:');
  try {
    const { v } = probe.prepare('SELECT sqlite_version() AS v').get();
    if (oldSqlite(String(v))) throw refused(`its SQLite is ${v}, older than ${MIN_SQLITE.join('.')}`);
  } finally {
    probe.close();
  }
  return sqlite;
}

const WSL = /microsoft/i.test(os.release());

/** SQLite's locks are not reliable on a Windows drive under WSL. @param {string} file @param {boolean} [wsl] */
export const onWindowsDrive = (file, wsl = WSL) => wsl && /^\/mnt\/[a-z](\/|$)/i.test(path.resolve(file));

const BUSY_MS = 10_000;
const SQLITE_BUSY = 5;
const pause = new Int32Array(new SharedArrayBuffer(4));

/**
 * Into WAL, SQLite raises a read lock to a write lock and calls no busy handler: a second opener of a new file fails at
 * once, so the switch is tried again within the busy timeout (#242).
 * @param {Database} db @param {{ now?: () => number, sleep?: (ms: number) => void }} [o]
 */
export function toWal(db, { now = Date.now, sleep = (ms) => void Atomics.wait(pause, 0, 0, ms) } = {}) {
  const until = now() + BUSY_MS;
  for (;;) {
    try {
      db.exec('PRAGMA journal_mode = WAL');
      return;
    } catch (error) {
      if ((Number(/** @type {any} */ (error)?.errcode) & 0xff) !== SQLITE_BUSY || now() >= until) throw error;
      sleep(10 + Math.floor(Math.random() * 40));
    }
  }
}

/** @type {Sqlite | undefined} */
let sqlite;
/** @type {Map<string, Database>} */
const opened = new Map();

/**
 * One connection per file per process; every ':memory:' is a database of its own.
 * @param {string} file
 * @returns {Database}
 */
export function openDatabase(file) {
  const memory = file === ':memory:';
  const key = memory ? file : path.resolve(file);
  const known = memory ? undefined : opened.get(key);
  if (known) return known;
  if (!memory && onWindowsDrive(key)) throw new SqliteRefused(`${key} is on a Windows drive under WSL, where SQLite's locks are not reliable: keep the journal on the Linux side (the state folder is)`);
  sqlite ??= loadSqlite();
  if (!memory) fs.mkdirSync(path.dirname(key), { recursive: true });
  const db = new sqlite.DatabaseSync(key);
  try {
    db.exec(`PRAGMA busy_timeout = ${BUSY_MS}`);
    toWal(db);
    db.exec('PRAGMA synchronous = NORMAL');
  } catch (error) {
    db.close();
    throw error;
  }
  if (!memory) opened.set(key, db);
  return db;
}
