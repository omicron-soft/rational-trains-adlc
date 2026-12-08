// @ts-check
// Is the journal still being fed: main_commits' last completed collection and test_runs' newest coverage build (#1071).
import { noNightly } from '../../lib/product.mjs';
import { bqMs } from '../../lib/time.mjs';
import { ofRepo } from '../journal.mjs';
import { Q } from './fixture.mjs';

export const CHECKPOINT = 'collected:main_commits';
export const STALE_DAYS = 4;
const DAY_MS = 86_400_000;

const own = () => ofRepo(null, { raw: true });

/** check-views' --stale-days, STALE_DAYS when it is not given. @param {string | number | null | undefined} given */
export function staleDays(given) {
  if (given == null) return STALE_DAYS;
  const days = Number(given);
  if (!(days > 0)) throw new Error(`--stale-days is a number of days above 0, not ${JSON.stringify(given)}`);
  return days;
}

const checkpointSql = () => `SELECT value AS head, recorded_at FROM \`${Q}.journal_identity\` WHERE key = '${CHECKPOINT}' AND ${own()} ORDER BY recorded_at DESC LIMIT 1`;
const loadedSql = () => `SELECT COUNT(*) AS n FROM \`${Q}.main_commits\` WHERE path IS NULL AND sha = @head AND ${own()}`;
const coverageSql = () => `SELECT MAX(started_at) AS coverage_at FROM \`${Q}.test_runs\` WHERE branch = 'main' AND (IFNULL(coverage_build, FALSE) OR coverage_lines_pct IS NOT NULL) AND ${own()}`;

/** @typedef {[boolean | null, string]} Verdict */

/**
 * Commit dates are never read: an unchanged main is fresh while its collection runs. A young installation's missing rows are no history.
 * @param {{ checkpoint: { head: string, at: number } | null, loaded: boolean, coverageAt: number | null }} got
 * @param {{ now: number, days: number, collected: string | null, tests: boolean }} o
 * @returns {Verdict[]}
 */
export function freshnessVerdicts({ checkpoint, loaded, coverageAt }, { now, days, collected, tests }) {
  const young = collected != null && now - Date.parse(`${collected}T00:00:00Z`) <= days * DAY_MS;
  const day = (/** @type {number} */ ms) => new Date(ms).toISOString().slice(0, 10);
  const ago = (/** @type {number} */ ms) => `${Math.floor((now - ms) / DAY_MS)} days ago, past the ${days}-day limit`;
  const stale = (/** @type {number} */ ms) => now - ms > days * DAY_MS;
  const since = young ? `, and this installation began collecting on ${collected}` : '';
  /** @type {Verdict[]} */
  const out = [];
  if (!checkpoint) out.push([young ? null : false, `main_commits: no completed collection is recorded for this repository (journal_identity ${CHECKPOINT})${since || ': the nightly journal step has never finished here'}`]);
  else if (stale(checkpoint.at)) out.push([false, `main_commits: its last completed collection was on ${day(checkpoint.at)} (main at ${checkpoint.head.slice(0, 8)}), ${ago(checkpoint.at)}: the nightly journal step fails or is not scheduled`]);
  else if (!loaded) out.push([false, `main_commits: the collection of ${day(checkpoint.at)} recorded main at ${checkpoint.head.slice(0, 8)}, which is not among its loaded commits`]);
  else out.push([true, `main_commits: collected on ${day(checkpoint.at)} at ${checkpoint.head.slice(0, 8)}, within ${days} days`]);
  if (!tests) out.push([null, 'test_runs: this product has no tests, so no coverage build to be fresh']);
  else if (coverageAt == null) out.push([young ? null : false, `test_runs: no coverage build on main is recorded for this repository${since}`]);
  else if (stale(coverageAt)) out.push([false, `test_runs: its newest coverage build on main is from ${day(coverageAt)}, ${ago(coverageAt)}`]);
  else out.push([true, `test_runs: its newest coverage build on main is from ${day(coverageAt)}, within ${days} days`]);
  return out;
}

/**
 * @param {{ run: (sql: string, params?: Record<string, string> | null) => Promise<Record<string, any>[]>, say: (ok: boolean | null, line: string) => void, days?: string | number | null, collected?: string | null, tests?: boolean, now?: number }} o
 */
export async function checkFreshness({ run, say, days: given = null, collected = null, tests = noNightly() == null, now = Date.now() }) {
  try {
    const days = staleDays(given);
    const [cp] = await run(checkpointSql());
    const at = bqMs(cp?.recorded_at);
    const checkpoint = cp?.head && at != null ? { head: String(cp.head), at } : null;
    const loaded = checkpoint ? Number((await run(loadedSql(), { head: checkpoint.head }))[0]?.n ?? 0) > 0 : false;
    const coverageAt = tests ? bqMs((await run(coverageSql()))[0]?.coverage_at) : null;
    for (const [ok, line] of freshnessVerdicts({ checkpoint, loaded, coverageAt }, { now, days, collected, tests })) say(ok, `freshness of ${line}`);
  } catch (error) {
    say(false, `freshness: ${error instanceof Error ? error.message : String(error)}`);
  }
}
