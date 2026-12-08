import { SCORECARD_SERIES } from '../../lib/reviewers.mjs';
import { SEED } from '../policy-moments.mjs';
import { body, FIRST_REPO, Q, rowsOf, structs, trainKey } from './fixture.mjs';

// Every column with a `<figure>_worse` mark and its worse direction; a unit test holds it to the view's marks.
export const SCORECARD_FIGURES = [
  ['manual_releases_after', 'higher'],
  ['coverage_lines_pct', 'lower'],
  ['coverage_branches_pct', 'lower'],
  ['type_checked_pct', 'lower'],
  ['tsc_errors', 'higher'],
  ['tsc_strict_errors', 'higher'],
  ['crap_over_30', 'higher'],
  ['eslint_findings', 'higher'],
  ['sonarjs_findings', 'higher'],
  ['duplicated_lines', 'higher'],
  ['duplication_pct', 'higher'],
  ['files_over_800_lines', 'higher'],
  ['complexity_max', 'higher'],
  ['cognitive_max', 'higher'],
  ['cognitive_p90', 'higher'],
  ['unused_exports', 'higher'],
  ['cycle_imports', 'higher'],
  ['osv_critical', 'higher'],
  ['osv_high', 'higher'],
  ['semgrep_findings', 'higher'],
  ['semgrep_error', 'higher'],
  ['semgrep_warning', 'higher'],
  ['semgrep_info', 'higher'],
  ['static_tools_not_run', 'higher'],
  ['dev_time_per_car_min', 'higher'],
  ['median_release_time_min', 'higher'],
  ['rounds_per_car', 'higher'],
  ['median_bare_code_lines_per_car', 'higher'],
  ['large_cars_pct', 'higher'],
  ['sonnet_precision', 'lower'],
  ['gemini_precision', 'lower'],
  ['gemini_toolless_precision', 'lower'],
  ['codex_precision', 'lower'],
  ['deepseek_precision', 'lower'],
  ['codex_closeout_precision', 'lower'],
  ['deepseek_closeout_precision', 'lower'],
  // Only a whole 7-day window is marked.
  ['prod_exception_session_pct', 'higher'],
  ['prod_new_error_types', 'higher'],
];
const SCORECARD_OTHER = ['released', 'coverage_run_id', 'static_tools', 'static_tools_not_run_names', 'static_other_tools', 'static_run_id', 'static_run_of', ...[...SCORECARD_SERIES.map(([series]) => series), 'codex_closeout', 'deepseek_closeout'].flatMap((r) => [`${r}_real`, `${r}_false`]), 'compute_runs', 'compute_cost_usd', 'compute_unpriced_runs', 'prod_reliability_state', 'sized_cars', 'median_code_lines_per_car', 'median_total_lines_per_car', 'eslint_reported', 'eslint_rules_held', 'coverage_changed_lines_pct', 'coverage_changed_branches_pct', 'dependabot_open', 'outdated_major', 'prod_availability_state', 'prod_outages', 'prod_mttr_min', 'large_cap_min', 'large_cap_max', 'crap_run_id', 'crap_source'];
const SCORECARD_TEXT = new Set(['coverage_run_id', 'static_tools_not_run_names', 'static_other_tools', 'static_run_id', 'static_run_of', 'prod_reliability_state', 'prod_availability_state', 'crap_run_id', 'crap_source']);
export const SCORECARD_COLUMNS = ['train_issue', ...SCORECARD_OTHER, ...SCORECARD_FIGURES.map(([name]) => name), ...SCORECARD_FIGURES.map(([name]) => `${name}_worse`)];

const BQ_TYPES = { I: 'INTEGER', S: 'STRING', T: 'TIMESTAMP', B: 'BOOLEAN', F: 'FLOAT', N: 'NUMERIC' };
// #2179: every column of the view before its rewrite, in order, typed as BigQuery's schema of it read them.
/** @type {ReadonlyArray<readonly [string, string]>} */
export const SCORECARD_SCHEMA = Object.freeze(
  [
    'train_issue:I train_url:S started_at:T cars:I merged:I released_once:B release_version:S first_version:S',
    'last_version:S released:B released_at:T manual_releases_after:I coverage_lines_pct:F coverage_branches_pct:F',
    'coverage_run_id:S coverage_at:T coverage_source:S coverage_state:S coverage_note:S coverage_changed_lines_pct:F',
    'coverage_changed_branches_pct:F type_checked_pct:F tsc_errors:I tsc_strict_errors:I crap_over_30:I crap_run_id:S',
    'crap_run_at:T crap_source:S eslint_findings:I eslint_reported:I eslint_rules_held:I sonarjs_findings:I',
    'duplicated_lines:I duplication_pct:F files_over_800_lines:I complexity_max:F cognitive_max:F cognitive_p90:F',
    'unused_exports:I cycle_imports:I osv_critical:I osv_high:I semgrep_findings:I semgrep_error:I semgrep_warning:I',
    'semgrep_info:I dependabot_open:I outdated_major:I static_tools:I static_tools_not_run:I static_tools_not_run_names:S',
    'static_other_tools:S static_run_id:S static_run_at:T static_run_of:S dev_time_per_car_min:F dev_time_min:I',
    'dev_time_cars:I median_release_time_min:I rounds_per_car:F compute_runs:I compute_cost_usd:N compute_unpriced_runs:I',
    'sized_cars:I median_bare_code_lines_per_car:F median_code_lines_per_car:F median_total_lines_per_car:F',
    'large_cars_pct:F large_cap_min:I large_cap_max:I sonnet_real:I sonnet_false:I sonnet_precision:F gemini_real:I',
    'gemini_false:I gemini_precision:F gemini_toolless_real:I gemini_toolless_false:I gemini_toolless_precision:F',
    'codex_real:I codex_false:I codex_precision:F deepseek_real:I deepseek_false:I deepseek_precision:F',
    'codex_closeout_real:I codex_closeout_false:I codex_closeout_precision:F deepseek_closeout_real:I',
    'deepseek_closeout_false:I deepseek_closeout_precision:F sonnet_state:S sonnet_note:S gemini_state:S gemini_note:S',
    'gemini_toolless_state:S gemini_toolless_note:S codex_state:S codex_note:S deepseek_state:S deepseek_note:S',
    'codex_closeout_state:S codex_closeout_note:S deepseek_closeout_state:S deepseek_closeout_note:S',
    'known_issues_fixed_in_ride:I known_issues_left:I prod_exception_session_pct:F prod_new_error_types:I',
    'prod_reliability_state:S prod_reliability_note:S prod_availability_state:S prod_outages:I prod_mttr_min:F',
    'manual_releases_after_worse:B coverage_lines_pct_worse:B coverage_branches_pct_worse:B type_checked_pct_worse:B',
    'tsc_errors_worse:B tsc_strict_errors_worse:B crap_over_30_worse:B eslint_findings_worse:B sonarjs_findings_worse:B',
    'duplicated_lines_worse:B duplication_pct_worse:B files_over_800_lines_worse:B complexity_max_worse:B',
    'cognitive_max_worse:B cognitive_p90_worse:B unused_exports_worse:B cycle_imports_worse:B osv_critical_worse:B',
    'osv_high_worse:B semgrep_findings_worse:B semgrep_error_worse:B semgrep_warning_worse:B semgrep_info_worse:B',
    'static_tools_not_run_worse:B dev_time_per_car_min_worse:B median_release_time_min_worse:B rounds_per_car_worse:B',
    'median_bare_code_lines_per_car_worse:B large_cars_pct_worse:B sonnet_precision_worse:B gemini_precision_worse:B',
    'gemini_toolless_precision_worse:B codex_precision_worse:B deepseek_precision_worse:B',
    'codex_closeout_precision_worse:B deepseek_closeout_precision_worse:B prod_exception_session_pct_worse:B',
    'prod_new_error_types_worse:B repo:S',
  ]
    .join(' ')
    .split(' ')
    .map((c) => /** @type {const} */ ([c.split(':')[0], BQ_TYPES[c.split(':')[1]]])),
);

