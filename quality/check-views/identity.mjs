// @ts-check
// The test identity (#1197): one file's rows apart per suite, component and target, in the latest view and the flaky grouping.
import { fixtureSql } from './unchanged.mjs';

const AT = '2026-10-05T10:00:00Z';
const LATER = '2026-10-05T10:05:00Z';
/** @param {string} id */
const run = (id) => ({ run_id: id, recorded_at: AT, started_at: AT, source: 'build', commit: 'c1', verdict: 'PASSED', from_summary: true });
/** @param {string} id @param {string} path @param {string} status @param {Record<string, string>} [o] the identity, and a later recorded_at */
const file = (id, path, status, o = {}) => ({ run_id: id, path, recorded_at: AT, started_at: AT, source: 'build', commit: 'c1', status, ...o });
const [LINUX, WINDOWS] = [{ target: 'linux' }, { target: 'windows' }];

export const IDENTITY_CASE = Object.freeze({
  test_runs: [run('r1'), run('r2')],
  test_files: [
    // x: each target failed once and passed once on c1: two flakes.
    file('r1', 'x.test.js', 'failed', LINUX),
    file('r1', 'x.test.js', 'passed', WINDOWS),
    file('r2', 'x.test.js', 'passed', LINUX),
    file('r2', 'x.test.js', 'failed', WINDOWS),
    // y: linux always fails, windows always passes: no flake, though the path alone did both.
    file('r1', 'y.test.js', 'failed', LINUX),
    file('r1', 'y.test.js', 'passed', WINDOWS),
    file('r2', 'y.test.js', 'failed', LINUX),
    file('r2', 'y.test.js', 'passed', WINDOWS),
    // z: a row with no identity and its rewrite with an empty one are one key; a suite or a component alone is another.
    file('r1', 'z.test.js', 'failed'),
    file('r1', 'z.test.js', 'passed', { suite: '', component: '', target: '', recorded_at: LATER }),
    file('r1', 'z.test.js', 'passed', { suite: 'unit' }),
    file('r1', 'z.test.js', 'passed', { component: 'api' }),
  ],
});

const IDENTITY = ['suite', 'component', 'target'];
const COUNTS = ['flaky_commits', 'failed_runs', 'passed_runs'];
const READS = Object.freeze({
  test_files_latest: { columns: ['run_id', 'path', ...IDENTITY, 'status'], order: ['run_id', 'path', ...IDENTITY] },
  v_flaky_files: { columns: ['path', ...IDENTITY, ...COUNTS], order: ['path', ...IDENTITY] },
});

export const IDENTITY_WANT = Object.freeze({
  test_files_latest: [
    ['r1', 'x.test.js', '', '', 'linux', 'failed'],
    ['r1', 'x.test.js', '', '', 'windows', 'passed'],
    ['r1', 'y.test.js', '', '', 'linux', 'failed'],
    ['r1', 'y.test.js', '', '', 'windows', 'passed'],
    ['r1', 'z.test.js', '', '', '', 'passed'],
    ['r1', 'z.test.js', '', 'api', '', 'passed'],
    ['r1', 'z.test.js', 'unit', '', '', 'passed'],
    ['r2', 'x.test.js', '', '', 'linux', 'passed'],
    ['r2', 'x.test.js', '', '', 'windows', 'failed'],
    ['r2', 'y.test.js', '', '', 'linux', 'failed'],
    ['r2', 'y.test.js', '', '', 'windows', 'passed'],
  ],
  v_flaky_files: [
    ['x.test.js', '', '', 'linux', 1, 1, 1],
    ['x.test.js', '', '', 'windows', 1, 1, 1],
  ],
});

/** @param {keyof typeof READS} view @param {string} from */
export const identitySelect = (view, from) => `SELECT ${READS[view].columns.join(', ')} FROM ${from} ORDER BY ${READS[view].order.join(', ')}`;

/** @param {Record<string, string>} sql @param {keyof typeof READS} view */
export const identitySql = (sql, view) => `${fixtureSql(view, sql, IDENTITY_CASE)}\n${identitySelect(view, 'fresh')}`;

/** @param {keyof typeof READS} view @param {Record<string, any>} row */
export const identityRow = (view, row) => READS[view].columns.map((c) => (COUNTS.includes(c) ? Number(row[c]) : row[c] == null ? null : String(row[c])));

/** @param {{ sql: Record<string, string>, run: (q: string) => Promise<Record<string, any>[]>, say: (ok: boolean, line: string) => void }} o */
export async function checkTestIdentity({ sql, run: send, say }) {
  for (const view of /** @type {(keyof typeof READS)[]} */ (Object.keys(READS))) {
    const what = `${view} on fixtures, the test identity (#1197)`;
    try {
      const got = (await send(identitySql(sql, view))).map((r) => identityRow(view, r));
      const ok = JSON.stringify(got) === JSON.stringify(IDENTITY_WANT[view]);
      say(ok, `${what}: ${ok ? 'two targets of one file in one run are two rows, each flaky on its own outcomes alone; a row with no identity and its rewrite with an empty one are one' : `got ${JSON.stringify(got)}, want ${JSON.stringify(IDENTITY_WANT[view])}`}`);
    } catch (error) {
      say(false, `${what}: ${/** @type {Error} */ (error).message}`);
    }
  }
}
