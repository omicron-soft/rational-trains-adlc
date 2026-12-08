#!/usr/bin/env node
// @ts-check
// node rational-trains/quality/sqlite-reads.mjs: every registered read prepared on this host's SQLite (#2111), a line each;
// sqlite-views.mjs --check runs it after the twins. Exit 1 on a FAIL.
import { loadSqlite, untestedSqlite } from '../lib/sqlite.mjs';
import { isMainModule } from '../lib/settings.mjs';
import { eachRead } from './check-views/queries.mjs';
import { scratchDryRun } from './journal.mjs';

/**
 * As the SQLite journal's dryRun prepares them, in a ':memory:' journal; `prepare` stands in for it.
 * @param {{ prepare?: (sql: import('./journal.mjs').Sql) => void }} [o]
 */
async function prepareReads({ prepare } = {}) {
  if (prepare) return eachRead(prepare);
  const scratch = scratchDryRun();
  try {
    return await eachRead(scratch.prepare);
  } finally {
    scratch.close();
  }
}

/** @param {import('./check-views/queries.mjs').Prepared[]} skipped */
function bigQueryOnly(skipped) {
  /** @type {Map<string | null, string[]>} */
  const by = new Map();
  for (const r of skipped) by.set(r.why, [...(by.get(r.why) ?? []), `${r.file} ${r.name}`]);
  return [...by].map(([why, reads]) => `${reads.join(', ')} (${why})`).join('; ');
}

/**
 * The deployment check's journal row (#2111): this host's SQLite version through `require` (SqliteRefused thrown as loadSqlite
 * throws it), then every read prepared; `refused` its ❌ line, or null.
 * @param {{ require?: (id: string) => unknown, prepare?: (sql: import('./journal.mjs').Sql) => void }} [o]
 * @returns {Promise<{ refused: string | null, said: string, untested: string | null }>}
 */
export async function readsVerdict({ require, prepare } = {}) {
  const probe = new (loadSqlite(require).DatabaseSync)(':memory:');
  const v = String(/** @type {any} */ (probe.prepare('SELECT sqlite_version() AS v').get()).v);
  probe.close();
  const reads = await prepareReads({ prepare });
  const refused = reads.filter((r) => r.ok === false);
  const skipped = reads.filter((r) => r.ok === null);
  const untested = untestedSqlite(v);
  return {
    refused: refused.length ? `SQLite ${v} on Node ${process.version} refuses ${refused.length} of the journal's reads (${refused.map((r) => `${r.file} ${r.name}: ${r.why}`).join('; ')}): the reports that use them say "not read"` : null,
    said: `SQLite ${v} on Node ${process.version}${untested ? ` (${untested})` : ''}, its ${reads.length - skipped.length} reads prepared${skipped.length ? `, ${skipped.length} BigQuery's only: ${bigQueryOnly(skipped)}` : ''}`,
    untested,
  };
}

/** @param {{ log?: (line: string) => void, prepare?: (sql: import('./journal.mjs').Sql) => void }} [o] @returns {Promise<number>} the FAILs */
export async function checkReads({ log = console.log, prepare } = {}) {
  let failed = 0;
  for (const r of await prepareReads({ prepare })) {
    if (r.ok === false) failed += 1;
    log(r.ok ? `OK    read ${r.file} ${r.name}` : `${r.ok === null ? 'SKIP' : 'FAIL'}  read ${r.file} ${r.name}: ${r.why}`);
  }
  return failed;
}

if (isMainModule(import.meta.url)) {
  const failed = await checkReads();
  console.log(failed ? `\n${failed} read(s) failed` : "\nevery read prepared on this host's SQLite");
  process.exitCode = failed ? 1 : 0;
}