// All times UTC and in the past, so "now" closes the running train's window. SCORECARD_WANT is the definition,
// as docs/designs/quality-metrics.md words it.
const D = (dayTime) => `2026-09-${dayTime}:00Z`;
const scTrain = (issue, o) => ({ train_issue: issue, train_url: `https://github.example/o/r/issues/${issue}`, cars: 2, merged: 2, released_once: true, release_pr: null, release_version: null, first_version: null, last_version: null, release_live_at: null, last_live_at: null, dev_time_min: null, dev_time_cars: 0, median_release_time_min: null, ...o });
const scCar = (pr, carIssue, trainIssue, o = {}) => ({ pr, car_issue: carIssue, train_issue: trainIssue, version: null, state: 'MERGED', branch: `feat/${carIssue}-car`, rounds: null, ...o });
const scRun = (id, carPr, dayTime, o = {}) => ({ run_id: id, car_pr: carPr, label: 'release-queue', started_at: D(dayTime), verdict: 'PASSED', coverage_build: false, dirty: false, branch: 'feat/x', coverage_lines_pct: null, coverage_branches_pct: null, coverage_changed_lines_pct: null, coverage_changed_branches_pct: null, type_checked_pct: null, ...o });
const scBuild = (id, dayTime, branch, lines, branches, o = {}) => scRun(id, null, dayTime, { label: 'coverage', coverage_build: true, branch, coverage_lines_pct: lines, coverage_branches_pct: branches, ...o });
const scTool = (run, tool, count, status = 'ok') => ({ run_id: run, tool, kind: 'tool', rule: '(tool)', status, severity: null, count, held: null, value: null });
const scRule = (run, tool, rule, count, severity = null, held = true) => ({ run_id: run, tool, kind: 'rule', rule, status: 'ok', severity, count, held, value: null });
const scMetric = (run, tool, rule, value) => ({ run_id: run, tool, kind: 'metric', rule, status: 'ok', severity: null, count: null, held: null, value });
export const SCORECARD_CASE = {
  trains: [
    scTrain(9500, { started_at: D('01T08:00'), released_once: false, first_version: '0.1.400', last_version: '0.5.19.0', last_live_at: D('01T20:00') }),
    scTrain(9501, { started_at: D('02T08:00'), released_once: false, first_version: '0.1.401', last_version: '0.1.402', last_live_at: D('02T20:00') }),
    scTrain(9502, { started_at: D('03T08:00'), release_pr: 9590, release_version: '0.5.20.0', release_live_at: D('03T20:00'), dev_time_min: 100, dev_time_cars: 2, median_release_time_min: 8 }),
    scTrain(9503, { started_at: D('04T08:00'), cars: 3, merged: 3, release_pr: 9690, release_version: '0.5.21.0', release_live_at: D('04T20:00'), dev_time_min: 180, dev_time_cars: 3, median_release_time_min: 12 }),
    scTrain(9504, { started_at: D('05T08:00'), merged: 1, dev_time_min: 40, dev_time_cars: 1, median_release_time_min: 12 }),
  ],
  cars: [
    scCar(9520, 9510, 9500, { version: '0.5.19.0' }),
    scCar(9596, 9597, null, { version: '0.5.19.1', branch: 'fix/9597-hotfix' }),
    scCar(9521, 9511, 9502, { rounds: 1 }),
    scCar(9522, 9512, 9502, { rounds: 2 }),
    scCar(9523, 9512, 9502, { state: 'CLOSED' }),
    scCar(9590, 9502, null, { version: '0.5.20.0', branch: 'train/0.5.20' }),
    scCar(9591, 9598, null, { version: '0.5.20.1', branch: 'fix/9598-hotfix' }),
    scCar(9592, 9599, null, { version: '0.5.20.2', branch: 'fix/9599-hotfix', state: 'OPEN' }),
    scCar(9631, 9531, 9503, { rounds: 2 }),
    scCar(9632, 9532, 9503, { rounds: 2 }),
    scCar(9633, 9533, 9503, { rounds: 3 }),
    // A release PR is never a car, even of a train whose issue is some issue's sub-issue.
    scCar(9690, 9503, 9502, { version: '0.5.21.0', branch: 'train/0.5.21', rounds: 4 }),
    scCar(9691, 9698, null, { version: '0.5.21.1', branch: 'fix/9698-hotfix' }),
    scCar(9692, 9699, null, { version: '0.5.21.2', branch: 'fix/9699-hotfix' }),
    scCar(9741, 9541, 9504, { rounds: 1 }),
    scCar(9742, 9542, 9504, { state: 'OPEN' }),
  ],
  reviewers: [
    { train_issue: 9502, reviewer: 'sonnet', model: 'claude-sonnet-5-5', verified_real: 3, verified_false: 1 },
    { train_issue: 9502, reviewer: 'sonnet', model: 'claude-sonnet-6', verified_real: 1, verified_false: 0 },
    { train_issue: 9502, reviewer: 'gemini', model: 'gemini-3.1-pro-preview', verified_real: 2, verified_false: 2 },
    { train_issue: 9502, reviewer: 'gemini_toolless', model: 'gemini-3.1-pro-preview', verified_real: 1, verified_false: 1 },
    { train_issue: 9502, reviewer: 'codex', model: 'gpt-6-sol', verified_real: 1, verified_false: 0 },
    // Verdicts that could not be read back: not measured, never 0.
    { train_issue: 9502, reviewer: 'codex close-out', model: 'gpt-6-sol', verified_real: null, verified_false: null, verdicts_unknown: 4 },
    { train_issue: 9502, reviewer: 'deepseek', model: 'deepseek-v4-pro', verified_real: 0, verified_false: 0 },
    { train_issue: 9503, reviewer: 'sonnet', model: 'claude-sonnet-5-5', verified_real: 3, verified_false: 3 },
    { train_issue: 9503, reviewer: 'gemini', model: 'gemini-3.1-pro-preview', verified_real: 1, verified_false: 3 },
    { train_issue: 9503, reviewer: 'gemini_toolless', model: 'gemini-3.1-pro-preview', verified_real: 0, verified_false: 2 },
    { train_issue: 9503, reviewer: 'deepseek', model: 'deepseek-v4-pro', verified_real: 1, verified_false: 1 },
    { train_issue: 9503, reviewer: 'codex close-out', model: 'gpt-6.1-sol', verified_real: 4, verified_false: 1, verdicts_unknown: 0 },
    { train_issue: 9503, reviewer: 'deepseek_agentic close-out', model: 'deepseek-v4-pro', verified_real: 1, verified_false: 1, verdicts_unknown: 0 },
    { train_issue: 9504, reviewer: 'sonnet', model: 'claude-sonnet-5-5', verified_real: 2, verified_false: 0 },
    // #702: every run of the series failed (#736): its 0 / 0 is no figure of the train.
    { train_issue: 9504, reviewer: 'gemini', model: 'gemini-3.1-pro-preview', verified_real: 0, verified_false: 0, reviews: 0 },
    { train_issue: 9504, reviewer: 'codex close-out', model: 'gpt-6.1-sol', verified_real: 2, verified_false: 2, verdicts_unknown: 0 },
    // One of its two models' runs could not be read back: a part is not the train's figure.
    { train_issue: 9504, reviewer: 'deepseek_agentic close-out', model: 'deepseek-v4-pro', verified_real: 3, verified_false: 0, verdicts_unknown: 0 },
    { train_issue: 9504, reviewer: 'deepseek_agentic close-out', model: 'deepseek-v5', verified_real: null, verified_false: null, verdicts_unknown: 1 },
    { train_issue: null, reviewer: 'sonnet', model: 'claude-sonnet-5-5', verified_real: 50, verified_false: 50 },
  ],
  runs: [
    // A build on `main`: its whole-app figure, never its changed lines (main's day).
    scBuild('c-9500-main', '01T12:00', 'main', 78, 69, { coverage_changed_lines_pct: 33, coverage_changed_branches_pct: 33 }),
    // Recorded after the release PR's run, and still not the train's: the release comes first.
    scRun('r-9502-queue', 9521, '03T19:30', { type_checked_pct: 99 }),
    scRun('r-9502-release', 9590, '03T19:00', { branch: 'train/0.5.20', type_checked_pct: 40.5 }),
    scBuild('c-9502', '03T18:00', 'train/0.5.20', 80, 70, { coverage_changed_lines_pct: 62.5, coverage_changed_branches_pct: 50 }),
    scBuild('c-9502-dirty', '03T18:30', 'train/0.5.20', 98, 98, { dirty: true }),
    // Newer, clean, not on `main`, and none of them the train's own.
    scBuild('c-9502-detached', '03T18:40', 'detached', 97, 97),
    scBuild('c-9502-car', '03T18:50', 'feat/9511-car', 96, 96),
    // No Vitest figures, and FAILED on its CRAP count above the baseline: the count still stands.
    scBuild('k-9502', '03T18:20', 'train/0.5.20', null, null, { verdict: 'FAILED' }),
    scBuild('c-9502-other-train', '03T19:10', 'train/0.5.21', 95, 95),
    scBuild('c-9502-main', '03T19:30', 'main', 99, 99, { coverage_changed_lines_pct: 99, coverage_changed_branches_pct: 99 }),
    scRun('r-9503-release', 9690, '04T19:00', { branch: 'train/0.5.21', type_checked_pct: 38 }),
    scBuild('c-9503', '04T18:00', 'train/0.5.21', 79.5, 70),
    scBuild('c-9503-train-before', '04T18:30', 'train/0.5.20', 99, 99),
    scBuild('k-9503-older', '04T17:00', 'train/0.5.21', null, null),
    scRun('r-9504-queue', 9741, '05T12:00'),
    scRun('r-9504-own', 9741, '05T13:00', { label: null }),
    scRun('r-9504-failed', 9741, '05T14:00', { verdict: 'FAILED' }),
    scRun('r-9504-open', 9742, '05T15:00'),
    scBuild('c-9504-main', '05T09:00', 'main', 99, 99),
    scBuild('c-9504-train', '05T16:00', 'train/0.5.22', 81, 71),
  ],
  static: [
    scTool('r-9502-queue', 'eslint', 999),
    scTool('r-9502-release', 'eslint', 20),
    scRule('r-9502-release', 'eslint', 'complexity', 9, 'warning'),
    scRule('r-9502-release', 'eslint', 'no-unused-vars', 3, 'warning'),
    scRule('r-9502-release', 'eslint', 'sonarjs/cognitive-complexity', 6, 'warning'),
    scRule('r-9502-release', 'eslint', 'sonarjs/no-identical-functions', 2, 'warning'),
    scMetric('r-9502-release', 'eslint', 'complexity-max', 40),
    scMetric('r-9502-release', 'eslint', 'cognitive-max', 30),
    scMetric('r-9502-release', 'eslint', 'cognitive-p90', 6.5),
    scMetric('r-9502-release', 'eslint', 'complexity-mean', 2.1),
    scTool('r-9502-release', 'jscpd', 110),
    scRule('r-9502-release', 'jscpd', 'duplicated-lines', 100),
    scRule('r-9502-release', 'jscpd', 'clones', 10),
    scMetric('r-9502-release', 'jscpd', 'percentage', 1.5),
    scTool('r-9502-release', 'knip', 12),
    scRule('r-9502-release', 'knip', 'unused-exports', 7),
    scRule('r-9502-release', 'knip', 'unused-files', 5),
    scTool('r-9502-release', 'depcruise', 5),
    scRule('r-9502-release', 'depcruise', 'import-cycle', 2, 'error'),
    scRule('r-9502-release', 'depcruise', 'cross-page-import', 3, 'warning'),
    scTool('r-9502-release', 'osv', 6),
    scRule('r-9502-release', 'osv', 'critical', 1, 'critical'),
    scRule('r-9502-release', 'osv', 'high', 2, 'high'),
    scRule('r-9502-release', 'osv', 'medium', 3, 'medium'),
    scTool('r-9502-release', 'semgrep', 10),
    scRule('r-9502-release', 'semgrep', 'rule.a', 1, 'error'),
    scRule('r-9502-release', 'semgrep', 'rule.b', 6, 'WARNING'),
    scRule('r-9502-release', 'semgrep', 'rule.c', 3, 'info'),
    scTool('r-9502-release', 'rt-tsc', 42),
    scRule('r-9502-release', 'rt-tsc', 'TS2322', 30, 'error'),
    scRule('r-9502-release', 'rt-tsc', 'TS2345', 10, 'error'),
    scRule('r-9502-release', 'rt-tsc', 'strict/TS2322', 2, 'error'),
    // The factory counts long files under rt-max-lines, its ESLint config has no max-lines (#975).
    scTool('r-9502-release', 'rt-max-lines', 3),
    scRule('r-9502-release', 'rt-max-lines', 'max-lines', 3, 'warning'),
    scRule('r-9502-release', 'rt-max-lines', 'suppressed-max-lines', 0),
    // An ordinary run reads crapper not applicable: CRAP is never the train's run's.
    scTool('r-9502-release', 'crapper', null, 'not applicable'),
    scTool('c-9500-main', 'crapper', 10),
    scRule('c-9500-main', 'crapper', 'crap-over-30', 10, 'warning'),
    scTool('k-9502', 'crapper', 12),
    scRule('k-9502', 'crapper', 'crap-over-30', 12, 'warning'),
    scTool('c-9502-car', 'crapper', 99),
    scRule('c-9502-car', 'crapper', 'crap-over-30', 99, 'warning'),
    scTool('r-9502-release', 'deps', 13),
    scRule('r-9502-release', 'deps', 'dependabot-critical', 1, 'critical', false),
    scRule('r-9502-release', 'deps', 'dependabot-high', 2, 'high', false),
    scRule('r-9502-release', 'deps', 'dependabot-medium', 0, 'medium', false),
    scRule('r-9502-release', 'deps', 'dependabot-low', 3, 'low', false),
    scRule('r-9502-release', 'deps', 'outdated-major', 4, null, false),
    scRule('r-9502-release', 'deps', 'outdated-minor', 3, null, false),
    scTool('r-9503-release', 'eslint', 25),
    scRule('r-9503-release', 'eslint', 'complexity', 13, 'warning'),
    scRule('r-9503-release', 'eslint', 'max-lines', 4, 'warning'),
    scRule('r-9503-release', 'eslint', 'sonarjs/cognitive-complexity', 8, 'warning'),
    scMetric('r-9503-release', 'eslint', 'complexity-max', 45),
    scMetric('r-9503-release', 'eslint', 'cognitive-max', 30),
    scMetric('r-9503-release', 'eslint', 'cognitive-p90', 7.25),
    scTool('r-9503-release', 'jscpd', 132),
    scRule('r-9503-release', 'jscpd', 'duplicated-lines', 120),
    scRule('r-9503-release', 'jscpd', 'clones', 12),
    scMetric('r-9503-release', 'jscpd', 'percentage', 1.8),
    scTool('r-9503-release', 'knip', 9),
    scRule('r-9503-release', 'knip', 'unused-exports', 9),
    scTool('r-9503-release', 'depcruise', 3),
    scRule('r-9503-release', 'depcruise', 'import-cycle', 3, 'error'),
    scTool('r-9503-release', 'osv', 6),
    scRule('r-9503-release', 'osv', 'critical', 1, 'critical'),
    scRule('r-9503-release', 'osv', 'high', 5, 'high'),
    scTool('r-9503-release', 'semgrep', null, 'did not run'),
    scTool('r-9503-release', 'ruff', null, 'unavailable'),
    scTool('r-9503-release', 'bandit', null, 'failed'),
    scTool('r-9503-release', 'rt-tsc', 35),
    scTool('r-9503-release', 'detekt', 4),
    scRule('r-9503-release', 'rt-tsc', 'TS2322', 35, 'error'),
    // The train's newest CRAP build failed to measure: NULL, never its older build's 3 nor another branch's 5.
    scTool('c-9503', 'crapper', null, 'did not run'),
    scTool('k-9503-older', 'crapper', 3),
    scRule('k-9503-older', 'crapper', 'crap-over-30', 3, 'warning'),
    scTool('c-9503-train-before', 'crapper', 5),
    scRule('c-9503-train-before', 'crapper', 'crap-over-30', 5, 'warning'),
    // No token: dependabot_open is NULL, never 0.
    scTool('r-9503-release', 'deps', 0),
    scRule('r-9503-release', 'deps', 'outdated-major', 0, null, false),
    // reportOnly rules: in the tool's 265, never in the figure, nor a sonarjs one in sonarjs's.
    scTool('r-9504-queue', 'eslint', 265),
    scRule('r-9504-queue', 'eslint', 'complexity', 16, 'warning'),
    scRule('r-9504-queue', 'eslint', 'max-lines', 4, 'warning'),
    scRule('r-9504-queue', 'eslint', 'unicorn/no-nested-ternary', 240, 'warning', false),
    scRule('r-9504-queue', 'eslint', 'sonarjs/no-nested-functions', 5, 'warning', false),
    // #1292: an excess is a sum of distances above a limit, in no finding count.
    scRule('r-9504-queue', 'eslint', 'sonarjs/cognitive-complexity:excess', 77, 'warning'),
    scRule('r-9504-queue', 'eslint', 'complexity:excess', 3271, 'warning', false),
    scTool('r-9504-queue', 'jscpd', 132),
    scRule('r-9504-queue', 'jscpd', 'duplicated-lines', 120),
    scMetric('r-9504-queue', 'jscpd', 'percentage', 1.8),
    scTool('r-9504-queue', 'knip', null, 'off'),
    scTool('r-9504-queue', 'depcruise', 3),
    scRule('r-9504-queue', 'depcruise', 'import-cycle', 3, 'error'),
    scTool('r-9504-queue', 'osv', 5),
    scRule('r-9504-queue', 'osv', 'high', 5, 'high'),
    scTool('r-9504-queue', 'semgrep', 12),
    scRule('r-9504-queue', 'semgrep', 'rule.b', 12, 'warning'),
    scTool('r-9504-own', 'eslint', 999),
    scTool('r-9504-failed', 'eslint', 998),
    scTool('r-9504-open', 'eslint', 997),
  ],
  reliability: [
    { train_issue: 9500, stage: 'prod_reliability', ts: D('03T20:00'), exception_session_pct: 50, new_error_types: 9, detail: '1 of 2 sessions with an exception; 2.0 of 7 days read' },
    { train_issue: 9501, stage: 'prod_reliability', ts: D('09T20:00'), exception_session_pct: null, new_error_types: 0, detail: '0 of 0 sessions with an exception; 7.0 of 7 days read' },
    { train_issue: 9502, stage: 'prod_reliability', ts: D('10T20:00'), exception_session_pct: 2.5, new_error_types: 1, detail: '1 of 40 sessions with an exception; 7.0 of 7 days read' },
    { train_issue: 9503, stage: 'prod_reliability', ts: D('11T19:59'), exception_session_pct: 4, new_error_types: 1, detail: '2 of 50 sessions with an exception; 7.0 of 7 days read' },
    { train_issue: 9503, stage: 'lease_taken', ts: D('04T10:00'), exception_session_pct: null, new_error_types: null, detail: 'lane 1' },
  ],
  sizes: [
    { pr: 9511, train_issue: 9500, release_pr: false, recorded: true, large: false, code_lines: 120, total_lines: 200, bare_code_lines: 90, bare_partial: false, max_code_lines: 250 },
    { pr: 9512, train_issue: 9500, release_pr: false, recorded: true, large: true, code_lines: 700, total_lines: 800, bare_code_lines: 700, bare_partial: true, max_code_lines: 250 },
    { pr: 9521, train_issue: 9502, release_pr: false, recorded: true, large: false, code_lines: 100, total_lines: 300, bare_code_lines: 60, bare_partial: false, max_code_lines: 250 },
    { pr: 9522, train_issue: 9502, release_pr: false, recorded: true, large: true, code_lines: 500, total_lines: 900, bare_code_lines: 300, bare_partial: false, max_code_lines: 250 },
    { pr: 9590, train_issue: 9502, release_pr: true, recorded: true, large: true, code_lines: 600, total_lines: 1200, bare_code_lines: 400, bare_partial: false, max_code_lines: 250 },
    { pr: 9631, train_issue: 9503, release_pr: false, recorded: true, large: true, code_lines: 401, total_lines: 500, bare_code_lines: 250, bare_partial: false, max_code_lines: 250 },
    { pr: 9632, train_issue: 9503, release_pr: false, recorded: true, large: true, code_lines: 450, total_lines: 700, bare_code_lines: 300, bare_partial: false, max_code_lines: 200 },
    { pr: 9633, train_issue: 9503, release_pr: false, recorded: true, large: false, code_lines: 50, total_lines: 100, bare_code_lines: 30, bare_partial: false, max_code_lines: 250 },
    { pr: 9741, train_issue: 9504, release_pr: false, recorded: true, large: false, code_lines: 10, total_lines: 20, bare_code_lines: 8, bare_partial: false, max_code_lines: 250 },
    { pr: 9743, train_issue: 9504, release_pr: false, recorded: false, large: null, code_lines: null, total_lines: null, bare_code_lines: null, bare_partial: null, max_code_lines: 250 },
    { pr: 9596, train_issue: null, release_pr: false, recorded: true, large: true, code_lines: 900, total_lines: 900, bare_code_lines: 900, bare_partial: false, max_code_lines: 250 },
  ],
  // The train rows are the figure; a car's row and the runs of no train are not.
  probes: [{ recorded_at: D('02T10:00'), target: 'app' }],
  probeSpans: [
    { from: D('02T19:00'), to: D('02T21:00') },
    { from: D('03T19:00'), to: D('11T20:00') },
  ],
  incidents: [
    { target: 'app', started_at: D('09T21:00'), restored_at: D('09T21:30'), duration_min: 30 },
    { target: 'app', started_at: D('10T21:00'), restored_at: D('10T21:10'), duration_min: 10 },
    { target: 'site', started_at: D('11T10:00'), restored_at: null, duration_min: null },
    { target: 'app', started_at: D('11T20:00'), restored_at: D('11T20:20'), duration_min: 20 },
  ],
  compute: [
    { grain: 'train', train_issue: 9502, runs: 10, cost_usd: '2.414', unpriced_runs: 0 },
    { grain: 'train', train_issue: 9503, runs: 12, cost_usd: '2.405', unpriced_runs: 1 },
    { grain: 'car', train_issue: 9504, runs: 3, cost_usd: '0.7', unpriced_runs: 0 },
    { grain: 'train', train_issue: null, runs: 40, cost_usd: '9.9', unpriced_runs: 5 },
  ],
};
const SC_TRAIN_TYPES = {
  train_issue: 'INT64', train_url: 'STRING', started_at: 'TIMESTAMP', cars: 'INT64', merged: 'INT64', released_once: 'BOOL', release_pr: 'INT64', release_version: 'STRING',
  first_version: 'STRING', last_version: 'STRING', release_live_at: 'TIMESTAMP', last_live_at: 'TIMESTAMP', dev_time_min: 'INT64', dev_time_cars: 'INT64', median_release_time_min: 'INT64',
};
const SC_CAR_TYPES = { pr: 'INT64', car_issue: 'INT64', train_issue: 'INT64', version: 'STRING', state: 'STRING', branch: 'STRING', rounds: 'INT64', set_reviewers: 'STRING' };
const SC_REVIEWER_TYPES = { train_issue: 'INT64', reviewer: 'STRING', model: 'STRING', verified_real: 'INT64', verified_false: 'INT64', verdicts_unknown: 'INT64', reviews: 'INT64' };
const SC_RUN_TYPES = { run_id: 'STRING', car_pr: 'INT64', label: 'STRING', started_at: 'TIMESTAMP', verdict: 'STRING', coverage_build: 'BOOL', dirty: 'BOOL', branch: 'STRING', coverage_lines_pct: 'FLOAT64', coverage_branches_pct: 'FLOAT64', coverage_changed_lines_pct: 'FLOAT64', coverage_changed_branches_pct: 'FLOAT64', type_checked_pct: 'FLOAT64', scope: 'STRING' };
const SC_STATIC_TYPES = { run_id: 'STRING', tool: 'STRING', kind: 'STRING', rule: 'STRING', status: 'STRING', severity: 'STRING', count: 'INT64', held: 'BOOL', value: 'FLOAT64' };
const SC_BRIEF_TYPES = { train_issue: 'INT64', reviewer: 'STRING', pr: 'INT64', verified_real: 'INT64', failed: 'STRING' };
const SC_EVENT_TYPES = { event_id: 'STRING', pr: 'INT64', stage: 'STRING', ts: 'TIMESTAMP' };
const SC_COMPUTE_TYPES = { grain: 'STRING', train_issue: 'INT64', runs: 'INT64', cost_usd: 'NUMERIC', unpriced_runs: 'INT64' };
const SC_RELIABILITY_TYPES = { train_issue: 'INT64', stage: 'STRING', ts: 'TIMESTAMP', exception_session_pct: 'FLOAT64', new_error_types: 'INT64', detail: 'STRING' };
const SC_SIZE_TYPES = { pr: 'INT64', train_issue: 'INT64', release_pr: 'BOOL', recorded: 'BOOL', large: 'BOOL', code_lines: 'INT64', total_lines: 'INT64', bare_code_lines: 'INT64', bare_partial: 'BOOL', max_code_lines: 'INT64' };
const SC_PROBE_TYPES = { recorded_at: 'TIMESTAMP', target: 'STRING' };
/** Both ends included. @param {{ from: string, to: string, repo?: string }} span */
const probeSpan = ({ from, to, repo = FIRST_REPO }) => `SELECT recorded_at, 'app' AS target, '${repo}' AS repo FROM UNNEST(GENERATE_TIMESTAMP_ARRAY(TIMESTAMP '${from}', TIMESTAMP '${to}', INTERVAL 5 MINUTE)) AS recorded_at`;
const SC_INCIDENT_TYPES = { target: 'STRING', started_at: 'TIMESTAMP', restored_at: 'TIMESTAMP', duration_min: 'FLOAT64' };
const SC_POLICY_TYPES = { moment: 'STRING', at: 'TIMESTAMP' };
/** The first deployment's rulings as policy_moments_latest serves them (#1986). */
export const SC_POLICY = Object.entries(SEED).map(([moment, at]) => ({ moment, at: String(at) }));
export const SCORECARD_TYPES = { policy: SC_POLICY_TYPES, trains: SC_TRAIN_TYPES, cars: SC_CAR_TYPES, reviewers: SC_REVIEWER_TYPES, runs: SC_RUN_TYPES, static: SC_STATIC_TYPES, briefs: SC_BRIEF_TYPES, events: SC_EVENT_TYPES, rawEvents: SC_EVENT_TYPES, compute: SC_COMPUTE_TYPES, reliability: SC_RELIABILITY_TYPES, sizes: SC_SIZE_TYPES, probes: SC_PROBE_TYPES, incidents: SC_INCIDENT_TYPES };

