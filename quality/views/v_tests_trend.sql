-- The suite's health: full, committed, non-coverage runs only; a day's test spend is v_costs'. cost_usd is the priced runs' part, unpriced_runs the rest.
CREATE OR REPLACE VIEW `{{project}}.{{dataset}}.v_tests_trend` AS
SELECT
  DATE(started_at, '{{time_zone}}') AS day,
  COUNT(*) AS runs,
  COUNTIF(verdict = 'PASSED') AS passed,
  SAFE_DIVIDE(COUNTIF(verdict = 'PASSED'), COUNT(*)) AS pass_rate,
  APPROX_QUANTILES(vitest_seconds, 2)[OFFSET(1)] AS median_vitest_seconds,
  APPROX_QUANTILES(wall_seconds, 2)[OFFSET(1)] AS median_wall_seconds,
  MAX(tests_total) AS tests_total,
  SUM(tests_failed) AS tests_failed,
  SUM(lint_errors) AS lint_errors,
  MAX(lint_warnings) AS max_lint_warnings,
  SUM(cost_usd) AS cost_usd,
  COUNTIF(cost_usd IS NULL) AS unpriced_runs,
  repo
FROM `{{project}}.{{dataset}}.test_runs_latest`
WHERE NOT IFNULL(coverage_build, FALSE) AND NOT IFNULL(dirty, FALSE) AND IFNULL(scope, 'full') = 'full'
GROUP BY repo, day
