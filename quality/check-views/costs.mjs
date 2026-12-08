import { body, none, Q, rowsOf, wall } from './fixture.mjs';

// A train-wide review with no PR is its train's, dated by its run; no PR and no train, or no car: not counted. A grill
// or an ad-hoc review is counted, dated by its run; a fallback names itself (rt#292).
export const COSTS_CASE = {
  cars: [{ pr: 9801, train_issue: 9800, opened_at: wall('2026-10-20T10:00') }],
  runs: [
    { pr: 9801, train_issue: null, reviewer: 'sonnet', billing: 'subscription', cost_usd: '1.00', train_run_at: null, source: 'car-report' },
    { pr: 9801, train_issue: 9800, reviewer: 'codex', billing: 'platform key', cost_usd: '0.70', train_run_at: wall('2026-10-21T12:00'), source: 'codex-train' },
    { pr: null, train_issue: 9800, reviewer: 'deepseek_agentic', billing: 'platform key', cost_usd: '0.30', train_run_at: wall('2026-10-22T12:00'), source: 'deepseek-train' },
    { pr: null, train_issue: null, reviewer: 'codex', billing: 'platform key', cost_usd: '5.00', train_run_at: wall('2026-10-22T12:00'), source: 'codex-train' },
    { pr: 9899, train_issue: null, reviewer: 'sonnet', billing: 'subscription', cost_usd: '7.00', train_run_at: null, source: 'car-report' },
    { pr: null, train_issue: 9800, reviewer: 'codex', billing: 'platform key', cost_usd: '0.40', train_run_at: wall('2026-10-23T12:00'), source: 'grill', fallback: true },
    { pr: null, train_issue: null, reviewer: 'codex', billing: 'subscription', cost_usd: '0.90', train_run_at: wall('2026-10-24T12:00'), source: 'review', fallback: false },
  ],
  // [day, train, item, cost, unknown]
  want: [
    ['2026-10-20', 9800, 'Codex (platform key)', 0.7, 0],
    ['2026-10-20', 9800, 'Sonnet (subscription)', 1, 0],
    ['2026-10-22', 9800, 'Deepseek_Agentic (platform key)', 0.3, 0],
    ['2026-10-23', 9800, 'Codex (platform key, fallback)', 0.4, 0],
    ['2026-10-24', null, 'Codex (subscription)', 0.9, 0],
  ],
};
const COST_RUN_TYPES = { pr: 'INT64', train_issue: 'INT64', reviewer: 'STRING', billing: 'STRING', cost_usd: 'NUMERIC', train_run_at: 'TIMESTAMP', source: 'STRING', fallback: 'BOOL' };
const COST_CAR_TYPES = { pr: 'INT64', train_issue: 'INT64', opened_at: 'TIMESTAMP' };
export const BILLING_TYPES = { usage_start_time: 'TIMESTAMP', service: 'STRUCT<description STRING>', cost: 'FLOAT64', currency_conversion_rate: 'FLOAT64', credits: 'ARRAY<STRUCT<amount FLOAT64>>', project: 'STRUCT<id STRING>' };
const TEST_RUN_CAR_TYPES = { started_at: 'TIMESTAMP', car_pr: 'INT64', cost_usd: 'FLOAT64', dirty: 'BOOL' };

export function costsSql(costsView, c = COSTS_CASE) {
  const swapped = body(costsView)
    .replaceAll('{{billing_export}}', 'fx_billing')
    .replaceAll('{{billing_unread}}', 'CAST(NULL AS STRING)')
    .replaceAll(`\`${Q}.review_runs_latest\``, 'fx_cost_runs')
    .replaceAll(`\`${Q}.cars_latest\``, 'fx_cost_cars')
    .replaceAll(`\`${Q}.test_runs_cars\``, 'fx_cost_tests');
  return [
    `WITH fx_billing AS (${none(BILLING_TYPES)}),`,
    `fx_cost_runs AS (${rowsOf(c.runs, COST_RUN_TYPES)}),`,
    `fx_cost_cars AS (${rowsOf(c.cars, COST_CAR_TYPES)}),`,
    `fx_cost_tests AS (${none(TEST_RUN_CAR_TYPES)})`,
    `SELECT CAST(day AS STRING) AS day, train_issue, item, cost_usd, unknown_parts FROM (${swapped}) WHERE source = 'review' ORDER BY day, train_issue, item`,
  ].join('\n');
}
export const costRow = (r) => [r.day == null ? null : String(r.day), r.train_issue == null ? null : Number(r.train_issue), String(r.item), r.cost_usd == null ? null : Math.round(Number(r.cost_usd) * 1e4) / 1e4, Number(r.unknown_parts)];