/** @param {Record<string, Array<Record<string, any>>>} [c] */
export function scorecardSql(view, c = SCORECARD_CASE, columns = SCORECARD_COLUMNS) {
  const swapped = body(view)
    .replaceAll(`\`${Q}.review_runs_facts\``, 'fx_sc_briefs')
    .replaceAll(`\`${Q}.car_events_latest\``, 'fx_sc_events')
    .replaceAll(`\`${Q}.car_events\``, 'fx_sc_raw_events')
    .replaceAll(`\`${Q}.v_trains\``, 'fx_sc_trains')
    .replaceAll(`\`${Q}.v_cars\``, 'fx_sc_cars')
    .replaceAll(`\`${Q}.v_reviewer_stats\``, 'fx_sc_reviewers')
    .replaceAll(`\`${Q}.test_runs_cars\``, 'fx_sc_runs')
    .replaceAll(`\`${Q}.static_findings_latest\``, 'fx_sc_static')
    .replaceAll(`\`${Q}.v_compute_costs\``, 'fx_sc_compute')
    .replaceAll(`\`${Q}.train_events_latest\``, 'fx_sc_reliability')
    .replaceAll(`\`${Q}.v_pr_size\``, 'fx_sc_sizes')
    .replaceAll(`\`${Q}.probe_runs_latest\``, 'fx_sc_probes')
    .replaceAll(`\`${Q}.v_incidents\``, 'fx_sc_incidents')
    .replaceAll(`\`${Q}.policy_moments_latest\``, 'fx_sc_policy');
  const cte = (name, rows, types) => `${name} AS (SELECT * FROM UNNEST([\n    ${structs(rows, types)}\n  ]))`;
  return [
    `WITH ${cte('fx_sc_trains', c.trains, SC_TRAIN_TYPES)},`,
    `${cte('fx_sc_cars', c.cars, SC_CAR_TYPES)},`,
    `${cte('fx_sc_reviewers', c.reviewers, SC_REVIEWER_TYPES)},`,
    `${cte('fx_sc_runs', c.runs, SC_RUN_TYPES)},`,
    `${cte('fx_sc_static', c.static, SC_STATIC_TYPES)},`,
    `fx_sc_briefs AS (${rowsOf(c.briefs, SC_BRIEF_TYPES)}),`,
    `fx_sc_events AS (${rowsOf(c.events, SC_EVENT_TYPES)}),`,
    // Every write, where the latest view keeps one row per event.
    `fx_sc_raw_events AS (${rowsOf(c.rawEvents ?? c.events, SC_EVENT_TYPES)}),`,
    `fx_sc_compute AS (${rowsOf(c.compute, SC_COMPUTE_TYPES)}),`,
    `fx_sc_reliability AS (${rowsOf(c.reliability, SC_RELIABILITY_TYPES)}),`,
    `fx_sc_sizes AS (${rowsOf(c.sizes, SC_SIZE_TYPES)}),`,
    `fx_sc_probes AS (${[rowsOf(c.probes, SC_PROBE_TYPES), ...(c.probeSpans ?? []).map(probeSpan)].map((q) => `(${q})`).join(' UNION ALL ')}),`,
    `fx_sc_incidents AS (${rowsOf(c.incidents, SC_INCIDENT_TYPES)}),`,
    `fx_sc_policy AS (${rowsOf(c.policy, SC_POLICY_TYPES)})`,
    `SELECT ${columns.join(', ')} FROM (${swapped}) ORDER BY train_issue`,
  ].join('\n');
}

