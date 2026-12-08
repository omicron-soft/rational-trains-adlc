// v_car_stages' fixture (#1111): the same raw rows through BigQuery's file here and through the SQLite twin in
// sqlite-railgun.test.mjs, so the two stores are held to one answer.
import { fixtureSql } from './unchanged.mjs';

const T = (/** @type {string} */ hm) => `2026-10-21T${hm}:00Z`;
const event = (/** @type {string} */ id, /** @type {string} */ stage, /** @type {string} */ hm, /** @type {Record<string, any>} */ o = {}) => ({ event_id: id, recorded_at: T(hm), source: 'fixture', ts: T(hm), stage, ...o });
const run = (/** @type {string} */ id, /** @type {number} */ pr, /** @type {Record<string, any>} */ o = {}) => ({ run_id: id, recorded_at: T('10:15'), source: 'fixture', started_at: T('10:05'), pr, verdict: 'PASSED', from_summary: true, ...o });

// Car 9711 (PR 9712): a paired test run, a paired review and one never landed, live then verified; its run r1 has events,
// so its wall time is not counted twice; a coverage run and a hand-back count nothing. Car 9721 (PR 9722) is open, and
// its run r2 has no events: its wall time is the tests stage.
export const CAR_STAGES_CASE = Object.freeze({
  cars: [
    { pr: 9712, recorded_at: T('12:00'), source: 'fixture', car_issue: 9711, train_issue: 9700, state: 'MERGED', branch: 'feat/9711-a', opened_at: T('10:00'), merged_at: T('12:00') },
    { pr: 9722, recorded_at: T('10:30'), source: 'fixture', car_issue: 9721, train_issue: 9700, state: 'OPEN', branch: 'feat/9721-b', opened_at: T('10:30') },
  ],
  car_events: [
    event('r1:tests_start', 'tests_start', '10:05', { pr: 9712 }),
    event('r1:tests_end', 'tests_end', '10:15', { pr: 9712, detail: 'PASSED' }),
    event('9712:review_start:sonnet:h1', 'review_start', '10:20', { pr: 9712, reviewer: 'sonnet' }),
    event('9712:review_landed:sonnet:h1', 'review_landed', '10:26', { pr: 9712, reviewer: 'sonnet' }),
    event('9712:review_start:gemini:h1', 'review_start', '10:20', { pr: 9712, reviewer: 'gemini' }),
    event('9712:handed_back:h1', 'handed_back', '11:00', { pr: 9712, detail: 'ready' }),
    event('9712:live', 'live', '12:30', { pr: 9712, detail: 'app (production)' }),
    event('9712:verified', 'production_verified', '12:45', { pr: 9712, detail: '0.9.7' }),
  ],
  test_runs: [run('r1', 9712, { wall_seconds: 999 }), run('r2', 9722, { wall_seconds: 300 }), run('r3', 9722, { wall_seconds: 60, coverage_build: true })],
});

export const CAR_STAGES_COLUMNS = Object.freeze(['car_issue', 'pr', 'stage', 'minutes', 'spans']);
export const CAR_STAGES_WANT = Object.freeze([
  [9711, 9712, 'PR opened → merged', 120, 1],
  [9711, 9712, 'live → verified', 15, 1],
  [9711, 9712, 'merged → live', 30, 1],
  [9711, 9712, 'review: sonnet', 6, 1],
  [9711, 9712, 'tests', 10, 1],
  [9721, 9722, 'tests', 5, 1],
]);
export const CAR_STAGES_ORDER = 'pr, stage';

/** @param {Record<string, any>} r */
export const carStagesRow = (r) => CAR_STAGES_COLUMNS.map((k) => (k === 'stage' ? String(r[k]) : Math.round(Number(r[k]) * 1e4) / 1e4));

/** @param {Record<string, string>} sql view name -> BigQuery file text */
export const carStagesSql = (sql) => `${fixtureSql('v_car_stages', sql, CAR_STAGES_CASE)}\nSELECT ${CAR_STAGES_COLUMNS.join(', ')} FROM fresh ORDER BY ${CAR_STAGES_ORDER}`;

/** @param {{ sql: Record<string, string>, run: (q: string) => Promise<Record<string, any>[]>, say: (ok: boolean, line: string) => void }} o */
export async function checkCarStages({ sql, run, say }) {
  const what = 'v_car_stages on fixtures';
  try {
    const got = (await run(carStagesSql(sql))).map(carStagesRow);
    const ok = JSON.stringify(got) === JSON.stringify(CAR_STAGES_WANT);
    say(ok, `${what}: ${ok ? "a run's and a review's start paired with their end by the event id, one never landed left out; a run with events counted once, one with none by its wall time, a coverage run never; the handover stages from v_cars" : `got ${JSON.stringify(got)}, want ${JSON.stringify(CAR_STAGES_WANT)}`}`);
  } catch (error) {
    say(false, `${what}: ${/** @type {Error} */ (error).message}`);
  }
}
