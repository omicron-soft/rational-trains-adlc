#!/usr/bin/env node
// @ts-check
// A journal read for a synchronous caller (#209): querySync runs this file as a child, which reads through journal.mjs.
//   node quality/journal-sync.mjs --query [--from-write | --from-bigquery] < the SQL     one JSON line, { rows, journal }; exit 1 with the reason on stderr
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

import { freshness, gcloudToken, heldStore, holdBigQuery, onOneStore, query, readToken, writeStore } from './journal.mjs';
import { isMain } from '../cloud-reviewer/lib/main.mjs';

const SELF = fileURLToPath(import.meta.url);
const TIMEOUT_MS = 120_000;

/** @typedef {Record<string, any>[] & { journal?: import('./journal.mjs').Freshness | null }} SyncRows */

/** A parent's BigQuery choice, which its children keep (#1486). @param {string} from */
const flagOf = (from) => {
  if (from === 'write') return ['--from-write'];
  return heldStore() === 'bigquery' ? ['--from-bigquery'] : [];
};

/** A child that read BigQuery keeps this process's later children there, though the copy heals meanwhile (#1486). @param {string} from @param {any} got */
const heldFrom = (from, got) => {
  if (from !== 'write' && got?.journal?.store === 'bigquery') holdBigQuery();
};

/**
 * Never retries, and an error is never "no rows". The rows carry `journal`, how old the copy the child read is (#1336),
 * as a property no copy or comparison of them sees.
 * @param {string} sql @param {{ spawn?: typeof spawnSync } & import('./journal.mjs').From} [o] @returns {SyncRows}
 */
export function querySync(sql, { spawn = spawnSync, from = 'read' } = {}) {
  const r = spawn(process.execPath, [SELF, '--query', ...flagOf(from)], { input: sql, encoding: 'utf8', timeout: TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024 });
  const first = (/** @type {unknown} */ text) => String(text ?? '').split('\n').find((l) => l.trim()) ?? '';
  if (r.error || r.status !== 0) throw new Error(`the journal could not be read: ${(first(r.stderr) || r.error?.message || `exit ${r.status ?? r.signal}`).slice(0, 200)}`);
  const line = String(r.stdout ?? '').trim().split('\n').at(-1) ?? '';
  let got = null;
  try {
    got = JSON.parse(line);
  } catch {
    got = null;
  }
  const rows = Array.isArray(got) ? got : Array.isArray(got?.rows) ? got.rows : null;
  if (rows) {
    heldFrom(from, got);
    return Object.defineProperty(rows, 'journal', { value: Array.isArray(got) ? null : (got.journal ?? null), enumerable: false });
  }
  throw new Error(`the journal could not be read: its answer is not one JSON line of rows (${JSON.stringify(line.slice(0, 80))})`);
}

if (isMain(import.meta.url)) {
  const [mode, from, ...rest] = process.argv.slice(2);
  if (mode !== '--query' || (from != null && from !== '--from-write' && from !== '--from-bigquery') || rest.length) {
    process.stderr.write('usage: node quality/journal-sync.mjs --query [--from-write | --from-bigquery] < the SQL\n');
    process.exit(64);
  }
  try {
    const sql = fs.readFileSync(0, 'utf8');
    if (from === '--from-bigquery' && writeStore() === 'bigquery') holdBigQuery();
    const read = async (/** @type {import('./journal.mjs').Store} */ store) => ({ rows: await query(sql, { token: readToken() }), journal: freshness({ store }) });
    const got = from === '--from-write' ? { rows: await query(sql, { token: gcloudToken(), from: 'write' }), journal: { store: writeStore(), synced_at: null, stale: false, why: null } } : await onOneStore(read);
    process.stdout.write(`${JSON.stringify(got)}\n`);
  } catch (error) {
    process.stderr.write(`${String(/** @type {Error} */ (error)?.message ?? error).split('\n')[0]}\n`);
    process.exit(1);
  }
}