// A figure not named is NULL; `worse` and `same` name the marks TRUE and FALSE, every other mark NULL.
const SCORECARD_WANT = [
  { train_issue: 9500, released: true, coverage_run_id: 'c-9500-main', crap_run_id: 'c-9500-main', crap_source: 'own build', prod_reliability_state: 'window open', figures: { manual_releases_after: 1, coverage_lines_pct: 78, coverage_branches_pct: 69, crap_over_30: 10, prod_exception_session_pct: 50, prod_new_error_types: 9, sized_cars: 2, median_code_lines_per_car: 410, median_total_lines_per_car: 500 } },
  { train_issue: 9501, released: true, prod_reliability_state: 'measured', prod_availability_state: 'partly watched' },
  {
    train_issue: 9502,
    released: true,
    coverage_run_id: 'c-9502',
    crap_run_id: 'k-9502',
    crap_source: 'own build',
    static_tools: 10,
    static_run_id: 'r-9502-release',
    static_run_of: 'release',
    prod_reliability_state: 'measured',
    reviewers: { sonnet: [4, 1], gemini: [2, 2], gemini_toolless: [1, 1], codex: [1, 0], deepseek: [0, 0] },
    figures: {
      manual_releases_after: 1, coverage_lines_pct: 80, coverage_branches_pct: 70, eslint_findings: 20, eslint_reported: 0, eslint_rules_held: 4, sonarjs_findings: 8, duplicated_lines: 100, duplication_pct: 1.5, files_over_800_lines: 3,
      complexity_max: 40, cognitive_max: 30, cognitive_p90: 6.5, coverage_changed_lines_pct: 62.5, coverage_changed_branches_pct: 50, dependabot_open: 6, outdated_major: 4,
      unused_exports: 7, cycle_imports: 2, osv_critical: 1, osv_high: 2, semgrep_findings: 10, semgrep_error: 1, semgrep_warning: 6, semgrep_info: 3, static_tools_not_run: 0,
      dev_time_per_car_min: 50, median_release_time_min: 8, rounds_per_car: 1.5, sonnet_precision: 0.8, gemini_precision: 0.5, gemini_toolless_precision: 0.5, codex_precision: 1,
      type_checked_pct: 40.5, tsc_errors: 40, tsc_strict_errors: 2, crap_over_30: 12, compute_runs: 10, compute_cost_usd: 2.41, compute_unpriced_runs: 0,
      prod_exception_session_pct: 2.5, prod_new_error_types: 1,
      sized_cars: 2, median_bare_code_lines_per_car: 180, median_code_lines_per_car: 300, median_total_lines_per_car: 600, large_cars_pct: 50, large_cap_min: 250, large_cap_max: 250,
      prod_outages: 1, prod_mttr_min: 30,
    },
    prod_availability_state: 'measured',
    worse: ['crap_over_30'],
    same: ['manual_releases_after', 'coverage_lines_pct', 'coverage_branches_pct'],
  },
  {
    train_issue: 9503,
    released: true,
    coverage_run_id: 'c-9503',
    crap_run_id: 'c-9503',
    crap_source: 'own build',
    static_tools: 11,
    static_other_tools: 'detekt 4',
    static_tools_not_run_names: 'bandit, ruff, semgrep',
    static_run_id: 'r-9503-release',
    static_run_of: 'release',
    prod_reliability_state: 'measured',
    reviewers: { sonnet: [3, 3], gemini: [1, 3], gemini_toolless: [0, 2], deepseek: [1, 1], codex_closeout: [4, 1], deepseek_closeout: [1, 1] },
    figures: {
      manual_releases_after: 2, coverage_lines_pct: 79.5, coverage_branches_pct: 70, eslint_findings: 25, eslint_reported: 0, eslint_rules_held: 3, sonarjs_findings: 8, duplicated_lines: 120, duplication_pct: 1.8, files_over_800_lines: 4,
      complexity_max: 45, cognitive_max: 30, cognitive_p90: 7.25, outdated_major: 0,
      unused_exports: 9, cycle_imports: 3, osv_critical: 1, osv_high: 5, static_tools_not_run: 3,
      dev_time_per_car_min: 60, median_release_time_min: 12, rounds_per_car: 2.33, sonnet_precision: 0.5, gemini_precision: 0.25, gemini_toolless_precision: 0, deepseek_precision: 0.5,
      codex_closeout_precision: 0.8, deepseek_closeout_precision: 0.5,
      type_checked_pct: 38, tsc_errors: 35, tsc_strict_errors: 0, compute_runs: 12, compute_cost_usd: 2.41, compute_unpriced_runs: 1,
      prod_exception_session_pct: 4, prod_new_error_types: 1,
      sized_cars: 3, median_bare_code_lines_per_car: 250, median_code_lines_per_car: 401, median_total_lines_per_car: 500, large_cars_pct: 66.7, large_cap_min: 200, large_cap_max: 250,
      prod_outages: 3, prod_mttr_min: 20,
    },
    prod_availability_state: 'measured',
    worse: ['manual_releases_after', 'coverage_lines_pct', 'type_checked_pct', 'eslint_findings', 'duplicated_lines', 'duplication_pct', 'files_over_800_lines', 'complexity_max', 'cognitive_p90', 'unused_exports', 'cycle_imports', 'osv_high', 'static_tools_not_run', 'dev_time_per_car_min', 'median_release_time_min', 'rounds_per_car', 'median_bare_code_lines_per_car', 'large_cars_pct', 'sonnet_precision', 'gemini_precision', 'gemini_toolless_precision', 'prod_exception_session_pct'],
    same: ['coverage_branches_pct', 'sonarjs_findings', 'cognitive_max', 'osv_critical', 'prod_new_error_types', 'tsc_errors', 'tsc_strict_errors'],
  },
  {
    train_issue: 9504,
    released: false,
    static_tools: 6,
    static_run_id: 'r-9504-queue',
    static_run_of: 'queue',
    reviewers: { sonnet: [2, 0], codex_closeout: [2, 2] },
    figures: {
      eslint_findings: 20, eslint_reported: 245, eslint_rules_held: 2, sonarjs_findings: 0, duplicated_lines: 120, duplication_pct: 1.8, files_over_800_lines: 4, cycle_imports: 3, osv_critical: 0, osv_high: 5,
      semgrep_findings: 12, semgrep_error: 0, semgrep_warning: 12, semgrep_info: 0, static_tools_not_run: 0, dev_time_per_car_min: 40, median_release_time_min: 12, rounds_per_car: 1, sonnet_precision: 1,
      codex_closeout_precision: 0.5,
    },
    worse: ['semgrep_findings', 'semgrep_warning', 'codex_closeout_precision'],
    same: ['eslint_findings', 'sonarjs_findings', 'duplicated_lines', 'duplication_pct', 'files_over_800_lines', 'cycle_imports', 'osv_critical', 'osv_high', 'semgrep_error', 'semgrep_info', 'static_tools_not_run', 'dev_time_per_car_min', 'median_release_time_min', 'rounds_per_car', 'sonnet_precision'],
  },
];

