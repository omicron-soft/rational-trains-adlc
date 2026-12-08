// @ts-check
// #1996: one fixture, one answer in both stores (car-identity-1996.test.mjs holds the SQLite twins to it).
import { fixtureSql } from './unchanged.mjs';
import { findings } from '../../train/status/quality-view.mjs';

const OPENED = '2026-11-01T10:00:00Z';
const REOPENED = '2026-11-01T12:00:00Z';
const AT = '2026-11-02T10:00:00Z';
const LATER = '2026-11-02T11:00:00Z';
const BRANCH = 'feat/9611-a';
const SHA = (/** @type {string} */ c) => c.repeat(64);
/** @param {Record<string, unknown>} o */
const row = (o) => ({ recorded_at: AT, source: 'fixture', ...o });
/** @param {number} pr @param {number} car @param {number} train @param {Record<string, unknown>} [o] */
const car = (pr, car, train, o = {}) => row({ pr, car_issue: car, train_issue: train, state: 'OPEN', branch: BRANCH, opened_at: OPENED, ...o });
/** @param {string} id @param {Record<string, unknown>} o */
const event = (id, o) => row({ event_id: id, ts: AT, stage: 'review_start', ...o });
/** @param {string} id @param {Record<string, unknown>} o */
const run = (id, o) => row({ run_id: id, started_at: AT, verdict: 'PASSED', from_summary: true, ...o });
/** @param {string} key @param {number} pr @param {Record<string, unknown>} [o] */
const status = (key, pr, o = {}) => row({ finding_key: key, pr, status: 'real', head: 'h1', report_head: 'h1', finding_id: 'S1', verifier: 'sonnet', ...o });

export const CAR_IDENTITY_CASE = Object.freeze({
  cars: [
    car(9601, 9611, 9600),
    car(9602, 9611, 9600, { opened_at: REOPENED }),
    car(9603, 9612, 9600, { branch: 'feat/9612-b' }),
    car(9603, 9613, 9601, { branch: 'feat/9612-b', recorded_at: LATER }),
  ],
  car_events: [
    event('e-before-pr', { branch: BRANCH, stage: 'tests_start' }),
    event('e-old', { pr: 9603, branch: 'feat/9612-b' }),
    event('e-own', { pr: 9604, car_issue: 9614 }),
  ],
  car_proofs: [row({ pr: 9601, head: 'h1', sha256: SHA('a') }), row({ pr: 9604, head: 'h4', sha256: SHA('b'), car_issue: 9614 })],
  finding_status: [status('F-old', 9603), status('F-own', 9604, { car_issue: 9614 })],
  findings: [
    row({ pr: 9601, head: 'h1', finding_id: 'S1', round: 1, reviewer: 'sonnet', kind: 'kept', severity: 'P2' }),
    row({ pr: 9602, head: 'h2', finding_id: 'S2', round: 1, reviewer: 'sonnet', kind: 'kept', severity: 'P2', car_issue: 9611 }),
    row({ pr: 9604, head: 'h4', finding_id: 'S1', round: 1, reviewer: 'sonnet', kind: 'kept', severity: 'P2', car_issue: 9614 }),
    row({ head: 'm1', finding_id: 'C1', reviewer: 'codex', kind: 'kept', severity: 'P2', train_issue: 9600, train_run_at: AT }),
  ],
  gemini_runs: [row({ execution: 'x-old', pr: 9601, finished_at: AT }), row({ execution: 'x-own', pr: 9604, finished_at: AT, car_issue: 9614 })],
  review_rounds: [row({ pr: 9601, round: 1, rounds: 1, head: 'h1', body: 'b' }), row({ pr: 9604, round: 1, rounds: 1, head: 'h4', body: 'b', car_issue: 9614 })],
  review_runs: [
    row({ pr: 9603, head: 'h3', reviewer: 'sonnet', round: 1 }),
    row({ pr: 9604, head: 'h4', reviewer: 'sonnet', round: 1, car_issue: 9614 }),
    row({ head: 'm1', reviewer: 'codex', train_issue: 9600, train_run_at: AT }),
  ],
  test_runs: [
    run('r-before-pr', { branch: BRANCH }),
    run('r-old', { pr: 9603, branch: 'feat/9612-b' }),
    run('r-own', { pr: 9604, car_issue: 9614 }),
    run('r-own', { pr: 9604, source: 'wrapper', recorded_at: LATER }),
  ],
});

const READS = Object.freeze({
  car_identity: ['pr', 'car_issue', 'train_issue'],
  car_events_latest: ['event_id', 'pr', 'car_issue', 'train_issue'],
  car_proofs_latest: ['head', 'pr', 'car_issue', 'train_issue'],
  finding_status_latest: ['finding_key', 'pr', 'car_issue', 'train_issue'],
  findings_latest: ['head', 'pr', 'round', 'car_issue', 'train_issue'],
  gemini_runs_latest: ['execution', 'pr', 'car_issue', 'train_issue'],
  review_rounds_latest: ['head', 'pr', 'round', 'car_issue', 'train_issue'],
  review_runs_latest: ['head', 'pr', 'round', 'car_issue', 'train_issue'],
  test_runs_latest: ['run_id', 'pr', 'car_issue', 'train_issue'],
  test_runs_cars: ['run_id', 'car_pr', 'car_issue', 'train_issue'],
});
const NUMBERS = ['pr', 'car_pr', 'round', 'car_issue', 'train_issue'];

