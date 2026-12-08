// @ts-check
// A report's part not read on a SQLite journal (#2111, #2112): one line where its figures would be, and one journal row a day.
import { config } from '../lib/config.mjs';
import { loadSqlite } from '../lib/sqlite.mjs';
import { systemPrefix } from '../lib/system-root.mjs';
import { OVER_BUDGET } from './bounded-read.mjs';
import { query, trainEventRow } from './journal.mjs';
import { record } from './record.mjs';

const REFUSED = /SQLite cannot read it \((.+?)\)(?= \(|:|$)/;

/** SQLite's own words where it would not prepare a read, or null. @param {unknown} error */
const refusedBy = (error) => REFUSED.exec(String(/** @type {any} */ (error)?.message ?? error))?.[1] ?? null;

/** The budget's own words where a bounded read passed it, or null. @param {unknown} error */
const overBudget = (error) => OVER_BUDGET.exec(String(/** @type {any} */ (error)?.message ?? error))?.[0] ?? null;

/** @type {string | null | undefined} */
let version;
/** @returns {string | null} */
function sqliteVersion() {
  if (version !== undefined) return version;
  try {
    const db = new (loadSqlite().DatabaseSync)(':memory:');
    version = String(/** @type {any} */ (db.prepare('SELECT sqlite_version() AS v').get()).v);
    db.close();
  } catch {
    version = null;
  }
  return version;
}

/** Why a part was not read, in its section's words, or null for any other failure. @param {unknown} error */
export function notReadLine(error) {
  const said = refusedBy(error);
  if (said != null) return `not read on this host's SQLite ${sqliteVersion() ?? '(version unread)'} (${said}): the deployment check names the read`;
  const over = overBudget(error);
  return over ? `not read: ${over} on this SQLite journal; node ${systemPrefix()}quality/bench/heavy-views.mjs measures each view` : null;
}

const SEEN = 'SELECT refusal_id FROM `{{project}}.{{dataset}}.read_refusals` WHERE refusal_id = @id LIMIT 1';

/**
 * One read_refusals row a day per deployment, source and part; a train_events row `read_refused` too where the caller read
 * for a train it names. Never throws: a failed write warns, as record() does. Only a posting run calls it.
 * @param {{ source: string, part: string, error: unknown, train?: number | null, token?: string, now?: () => Date, recordImpl?: typeof record, queryImpl?: typeof query }} o
 */
export async function recordNotRead({ source, part, error, train = null, token, now = () => new Date(), recordImpl = record, queryImpl = query }) {
  const refused = refusedBy(error);
  const detail = refused ?? overBudget(error);
  if (detail == null) return { ok: true, skipped: 'neither refused nor over budget' };
  const at = now().toISOString();
  const deployment = config().deployment ?? null;
  const id = `${deployment ?? 'first'}:${source}:${part}:${at.slice(0, 10)}`;
  try {
    if ((await queryImpl(SEEN, { token, params: { id }, from: 'write' })).length) return { ok: true, skipped: 'recorded today' };
  } catch {
    // A journal without the table yet: the write says why, once.
  }
  const reason = refused != null ? 'refused' : 'over_budget';
  /** @type {Record<string, import('./journal.mjs').Row[]>} */
  const rows = { read_refusals: [{ refusal_id: id, recorded_at: at, deployment, source, part, reason, detail: detail.slice(0, 300), sqlite_version: sqliteVersion(), train_issue: train }] };
  if (train != null) rows.train_events = [trainEventRow({ train, stage: 'read_refused', key: `${source}:${part}:${at.slice(0, 10)}`, ts: at, source, detail: `${part}: ${reason}: ${detail}` })];
  return recordImpl(rows, { token });
}