// A FAILED run is spent, so counted; a run's `version` is the release before its train (0.8.3.0 runs are 9900's).
const CR = (dayTime) => `2026-10-${dayTime}:00Z`;
const crRun = (id, carPr, branch, dayTime, cost, o = {}) => ({ run_id: id, started_at: CR(dayTime), car_pr: carPr, branch, label: null, verdict: 'PASSED', coverage_build: false, dirty: false, version: '0.8.3.0', build_seconds: cost == null ? null : Math.round((Number(cost) / 0.0805) * 60), cost_usd: cost, ...o });
export const COMPUTE_CASE = {
  runs: [
    crRun('r-9901-own', 9901, 'feat/9911-car', '20T10:00', '0.2'),
    crRun('r-9901-dirty', 9901, 'feat/9911-car', '20T10:30', '0.25', { verdict: 'FAILED', dirty: true }),
    crRun('r-9901-queue', 9901, 'feat/9911-car', '20T11:00', '0.3', { label: 'release-queue' }),
    crRun('r-9902-unpriced', 9902, 'fix/9912-car', '20T12:00', null, { verdict: 'FAILED' }),
    crRun('r-9990-release', 9990, 'train/0.9.0', '21T09:00', '0.35', { label: 'release-queue' }),
    crRun('c-9990-closeout', 9990, 'train/0.9.0', '21T08:00', '0.4', { label: 'coverage', coverage_build: true, verdict: 'FAILED' }),
    crRun('r-9995-hotfix', 9995, 'fix/9995-hotfix', '21T12:00', '0.22'),
    crRun('n-main', null, 'main', '22T01:00', null, { label: 'coverage-daily', coverage_build: true }),
    crRun('r-nopr-1', null, 'feat/9999-early', '19T08:00', '0.1'),
    crRun('r-nopr-2', null, 'feat/9999-early', '19T09:00', '0.1'),
    crRun('r-detached', null, 'detached', '19T10:00', '0.15'),
  ],
  cars: [
    { pr: 9901, branch: 'feat/9911-car', car_issue: 9911, train_issue: 9900 },
    { pr: 9902, branch: 'fix/9912-car', car_issue: 9912, train_issue: 9900 },
    { pr: 9990, branch: 'train/0.9.0', car_issue: 9900, train_issue: 9800 },
    { pr: 9995, branch: 'fix/9995-hotfix', car_issue: 9995, train_issue: null },
  ],
  trains: [{ train_issue: 9900, version: '0.9.0' }],
};
const CR_RUN_TYPES = { run_id: 'STRING', started_at: 'TIMESTAMP', car_pr: 'INT64', branch: 'STRING', label: 'STRING', verdict: 'STRING', coverage_build: 'BOOL', dirty: 'BOOL', version: 'STRING', build_seconds: 'INT64', cost_usd: 'NUMERIC' };
const CR_CAR_TYPES = { pr: 'INT64', branch: 'STRING', car_issue: 'INT64', train_issue: 'INT64' };
const CR_TRAIN_TYPES = { train_issue: 'INT64', version: 'STRING' };
export const COMPUTE_COLUMNS = ['grain', 'train_issue', 'train_version', 'car_pr', 'car_issue', 'branch', 'runs', 'failed_runs', 'unpriced_runs', 'cost_usd', 'test_runs', 'test_cost_usd', 'coverage_runs', 'coverage_cost_usd', 'queue_runs', 'queue_cost_usd'];
const cr = (grain, train, version, pr, issue, branch, [runs, failed, unpriced, cost, tests, testCost, coverage, coverageCost, queue, queueCost]) => [grain, train, version, pr, issue, branch, runs, failed, unpriced, cost, tests, testCost, coverage, coverageCost, queue, queueCost];
// [runs, failed, unpriced, cost, test runs, their cost, coverage builds, their cost, queue runs, their cost]
export const COMPUTE_WANT = [
  cr('car', null, null, null, null, 'detached', [1, 0, 0, 0.15, 1, 0.15, 0, null, 0, null]),
  cr('car', null, null, null, null, 'feat/9999-early', [2, 0, 0, 0.2, 2, 0.2, 0, null, 0, null]),
  cr('car', null, null, null, null, 'main', [1, 0, 1, null, 0, null, 1, null, 0, null]),
  cr('car', 9900, null, 9901, 9911, 'feat/9911-car', [3, 1, 0, 0.75, 3, 0.75, 0, null, 1, 0.3]),
  cr('car', 9900, null, 9902, 9912, 'fix/9912-car', [1, 1, 1, null, 1, null, 0, null, 0, null]),
  cr('car', 9900, null, 9990, 9900, 'train/0.9.0', [2, 0, 0, 0.75, 1, 0.35, 1, 0.4, 1, 0.35]),
  cr('car', null, null, 9995, 9995, 'fix/9995-hotfix', [1, 0, 0, 0.22, 1, 0.22, 0, null, 0, null]),
  cr('train', null, null, null, null, null, [5, 0, 1, 0.57, 4, 0.57, 1, null, 0, null]),
  cr('train', 9900, '0.9.0', null, null, null, [6, 2, 1, 1.5, 5, 1.1, 1, 0.4, 2, 0.65]),
];

export function computeCostsSql(view, c = COMPUTE_CASE) {
  const swapped = body(view)
    .replaceAll(`\`${Q}.test_runs_cars\``, 'fx_cr_runs')
    .replaceAll(`\`${Q}.v_cars\``, 'fx_cr_cars')
    .replaceAll(`\`${Q}.v_trains\``, 'fx_cr_trains');
  return [
    `WITH fx_cr_runs AS (${rowsOf(c.runs, CR_RUN_TYPES)}),`,
    `fx_cr_cars AS (${rowsOf(c.cars, CR_CAR_TYPES)}),`,
    `fx_cr_trains AS (${rowsOf(c.trains, CR_TRAIN_TYPES)})`,
    `SELECT ${COMPUTE_COLUMNS.join(', ')} FROM (${swapped}) ORDER BY grain, car_pr IS NOT NULL, car_pr, branch, train_issue IS NOT NULL, train_issue`,
  ].join('\n');
}
const COMPUTE_TEXT = new Set(['grain', 'train_version', 'branch']);
export const computeRow = (r) => COMPUTE_COLUMNS.map((name) => (r[name] == null ? null : COMPUTE_TEXT.has(name) ? String(r[name]) : Math.round(Number(r[name]) * 1e4) / 1e4));
