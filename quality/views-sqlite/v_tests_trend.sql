-- twin of quality/views/v_tests_trend.sql 085ca672898e
CREATE VIEW v_tests_trend AS
SELECT
  date_tz(started_at, '{{time_zone}}') AS day,
  COUNT(*) AS runs,
  countif(verdict = 'PASSED') AS passed,
  safe_divide(countif(verdict = 'PASSED'), COUNT(*)) AS pass_rate,
  approx_quantile(vitest_seconds, 2, 1) AS median_vitest_seconds,
  approx_quantile(wall_seconds, 2, 1) AS median_wall_seconds,
  MAX(tests_total) AS tests_total,
  SUM(tests_failed) AS tests_failed,
  SUM(lint_errors) AS lint_errors,
  MAX(lint_warnings) AS max_lint_warnings,
  SUM(cost_usd) AS cost_usd,
  countif(cost_usd IS NULL) AS unpriced_runs,
  repo
FROM test_runs_latest
WHERE NOT IFNULL(coverage_build, FALSE) AND NOT IFNULL(dirty, FALSE) AND IFNULL(scope, 'full') = 'full'
GROUP BY repo, day