// 9600: its release run is not in the store, so no static figure, never its car's earlier queue run.
// An outage that started before the release is not its own.
export const SCORECARD_RELEASED_CASE = {
  trains: [
    scTrain(9600, { started_at: D('10T08:00'), cars: 1, merged: 1, release_pr: 9695, release_version: '0.5.30.0', release_live_at: D('10T20:00') }),
    scTrain(9601, { started_at: D('11T08:00'), cars: 1, merged: 1 }),
    scTrain(9602, { started_at: '2099-01-01T08:00:00Z', cars: 1, merged: 1, release_pr: 9696, release_live_at: '2099-01-01T20:00:00Z' }),
  ],
  cars: [scCar(9621, 9611, 9600), scCar(9695, 9600, null, { version: '0.5.30.0', branch: 'train/0.5.30' }), scCar(9641, 9612, 9601)],
  reviewers: [{ train_issue: null, reviewer: 'sonnet', model: 'claude-sonnet-5-5', verified_real: 1, verified_false: 0 }],
  runs: [
    scRun('r-9600-queue', 9621, '10T12:00'),
    scRun('r-9600-release-failed', 9695, '10T19:00', { branch: 'train/0.5.30', verdict: 'FAILED' }),
    scRun('r-9601-queue', 9641, '11T12:00'),
    // No own build: CRAP from the first nightly on main after the release, never the one before it.
    scBuild('n-9600-before', '10T01:00', 'main', null, null, { label: 'coverage-daily' }),
    scBuild('n-9600', '11T01:00', 'main', null, null, { label: 'coverage-daily' }),
    scBuild('n-9600-later', '12T01:00', 'main', null, null, { label: 'coverage-daily' }),
  ],
  static: [
    scTool('r-9600-queue', 'eslint', 996),
    scRule('r-9600-queue', 'eslint', 'max-lines', 3, 'warning'),
    scTool('r-9600-release-failed', 'eslint', 995),
    scTool('r-9601-queue', 'eslint', 7),
    scRule('r-9601-queue', 'eslint', 'complexity', 7, 'warning'),
    scTool('r-9601-queue', 'rt-tsc', null, 'did not run'),
    // ESLint ran but rt-max-lines did not: files_over_800_lines is NULL, never ESLint's 0 (#975).
    scTool('r-9601-queue', 'rt-max-lines', null, 'did not run'),
    ...[['n-9600-before', 1], ['n-9600', 7], ['n-9600-later', 8]].flatMap(([run, n]) => [scTool(run, 'crapper', n), scRule(run, 'crapper', 'crap-over-30', n, 'warning')]),
  ],
  probes: [{ recorded_at: '2099-01-01T19:55:00Z', target: 'app' }, { recorded_at: '2099-01-02T10:00:00Z', target: 'app' }],
  probeSpans: [{ from: D('10T19:00'), to: D('17T20:00') }],
  incidents: [{ target: 'app', started_at: D('10T19:00'), restored_at: D('10T20:30'), duration_min: 90 }],
  sizes: [
    { pr: 9621, train_issue: 9600, release_pr: false, recorded: true, large: null, code_lines: 300, total_lines: 300, bare_code_lines: 300, bare_partial: false, max_code_lines: null },
    { pr: 9641, train_issue: 9601, release_pr: false, recorded: true, large: false, code_lines: 300, total_lines: 300, bare_code_lines: 300, bare_partial: false, max_code_lines: 500 },
  ],
};
const SIZED_300 = { sized_cars: 1, median_bare_code_lines_per_car: 300, median_code_lines_per_car: 300, median_total_lines_per_car: 300 };
const SCORECARD_RELEASED_WANT = [
  { train_issue: 9600, released: true, crap_run_id: 'n-9600', crap_source: 'nightly on main', prod_availability_state: 'measured', figures: { manual_releases_after: 0, prod_outages: 0, crap_over_30: 7, ...SIZED_300 } },
  { train_issue: 9601, released: false, static_tools: 3, static_tools_not_run_names: 'rt-max-lines, rt-tsc', static_run_id: 'r-9601-queue', static_run_of: 'queue', figures: { eslint_findings: 7, eslint_reported: 0, eslint_rules_held: 1, sonarjs_findings: 0, static_tools_not_run: 2, ...SIZED_300, large_cars_pct: 0, large_cap_min: 500, large_cap_max: 500 }, same: ['median_bare_code_lines_per_car'] },
  { train_issue: 9602, released: true, prod_availability_state: 'window open', figures: { prod_outages: 0 } },
];
// October dates, so the rulings' dates in the view's `policy` fall where they really did.
const O = (dayTime) => `2026-10-${dayTime}:00Z`;
export const SCORECARD_STATES_CASE = {
  policy: SC_POLICY,
  trains: [
    scTrain(9700, { started_at: O('05T08:00'), released_once: false, cars: 1, merged: 1, first_version: '0.1.180', last_version: '0.1.180', last_live_at: O('05T20:00') }),
    scTrain(9701, { started_at: O('13T10:00'), release_pr: 9791, release_version: '0.5.40.0', release_live_at: O('13T20:00') }),
    scTrain(9702, { started_at: O('16T10:00'), cars: 1, merged: 0 }),
    scTrain(9703, { started_at: O('12T10:00'), cars: 1, merged: 0 }),
    scTrain(9704, { started_at: O('20T10:00'), cars: 1, merged: 0 }),
  ],
  cars: [
    scCar(9710, 9810, 9700, { version: '0.1.180' }),
    // #1570: a list without Codex, and a release PR's with it, leave the policy's cutoff; 9702 to 9704 name Codex.
    scCar(9711, 9811, 9701, { rounds: 1, set_reviewers: 'sonnet, gemini, deepseek' }),
    scCar(9712, 9812, 9701, { rounds: 1 }),
    scCar(9791, 9701, null, { version: '0.5.40.0', branch: 'train/0.5.40', set_reviewers: 'sonnet, codex' }),
    scCar(9721, 9821, 9702, { state: 'OPEN', set_reviewers: 'sonnet, codex' }),
    scCar(9731, 9831, 9703, { state: 'OPEN', set_reviewers: 'sonnet,codex' }),
    scCar(9751, 9851, 9704, { state: 'OPEN', set_reviewers: 'Sonnet, Codex' }),
  ],
  reviewers: [
    { train_issue: 9701, reviewer: 'sonnet', model: 'claude-sonnet-5-5', verified_real: 1, verified_false: 0 },
    { train_issue: 9701, reviewer: 'codex close-out', model: 'gpt-6.1-sol', verified_real: null, verified_false: null, verdicts_unknown: 1 },
    // A failed run is recorded with no real findings (#736): 0 / 0, never the train's figure.
    { train_issue: 9703, reviewer: 'codex', model: 'gpt-6.1-sol', verified_real: 0, verified_false: 0 },
    { train_issue: 9704, reviewer: 'codex', model: 'gpt-6.1-sol', verified_real: 2, verified_false: 1 },
  ],
  // October: scRun's own days are September's.
  runs: [
    scBuild('n-9700-before', '05T01:00', 'main', 70, 60, { started_at: O('05T01:00'), label: 'coverage-daily' }),
    scBuild('n-9700-dirty', '06T00:30', 'main', 99, 99, { started_at: O('06T00:30'), label: 'coverage-daily', dirty: true }),
    scBuild('n-9700', '06T01:00', 'main', 71, 61, { started_at: O('06T01:00'), label: 'coverage-daily', verdict: 'FAILED', coverage_changed_lines_pct: 55 }),
    scBuild('n-9700-later', '07T01:00', 'main', 72, 62, { started_at: O('07T01:00'), label: 'coverage-daily' }),
    scBuild('c-9701', '13T18:00', 'train/0.5.40', 80, 70, { started_at: O('13T18:00'), coverage_changed_lines_pct: 75.5 }),
  ],
  // The CTE needs a row to have a type.
  static: [scTool('r-none', 'eslint', 1)],
  briefs: [
    { train_issue: 9701, reviewer: 'codex close-out', pr: 9711, verified_real: 1 },
    { train_issue: 9701, reviewer: 'codex close-out', pr: 9712, verified_real: null },
    { train_issue: 9703, reviewer: 'codex', pr: 9731, verified_real: 0, failed: 'error' },
    { train_issue: 9703, reviewer: 'codex', pr: 9731, verified_real: 0, failed: 'quota' },
    { train_issue: 9704, reviewer: 'codex', pr: 9751, verified_real: 0, failed: 'balance' },
    { train_issue: 9704, reviewer: 'codex', pr: 9751, verified_real: 2, failed: null },
  ],
  // The cutoff is the raw journal's first row, never the latest view's re-recorded ones.
  events: [
    { event_id: '9711:known_issue_filed:a', pr: 9711, stage: 'known_issue_filed', ts: O('16T12:00') },
    { event_id: '9711:known_issue_filed:a', pr: 9711, stage: 'known_issue_filed', ts: O('16T12:05') },
    { event_id: '9712:known_issue_fixed:b', pr: 9712, stage: 'known_issue_fixed', ts: O('16T11:00') },
    { event_id: '9712:review_landed:x', pr: 9712, stage: 'review_landed', ts: O('13T16:00') },
  ],
  rawEvents: [
    { event_id: '9711:known_issue_filed:a', pr: 9711, stage: 'known_issue_filed', ts: O('13T15:00') },
    { event_id: '9712:known_issue_fixed:b', pr: 9712, stage: 'known_issue_fixed', ts: O('13T16:00') },
    { event_id: '9711:known_issue_filed:a', pr: 9711, stage: 'known_issue_filed', ts: O('16T12:00') },
    { event_id: '9712:known_issue_fixed:b', pr: 9712, stage: 'known_issue_fixed', ts: O('16T11:00') },
    { event_id: '9712:review_landed:x', pr: 9712, stage: 'review_landed', ts: O('13T16:00') },
  ],
};
export const SCORECARD_STATE_COLUMNS = ['train_issue', 'coverage_run_id', 'coverage_source', ...[...SCORECARD_SERIES.map(([series]) => series), 'codex_closeout', 'deepseek_closeout', 'coverage', 'prod_reliability'].flatMap((k) => [`${k}_state`, `${k}_note`]), 'known_issues_fixed_in_ride', 'known_issues_left', 'coverage_changed_lines_pct', 'codex_real', 'codex_false'];
const notRun = (note) => ['not run', note];
const NO_CAR_REVIEW = notRun('no review of its cars recorded');
const SHADOW = notRun('#1023: a shadow trial, on no car of this train');
const scStateRow = (train, o) => Object.fromEntries(SCORECARD_STATE_COLUMNS.map((name) => [name, name === 'train_issue' ? train : o[name] ?? null]));
const pairs = (o) => Object.fromEntries(Object.entries(o).flatMap(([k, [state, note]]) => [[`${k}_state`, state], [`${k}_note`, note]]));
export const SCORECARD_STATES_WANT = [
  scStateRow(9700, {
    coverage_run_id: 'n-9700', coverage_source: 'nightly on main',
    ...pairs({ gemini_toolless: SHADOW, sonnet: NO_CAR_REVIEW, gemini: NO_CAR_REVIEW, codex: NO_CAR_REVIEW, deepseek: notRun('did not exist before 0.5.13 (#848)'), codex_closeout: notRun('no close-out review recorded'), deepseek_closeout: notRun('did not exist before 0.5.13 (#848)'), coverage: ['measured', 'nightly on main, 5 h after the release'], prod_reliability: notRun('released before the team was marked in PostHog (#589)') }),
  }),
  scStateRow(9701, {
    coverage_run_id: 'c-9701', coverage_source: 'own build', coverage_changed_lines_pct: '75.5',
    ...pairs({ gemini_toolless: SHADOW, sonnet: ['measured', null], gemini: NO_CAR_REVIEW, codex: ['off by policy', '#479: no per-car Codex'], deepseek: NO_CAR_REVIEW, codex_closeout: ['incomplete', '1 of 2 briefs read; unread: #9712'], deepseek_closeout: notRun('#891: parked'), coverage: ['measured', null], prod_reliability: notRun('no reading recorded yet') }),
    known_issues_fixed_in_ride: 1, known_issues_left: 1,
  }),
  scStateRow(9702, {
    ...pairs({ gemini_toolless: SHADOW, sonnet: NO_CAR_REVIEW, gemini: NO_CAR_REVIEW, codex: notRun('configured, no review of its cars recorded'), deepseek: NO_CAR_REVIEW, codex_closeout: notRun('the close-out has not run yet'), deepseek_closeout: notRun('the close-out has not run yet'), coverage: notRun('no build of its own yet: the close-out takes one'), prod_reliability: notRun('not released yet') }),
    known_issues_fixed_in_ride: 0, known_issues_left: 0,
  }),
  scStateRow(9703, {
    ...pairs({ gemini_toolless: SHADOW, sonnet: NO_CAR_REVIEW, gemini: NO_CAR_REVIEW, codex: ['failing', 'over quota'], deepseek: NO_CAR_REVIEW, codex_closeout: notRun('the close-out has not run yet'), deepseek_closeout: notRun('the close-out has not run yet'), coverage: notRun('no build of its own yet: the close-out takes one'), prod_reliability: notRun('not released yet') }),
  }),
  scStateRow(9704, {
    ...pairs({ gemini_toolless: SHADOW, sonnet: NO_CAR_REVIEW, gemini: NO_CAR_REVIEW, codex: ['measured', null], deepseek: NO_CAR_REVIEW, codex_closeout: notRun('the close-out has not run yet'), deepseek_closeout: notRun('the close-out has not run yet'), coverage: notRun('no build of its own yet: the close-out takes one'), prod_reliability: notRun('not released yet') }),
    known_issues_fixed_in_ride: 0, known_issues_left: 0, codex_real: '2', codex_false: '1',
  }),
];
// #1986: the same trains in a repository with no ruling of its own: nothing off by policy, not there yet, or released before the mark.
const UNRULED = {
  9700: pairs({ deepseek: NO_CAR_REVIEW, deepseek_closeout: notRun('no close-out review recorded'), prod_reliability: notRun('no reading recorded yet') }),
  9701: pairs({ codex: NO_CAR_REVIEW, deepseek_closeout: notRun('no close-out review recorded') }),
};
export const scorecardStatesUnruled = () => SCORECARD_STATES_WANT.map((w) => ({ ...w, ...(UNRULED[w.train_issue] ?? {}) }));
export const scorecardStateRow = (r) => Object.fromEntries(SCORECARD_STATE_COLUMNS.map((name) => [name, r[name] == null ? null : name === 'train_issue' || name.startsWith('known_issues_') ? Number(r[name]) : String(r[name])]));
export function scorecardStatesDiff(got, want = SCORECARD_STATES_WANT) {
  const out = [];
  for (let i = 0; i < Math.max(got.length, want.length); i += 1) {
    const [g, w] = [got[i] ?? {}, want[i] ?? {}];
    for (const name of SCORECARD_STATE_COLUMNS) if (JSON.stringify(g[name] ?? null) !== JSON.stringify(w[name] ?? null)) out.push(`#${w.train_issue ?? g.train_issue} ${name}: got ${JSON.stringify(g[name] ?? null)}, want ${JSON.stringify(w[name] ?? null)}`);
  }
  return out;
}

