// A re-written merge keeps its first row's version; a car's minority version is still its train's (the first product's #1993).
import { fixtureSql } from './unchanged.mjs';
import { stamp } from './fixture.mjs';

const [A, B, C] = ['0.1.0', '0.2.0', '0.3.0'];
const T = (hm) => `2026-11-02T${hm}:00Z`;

const ev = (pr, stage, hm, v, o = {}) => ({ event_id: `${pr ?? o.detail}:${stage}:${hm}`, recorded_at: T(hm), ts: T(hm), stage, pr, rt_version: v, ...o });
const status = (issue, stage, hm) => ev(null, stage, hm, A, { detail: `#${issue}` });
const car = (pr, issue, train, opened, merged, v, o = {}) => ({ pr, recorded_at: T(opened), car_issue: issue, train_issue: train, state: 'MERGED', branch: `feat/${issue}-car`, opened_at: T(opened), merged_at: merged && T(merged), rt_version: v, ...o });
const review = (pr, reviewer, round, hm, v, cost) => ({ pr, head: `h${pr}r${round}`, reviewer, round, recorded_at: T(hm), cost_usd: cost, rt_version: v });
const finding = (pr, reviewer, id, severity, verdict, hm, v, round = 1, o = {}) => ({ pr, head: `h${pr}r${round}`, reviewer, finding_id: id, kind: 'kept', severity, verdict, round, recorded_at: T(hm), rt_version: v, ...o });
const run = (id, pr, verdict, hm, v, o = {}) => ({ run_id: id, pr, verdict, from_summary: true, recorded_at: T(hm), started_at: T(hm), cost_usd: 0.1, rt_version: v, ...o });

export const SYSTEM_VERSIONS_CASE = {
  cars: [
    car(9701, 9601, 9501, '08:00', '09:00', A),
    car(9702, 9602, 9501, '09:00', '11:00', A),
    car(9703, 9603, 9501, '10:00', '12:00', B),
    car(9704, 9604, 9502, '07:00', '08:00', A),
    car(9705, 9605, 9502, '07:30', null, null, { state: 'OPEN' }),
    car(9706, 9606, 9503, '11:30', '11:50', B),
    car(9799, 9501, null, '12:30', '13:00', A, { branch: 'train/0.5.99', version: '0.5.99.0' }),
  ],
  car_events: [
    status(9604, 'status_in_progress', '06:50'),
    status(9604, 'status_ready', '07:50'),
    status(9604, 'status_done', '08:10'),
    ev(9704, 'opened', '07:00', A),
    ev(9704, 'merged', '08:00', A),
    ev(9705, 'opened', '07:30', null),
    ev(9701, 'opened', '08:00', A),
    ev(9701, 'merged', '09:00', A),
    ev(9701, 'merged', '09:00', B, { recorded_at: T('13:30') }),
    ev(9702, 'opened', '09:00', A),
    ev(9702, 'tests', '09:30', A),
    ev(9702, 'review', '10:30', B),
    ev(9702, 'tests', '10:45', B),
    ev(9702, 'merged', '11:00', B),
    ev(9703, 'opened', '10:00', B),
    ev(9703, 'merged', '12:00', B),
    ev(9706, 'opened', '11:30', A),
    ev(9706, 'tests', '11:40', B),
    ev(9706, 'merged', '11:50', B),
    ev(9799, 'opened', '12:30', A),
    ev(9799, 'tests', '12:40', B),
    ev(9799, 'merged', '13:00', B),
  ],
  review_runs: [review(9701, 'sonnet', 1, '08:30', A, 0.5), review(9701, 'sonnet', 2, '08:45', A, 0.5), review(9702, 'sonnet', 1, '10:35', B, 1), review(9702, 'gemini', 1, '10:36', B, null), review(9704, 'sonnet', 1, '07:40', A, 0.25)],
  findings: [
    finding(9701, 'sonnet', 'S1', 'P2', 'real', '08:30', A),
    finding(9701, 'sonnet', 'S2', 'P3', 'real', '08:30', A),
    finding(9701, 'sonnet', 'S3', 'P1', 'real', '08:25', A),
    finding(9704, 'sonnet', 'S1', 'P1', 'real', '07:40', A, 1, { kind: 'dropped' }),
    finding(9702, 'sonnet', 'S1', 'P1', 'real', '10:35', B),
    finding(9702, 'gemini', 'G1', 'P1', 'real', '10:36', B),
    finding(9702, 'gemini', 'G2', 'P1', 'false', '10:36', B),
    finding(9703, 'codex', 'C1', 'P1', 'real', '12:10', B, null),
  ],
  test_runs: [
    run('r1', 9701, 'PASSED', '08:20', A),
    run('r2', 9702, 'FAILED', '09:30', A),
    run('r3', 9702, 'PASSED', '10:45', B),
    run('r4', 9703, 'PASSED', '11:00', B),
    run('r5', 9704, 'FAILED', '07:45', A),
    run('r6', 9704, 'FAILED', '07:46', A, { coverage_build: true, cost_usd: null }),
    run('r7', 9799, 'PASSED', '12:40', B),
  ],
  car_costs: [
    { pr: 9701, recorded_at: T('09:10'), session_cost_usd: 2, rt_version: A },
    { pr: 9702, recorded_at: T('11:10'), session_cost_usd: 3, rt_version: B },
    { pr: 9704, recorded_at: T('08:15'), session_cost_usd: 1, rt_version: A },
  ],
  gate_runs: [{ run_id: 'g1', recorded_at: T('14:30'), verdict: 'GO', train_issue: 9501, rt_version: B }],
  gemini_runs: [{ execution: 'gemini-reviewer-x1', recorded_at: T('15:00'), source: 'cloud-run', finished_at: T('14:55'), rt_version: C }],
};

