#!/usr/bin/env node
// @ts-check
// node rational-trains/lib/state-db.mjs --list: each name in the machine's state.db, when and by whom it was last
// written, and its size; never a value.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { stateRoot } from './files.mjs';
import { isMainModule } from './settings.mjs';
import { openDatabase } from './sqlite.mjs';

export const STATE_DB = 'state.db';

/** The machine's, shared by its deployments: a deployment's own state is a name that carries its deployment. @param {string} [home] */
export const stateDbFile = (home = os.homedir()) => path.join(stateRoot(home), STATE_DB);

/** @typedef {{ file?: string }} Where */
/** @typedef {{ file?: string, writer: string }} Writer */

/** @type {WeakSet<import('./sqlite.mjs').Database>} */
const made = new WeakSet();

/** @param {string} file */
function dbOf(file) {
  const db = openDatabase(file);
  if (!made.has(db)) {
    db.exec('CREATE TABLE IF NOT EXISTS state (name TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at REAL NOT NULL, writer TEXT NOT NULL)');
    made.add(db);
  }
  return db;
}

/** @param {import('./sqlite.mjs').Database} db @param {string} name @returns {unknown} undefined: no row */
const valueOf = (db, name) => {
  const row = /** @type {{ value: string } | undefined} */ (db.prepare('SELECT value FROM state WHERE name = ?').get(name));
  return row ? JSON.parse(row.value) : undefined;
};

/** @param {import('./sqlite.mjs').Database} db @param {string} name @param {unknown} value @param {string} writer */
const put = (db, name, value, writer) => {
  if (!writer) throw new Error(`state.db: ${name} is written with no writer`);
  db.prepare('INSERT INTO state (name, value, updated_at, writer) VALUES (?, ?, ?, ?) ON CONFLICT (name) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, writer = excluded.writer').run(name, JSON.stringify(value), Date.now() / 1000, writer);
};

/** @param {string} name @param {Where} [o] @returns {unknown} undefined: no row */
export const readState = (name, { file = stateDbFile() } = {}) => valueOf(dbOf(file), name);

/** @param {string} name @param {unknown} value @param {Writer} o */
export const writeState = (name, value, { file = stateDbFile(), writer }) => put(dbOf(file), name, value, writer);

/**
 * One BEGIN IMMEDIATE holds the read and the write, so a second writer waits and neither loses its change; undefined writes nothing.
 * @template T
 * @param {string} name
 * @param {(now: any) => T | undefined} change
 * @param {Writer} o
 * @returns {T | unknown} the value after the change
 */
export function changeState(name, change, { file = stateDbFile(), writer }) {
  const db = dbOf(file);
  db.exec('BEGIN IMMEDIATE');
  try {
    const now = valueOf(db, name);
    const next = change(now);
    if (next !== undefined) put(db, name, next, writer);
    db.exec('COMMIT');
    return next === undefined ? now : next;
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw error;
  }
}

/** @param {string} [file] @returns {{ name: string, updated_at: number, writer: string, size: number }[]} */
const listState = (file = stateDbFile()) => /** @type {any[]} */ (dbOf(file).prepare('SELECT name, updated_at, writer, length(CAST(value AS BLOB)) AS size FROM state ORDER BY name').all());

/** @param {string[]} argv @param {{ file?: string, out?: (line: string) => void, err?: (line: string) => void }} [o] @returns {number} */
export function main(argv, { file = stateDbFile(), out = console.log, err = console.error } = {}) {
  if (argv.length !== 1 || argv[0] !== '--list') {
    err('usage: node rational-trains/lib/state-db.mjs --list');
    return 64;
  }
  if (!fs.existsSync(file)) {
    out(`no ${file}: nothing is kept in it yet`);
    return 0;
  }
  try {
    const rows = listState(file);
    out(`${file}: ${rows.length} ${rows.length === 1 ? 'name' : 'names'}`);
    for (const r of rows) out(`${r.name}  ${new Date(r.updated_at * 1000).toISOString()}  ${r.writer}  ${r.size} bytes`);
    return 0;
  } catch (error) {
    err(`state-db: ${file} could not be read (${String(error instanceof Error ? error.message : error).split('\n')[0]})`);
    return 1;
  }
}

if (isMainModule(import.meta.url)) process.exitCode = main(process.argv.slice(2));