/** Each view's rows by its first column: [key, pr (car_pr), (round), car_issue, train_issue]. */
export const CAR_IDENTITY_WANT = Object.freeze({
  car_identity: [
    [9601, 9611, 9600],
    [9602, 9611, 9600],
    [9603, 9613, 9601],
  ],
  car_events_latest: [
    ['e-before-pr', 9602, 9611, 9600],
    ['e-old', 9603, 9613, 9601],
    ['e-own', 9604, 9614, null],
  ],
  car_proofs_latest: [
    ['h1', 9601, 9611, 9600],
    ['h4', 9604, 9614, null],
  ],
  finding_status_latest: [
    ['F-old', 9603, 9613, 9601],
    ['F-own', 9604, 9614, null],
  ],
  findings_latest: [
    ['h1', 9601, 1, 9611, 9600],
    ['h2', 9602, 1, 9611, 9600],
    ['h4', 9604, 1, 9614, null],
    ['m1', null, null, null, 9600],
  ],
  gemini_runs_latest: [
    ['x-old', 9601, 9611, 9600],
    ['x-own', 9604, 9614, null],
  ],
  review_rounds_latest: [
    ['h1', 9601, 1, 9611, 9600],
    ['h4', 9604, 1, 9614, null],
  ],
  review_runs_latest: [
    ['h3', 9603, 1, 9613, 9601],
    ['h4', 9604, 1, 9614, null],
    ['m1', null, null, null, 9600],
  ],
  test_runs_latest: [
    ['r-before-pr', null, 9611, 9600],
    ['r-old', 9603, 9613, 9601],
    ['r-own', 9604, 9614, null],
  ],
  test_runs_cars: [
    ['r-before-pr', 9602, 9611, 9600],
    ['r-old', 9603, 9613, 9601],
    ['r-own', 9604, 9614, null],
  ],
});

/** @typedef {keyof typeof READS} View */

/** @param {View} view @param {string} from */
export const carIdentitySelect = (view, from) => `SELECT ${READS[view].join(', ')} FROM ${from} ORDER BY ${READS[view][0]}`;

/** @param {Record<string, string>} sql @param {View} view */
export const carIdentitySql = (sql, view) => `${fixtureSql(view, sql, CAR_IDENTITY_CASE)}\n${carIdentitySelect(view, 'fresh')}`;

/** @param {View} view @param {Record<string, any>} r */
export const carIdentityRow = (view, r) => READS[view].map((c) => (r[c] == null ? null : NUMBERS.includes(c) ? Number(r[c]) : String(r[c])));

export const FINDINGS_TRAIN = 9600;
const FINDINGS_COLUMNS = Object.freeze(['finding_id', 'pr', 'round', 'car_issue', 'train_issue']);
/** The findings tool's rows for train 9600: its train-level finding, then its cars' old and new ones. */
export const FINDINGS_WANT = Object.freeze([
  ['C1', null, null, null, 9600],
  ['S1', 9601, 1, 9611, 9600],
  ['S2', 9602, 1, 9611, 9600],
]);
/** @param {Record<string, any>} r */
export const findingsRow = (r) => FINDINGS_COLUMNS.map((c) => (r[c] == null ? null : c === 'finding_id' ? String(r[c]) : Number(r[c])));

/** The findings tool's own read on the fixture rows, its views the files'. @param {Record<string, string>} sql */
export async function findingsToolSql(sql) {
  /** @type {string[]} */
  const sent = [];
  await findings(async (view, text) => (sent.push(text), { journal: { read: view }, rows: [] }), { train: FINDINGS_TRAIN });
  const tool = `CREATE OR REPLACE VIEW \`{{project}}.{{dataset}}.findings_tool\` AS\n${sent[0]}`;
  return `${fixtureSql('findings_tool', { ...sql, findings_tool: tool }, CAR_IDENTITY_CASE)}\nSELECT ${FINDINGS_COLUMNS.join(', ')} FROM fresh ORDER BY pr, round, finding_id`;
}

/** @param {{ sql: Record<string, string>, run: (q: string) => Promise<Record<string, any>[]>, say: (ok: boolean, line: string) => void }} o */
export async function checkCarIdentity({ sql, run: send, say }) {
  for (const view of /** @type {View[]} */ (Object.keys(READS))) {
    const what = `${view} on fixtures, the car identity (#1996)`;
    try {
      const got = (await send(carIdentitySql(sql, view))).map((r) => carIdentityRow(view, r));
      const ok = JSON.stringify(got) === JSON.stringify(CAR_IDENTITY_WANT[view]);
      say(ok, `${what}: ${ok ? "a row from before part 1 takes its PR's newest car and train, one before its PR its branch's newest PR's, and a row that names its car keeps it; pr stays as written" : `got ${JSON.stringify(got)}, want ${JSON.stringify(CAR_IDENTITY_WANT[view])}`}`);
    } catch (error) {
      say(false, `${what}: ${/** @type {Error} */ (error).message}`);
    }
  }
  const what = `the findings tool on fixtures, by round (#1996)`;
  try {
    const got = (await send(await findingsToolSql(sql))).map(findingsRow);
    const ok = JSON.stringify(got) === JSON.stringify(FINDINGS_WANT);
    say(ok, `${what}: ${ok ? "a car's finding, old or new, names its car; a train-level one its train and no car" : `got ${JSON.stringify(got)}, want ${JSON.stringify(FINDINGS_WANT)}`}`);
  } catch (error) {
    say(false, `${what}: ${/** @type {Error} */ (error).message}`);
  }
}
