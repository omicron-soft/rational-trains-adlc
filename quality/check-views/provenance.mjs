// @ts-check
// #760: the history check-views holds a journal to, and where a journal's own install record shows it was never to have it.
import os from 'node:os';

import { config, timeZone } from '../../lib/config.mjs';
import { INSTALL_FILE, installOf } from '../../lib/files.mjs';
import { Q } from './fixture.mjs';

/** Who makes a table or view a check finds missing: never the close-out's session (#1745, #2110). */
export const ACTIVATION = "the activation's machine step after the release (journal-install.mjs --tables, then --views)";

// Rows existing is not enough: each must reach back to its start (v_slowest_files, a rolling 14 days, has none).
export const DATED = Object.freeze({ v_cars: ['opened_at', '2026-10-05'], v_trains: ['started_at', '2026-10-05'], v_tests_trend: ['day', '2026-10-05'], v_coverage_trend: ['day', '2026-10-07'], v_costs: ['day', '2026-10-05'], v_compute_costs: ['first_run_at', '2026-10-05'], v_reviewer_stats: ['first_car_opened_at', '2026-10-05'], v_reviewer_daily: ['day', '2026-10-05'], v_train_scorecard: ['started_at', '2026-10-05'], v_car_stages: null, v_slowest_files: null, v_flaky_files: null, v_dora_deploys: ['production_at', '2026-10-05'], v_dora_lead_time: ['production_at', '2026-10-05'], v_dora_change_failure: ['production_at', '2026-10-05'], v_review_latency: ['started_at', '2026-10-07'], v_cost_per_car: null, v_incidents: null, v_availability: null });
// #824: one row per car or per train, so a young installation's first train gives them rows from its start.
const PER_TRAIN = Object.freeze(['v_cars', 'v_trains', 'v_train_scorecard']);
// Empty is a fine answer for these: the fixtures check the rules.
const EMPTY_OK = Object.freeze(['v_flaky_files', 'v_rt_versions', 'v_incidents', 'v_availability', 'v_hot_paths', 'v_cochange', 'v_benchmark']);
/** The first day a view is held to; an undated view's rows are history from then on. */
export const HISTORY_FROM = Object.values(DATED).flatMap((d) => (d ? [d[1]] : [])).sort()[0];

/** @param {string} name @returns {readonly string[] | null} */
const datedOf = (name) => /** @type {Record<string, readonly string[] | null>} */ (DATED)[name] ?? null;

/**
 * The day this installation began collecting, from its own install record (#674), never from its rows: null where no
 * record is this repository's (the first deployment, an install before #674), and every history is then held as before.
 * @param {import('../../lib/files.mjs').Install | null} install @param {string} repo @param {string} zone
 * @returns {string | null}
 */
export function collectedSince(install, repo, zone) {
  if (!install?.at || install.removed || install.repo?.toLowerCase() !== String(repo).toLowerCase()) return null;
  const at = new Date(install.at);
  return Number.isNaN(at.getTime()) ? null : at.toLocaleDateString('en-CA', { timeZone: zone });
}

/** This checkout's installation. @returns {string | null} */
export const installStart = () => collectedSince(installOf(os.homedir(), config().deployment), config().repo, timeZone());

/** Whether a journal collecting since `since` was ever to hold history from `from`. @param {string | null} since @param {string} from */
export const expects = (since, from) => since == null || since <= from;

/**
 * A view's live rows: true, false, or null (no history) where the installation's start shows it was never to have them.
 * A young installation's views are no history until its first train starts, then held to its own start (#824).
 * @param {string} name @param {{ n: number, since: string | null }} got @param {string | null} collected
 * @param {string | null} [firstTrain] the day its first train started, from v_trains' live rows
 * @returns {boolean | null}
 */
export function rowsVerdict(name, { n, since }, collected, firstTrain = null) {
  const start = datedOf(name)?.[1] ?? null;
  const has = EMPTY_OK.includes(name) || n > 0;
  if (has && (!start || (since != null && since <= start))) return true;
  if (expects(collected, start ?? HISTORY_FROM)) return false;
  if (firstTrain == null) return null;
  if (!PER_TRAIN.includes(name)) return has || null;
  const held = /** @type {string} */ (heldFrom(name, collected, firstTrain));
  return n > 0 && since != null && since <= held;
}

/** The day a view's rows must reach, null where none is asked. @param {string} name @param {string | null} collected @param {string | null} [firstTrain] */
function heldFrom(name, collected, firstTrain = null) {
  const start = datedOf(name)?.[1] ?? null;
  if (!start || expects(collected, start)) return start;
  if (firstTrain == null || !PER_TRAIN.includes(name)) return null;
  return /** @type {string} */ (collected) > firstTrain ? /** @type {string} */ (collected) : firstTrain;
}

/** v_trains on the live rows: no train yet is no history only where the journal was never to have one. @param {Record<string, any>} row  n_rows, differ, bad_state @param {string | null} collected */
export function trainsLiveVerdict(row, collected) {
  if (Number(row.differ) > 0 || Number(row.bad_state) > 0) return false;
  if (Number(row.n_rows) > 0) return true;
  return expects(collected, datedOf('v_trains')?.[1] ?? HISTORY_FROM) ? false : null;
}

/** @param {boolean | null} ok  null: no history, neither a pass nor a failure */
export const verdictMark = (ok) => (ok === null ? '➖  ' : ok ? 'OK  ' : 'FAIL');

/** @param {string | null} collected */
export const historyNote = (collected) => `NOTE  this installation began collecting on ${collected} (its ${INSTALL_FILE}): a check of history from before then is ➖ no history, never a failure`;

/** @param {(sql: string, o: { token: string }) => Promise<Record<string, any>[]>} query @param {string} token @returns {Promise<string | null>} */
async function firstTrainOf(query, token) {
  try {
    const [row] = await query(`SELECT CAST(DATE(MIN(started_at), '${timeZone()}') AS STRING) AS since FROM \`${Q}.v_trains\``, { token });
    return row?.since ?? null;
  } catch {
    return null;
  }
}

/**
 * Each view's live rows against the history it is held to.
 * @param {{ names: string[], query: (sql: string, o: { token: string }) => Promise<Record<string, any>[]>, token: string, say: (ok: boolean | null, line: string) => void, collected: string | null, unmade: (message: string, name: string) => boolean }} o
 *   unmade: the error is the view not made yet, a WAIT
 */
export async function checkRows({ names, query, token, say, collected, unmade }) {
  const firstTrain = collected && names.includes('v_trains') ? await firstTrainOf(query, token) : null;
  for (const name of names) {
    const [col] = datedOf(name) ?? [];
    const start = heldFrom(name, collected, firstTrain);
    try {
      const [row] = await query(`SELECT COUNT(*) AS n${col ? `, CAST(${col === 'day' ? 'MIN(day)' : `DATE(MIN(${col}), '${timeZone()}')`} AS STRING) AS since` : ''} FROM \`${Q}.${name}\``, { token });
      const n = Number(row.n);
      const ok = rowsVerdict(name, { n, since: row.since ?? null }, collected, firstTrain);
      if (ok === null) say(null, `${name}: ${n} rows${col && n ? `, from ${row.since}` : ''}: no history, this installation began collecting on ${collected}`);
      else say(ok, `${name}: ${n} rows${col ? `, from ${row.since}${start ? ` (must reach ${start})` : ''}` : ''}`);
    } catch (error) {
      if (unmade(error.message, name)) console.log(`WAIT  ${name}: not made yet (${ACTIVATION} makes it): its live rows not checked`);
      else say(false, `${name}: ${error.message}`);
    }
  }
}