export const scorecardReleasedWant = () => scorecardWant(SCORECARD_RELEASED_WANT);

export function scorecardWant(wants = SCORECARD_WANT) {
  return wants.map((w) => {
    const row = Object.fromEntries(SCORECARD_COLUMNS.map((name) => [name, null]));
    for (const key of ['train_issue', 'released', 'coverage_run_id', 'static_tools', 'static_tools_not_run_names', 'static_other_tools', 'static_run_id', 'static_run_of', 'crap_run_id', 'crap_source']) if (w[key] !== undefined) row[key] = w[key];
    row.prod_reliability_state = w.prod_reliability_state ?? 'not run';
    row.prod_availability_state = w.prod_availability_state ?? 'not run';
    for (const [reviewer, [real, falseCount]] of Object.entries(w.reviewers ?? {})) {
      row[`${reviewer}_real`] = real;
      row[`${reviewer}_false`] = falseCount;
    }
    for (const [name, value] of Object.entries(w.figures ?? {})) row[name] = value;
    for (const name of w.worse ?? []) row[`${name}_worse`] = true;
    for (const name of w.same ?? []) row[`${name}_worse`] = false;
    return row;
  });
}

export function scorecardRow(r) {
  const value = (name) => {
    const v = r[name];
    if (v == null) return null;
    if (SCORECARD_TEXT.has(name)) return String(v);
    if (name === 'released' || name.endsWith('_worse')) return v === true || v === 'true';
    return Math.round(Number(v) * 100) / 100;
  };
  return Object.fromEntries(SCORECARD_COLUMNS.map((name) => [name, value(name)]));
}