export const SYSTEM_VERSIONS_COLUMNS = {
  v_cars: ['pr', 'rt_version', 'rt_versions', 'rt_version_mixed'],
  v_trains: ['train_issue', 'rt_version', 'rt_versions', 'rt_version_mixed'],
  v_rt_versions: ['rt_version', stamp('released_at'), stamp('first_row_at'), stamp('last_row_at'), 'trains', 'cars', 'rounds_per_car', 'median_train_dev_time_min', 'median_train_release_time_min', 'ROUND(cost_per_car_usd, 6) AS cost_per_car_usd', 'cost_cars', 'real_p1_p2_per_car', 'railgun_cars', 'median_rg_net', 'median_rg_gross', 'test_runs', 'ROUND(failed_run_share, 6) AS failed_run_share'],
};

export const SYSTEM_VERSIONS_WANT = {
  v_cars: [
    [9701, A, [A], false],
    [9702, B, [A, B], true],
    [9703, B, [B], false],
    [9704, A, [A], false],
    [9705, null, [], null],
    [9706, B, [A, B], true],
    [9799, B, [A, B], true],
  ],
  v_trains: [
    [9501, B, [A, B], true],
    [9502, A, [A], false],
    [9503, B, [A, B], true],
  ],
  v_rt_versions: [
    [A, null, T('06:50'), T('12:30'), 1, 2, 1.5, 60, 20, 3.1, 1, 0.5, 0, null, null, 2, 0.5],
    [B, T('13:00'), T('10:00'), T('14:30'), 2, 3, 1, null, null, null, 0, 2, 0, null, null, 3, 0.333333],
    [C, null, T('15:00'), T('15:00'), 0, 0, null, null, null, null, 0, null, 0, null, null, 0, null],
  ],
};

export function rtVersionsSql(sql, view, c = SYSTEM_VERSIONS_CASE) {
  const order = view === 'v_trains' ? 'train_issue' : view === 'v_cars' ? 'pr' : 'rt_version';
  return `${fixtureSql(view, sql, c)}\nSELECT ${SYSTEM_VERSIONS_COLUMNS[view].join(', ')} FROM fresh ORDER BY ${order}`;
}

export const rtVersionsRow = (row, view) =>
  SYSTEM_VERSIONS_COLUMNS[view].map((col) => {
    const v = row[col.split(' AS ').at(-1)];
    if (Array.isArray(v)) return v.map((x) => x?.v ?? x);
    if (v == null || typeof v === 'boolean' || /^(rt_version|released_at|first_row_at|last_row_at)$/.test(col.split(' AS ').at(-1))) return v ?? null;
    return v === 'true' || v === 'false' ? v === 'true' : Number(v);
  });
