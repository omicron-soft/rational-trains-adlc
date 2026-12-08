import path from 'node:path';

import { cacheDir, readJson } from '../lib/files.mjs';
import { systemLanes } from '../lib/product.mjs';
import { gcloudToken, ofRepo, query } from '../quality/journal.mjs';
import { record } from '../quality/record.mjs';
import { eventRow } from '../quality/reviews.mjs';

/**
 * @typedef {{ source: 'journal' | 'report', run: string, commit: string, verdict: string | null, exit: number | null, dirty: boolean, coverage: boolean, report: string | null, narrowed: boolean }} CarRun
 */

/** @param {string} branch @param {NodeJS.ProcessEnv} [env] */
export const cloudRunCache = (branch, env = process.env) => path.join(cacheDir('cloud-test', { env }), `${String(branch || 'detached').replace(/[^A-Za-z0-9_.-]/g, '-').slice(0, 100)}.json`);

const yes = (v) => v === true || v === 'true';
const exitOf = (v) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
const lanesRunHere = () => {
  try {
    return systemLanes() === 'run';
  } catch {
    return true;
  }
};
/** @param {any} c the run's own record @returns {CarRun | null} */
function ownRun(c) {
  if (!c?.run) return null;
  const commit = String(c.commit ?? '');
  return { source: 'report', run: String(c.run), commit, verdict: c.verdict ?? null, exit: exitOf(c.exit), dirty: commit.endsWith('-dirty'), coverage: yes(c.coverageBuild), report: c.report ?? null, narrowed: c.selection?.lanes?.scope === 'affected' };
}
const rowNarrowed = (/** @type {unknown} */ scope, /** @type {() => boolean} */ lanesRun) => scope === 'affected' && lanesRun();

/**
 * The newer of the journal's and the run's own record, so a missed journal write never hides a later run. `narrowed`: the system's
 * lanes ran affected (#1229); the journal's one `scope` cannot tell them from Vitest's, so where they run an affected row is narrowed.
 * @param {string} branch
 * @param {{ cacheFile?: string | null, queryImpl?: Function, token?: () => string, readCache?: (file: string) => any, lanesRun?: () => boolean }} [o]
 * @returns {Promise<CarRun | null>}
 */
export async function carLastRun(branch, { cacheFile = cloudRunCache(branch), queryImpl = query, token = gcloudToken, readCache = readJson, lanesRun = lanesRunHere } = {}) {
  let journal = null;
  try {
    const [row] = await queryImpl(`SELECT run_id, \`commit\`, verdict, exit_code, dirty, coverage_build, report_url, scope FROM \`{{project}}.{{dataset}}.test_runs_latest\` WHERE branch = @branch AND NOT IFNULL(coverage_build, FALSE) AND ${ofRepo()} ORDER BY started_at DESC LIMIT 1`, { token: token(), params: { branch }, from: 'write' });
    if (row?.run_id) journal = { source: 'journal', run: String(row.run_id), commit: String(row.commit ?? ''), verdict: row.verdict ?? null, exit: exitOf(row.exit_code), dirty: yes(row.dirty), coverage: yes(row.coverage_build), report: row.report_url ?? null, narrowed: rowNarrowed(row.scope, lanesRun) };
  } catch {
    // Unreadable: the run's own record alone decides.
  }
  const own = ownRun(cacheFile ? readCache(cacheFile) : null);
  return [journal, own].filter(Boolean).sort((a, b) => (a.run < b.run ? 1 : a.run > b.run ? -1 : 0))[0] ?? null;
}

export const passedOnHead = (run, head) => Boolean(run?.run) && /^[0-9a-f]{7,40}$/.test(run.commit) && String(head).startsWith(run.commit) && !run.dirty && !run.coverage && run.verdict === 'PASSED' && run.exit === 0;

/**
 * Into a train branch only, never main (the release gate always runs), and never after a run whose system lanes ran affected:
 * the queue's run stays full (#1229). Any doubt is null.
 * @param {{ sh: Function, target: string, head: string, carHead: string, lastRun?: ((branch: string) => Promise<CarRun | null>) | null }} o
 * @returns {Promise<CarRun | null>}
 */
export async function passedBefore({ sh, target, head, carHead, lastRun = null }) {
  if (target === 'main' || !lastRun || !head || head !== carHead) return null;
  try {
    const branch = sh('git', ['branch', '--show-current']).trim();
    const run = branch ? await lastRun(branch) : null;
    if (!passedOnHead(run, head) || run.narrowed) return null;
    // The short commit names exactly this one: an ambiguous or another object fails the read or differs.
    return sh('git', ['rev-parse', '--verify', '--quiet', `${run.commit}^{commit}`]).trim() === head ? run : null;
  } catch {
    return null;
  }
}

const skippedLine = (run, head) => `tests: skipped, run ${run.run} already passed on ${head.slice(0, 8)}`;

/**
 * Never throws.
 * @param {{ sh: Function, target: string, head: string, carHead: string, lastRun?: Function | null, pr: number, log: (line: string) => void, recordImpl?: Function }} o
 * @returns {Promise<{ run: string, sha: string, line: string } | null>}
 */
export async function skipIfPassed({ sh, target, head, carHead, lastRun = null, pr, log, recordImpl = record }) {
  const passed = await passedBefore({ sh, target, head, carHead, lastRun });
  if (!passed) return null;
  const skipped = { run: passed.run, sha: head, line: skippedLine(passed, head) };
  log(`== ${skipped.line} (from the ${passed.source === 'journal' ? "journal's test_runs" : "run's own record"}; the merge changed nothing, #1780)`);
  try {
    await recordImpl({ car_events: [eventRow({ id: `${pr}:tests_skipped:${head}`, stage: 'tests_skipped', ts: new Date(), pr, head, detail: 'already passed', link: passed.report, source: 'release-queue' })].filter(Boolean) });
  } catch {
    // The ride's event never stops a release.
  }
  return skipped;
}