export function scorecardDiff(got, want) {
  const out = [];
  for (let i = 0; i < Math.max(got.length, want.length); i += 1) {
    const [g, w] = [got[i] ?? {}, want[i] ?? {}];
    for (const name of SCORECARD_COLUMNS) if (JSON.stringify(g[name] ?? null) !== JSON.stringify(w[name] ?? null)) out.push(`#${w.train_issue ?? g.train_issue} ${name}: got ${JSON.stringify(g[name] ?? null)}, want ${JSON.stringify(w[name] ?? null)}`);
  }
  return out;
}

// Each must be 0: a train twice, a static figure with no run named for it, a mark without its figure.
export function scorecardInvariantsSql(keyed = false) {
  const fromTheRun = ['eslint_findings', 'eslint_reported', 'eslint_rules_held', 'sonarjs_findings', 'duplicated_lines', 'duplication_pct', 'files_over_800_lines', 'complexity_max', 'cognitive_max', 'cognitive_p90', 'unused_exports', 'cycle_imports', 'osv_critical', 'osv_high', 'semgrep_findings', 'semgrep_error', 'semgrep_warning', 'semgrep_info', 'static_tools_not_run', 'dependabot_open', 'outdated_major', 'tsc_errors', 'tsc_strict_errors'];
  return [
    'SELECT COUNT(*) AS n_rows,',
    `  COUNT(*) - COUNT(DISTINCT ${trainKey(keyed)}) AS train_twice,`,
    `  COUNTIF(static_run_id IS NULL AND (${fromTheRun.map((name) => `${name} IS NOT NULL`).join(' OR ')})) AS static_without_run,`,
    '  COUNTIF(crap_run_id IS NULL AND crap_over_30 IS NOT NULL) AS crap_without_run,',
    `  COUNTIF(${SCORECARD_FIGURES.map(([name]) => `(${name} IS NULL AND ${name}_worse IS NOT NULL)`).join(' OR ')}) AS mark_without_figure`,
    `FROM \`${Q}.v_train_scorecard\``,
  ].join('\n');
}
