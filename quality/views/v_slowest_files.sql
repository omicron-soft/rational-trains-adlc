CREATE OR REPLACE VIEW `{{project}}.{{dataset}}.v_slowest_files` AS
SELECT
  f.path,
  COUNT(*) AS runs,
  APPROX_QUANTILES(f.seconds, 2)[OFFSET(1)] AS median_seconds,
  APPROX_QUANTILES(f.seconds, 10)[OFFSET(9)] AS p90_seconds,
  MAX(f.seconds) AS max_seconds,
  MAX(f.tests) AS tests,
  MAX(f.started_at) AS last_seen,
  f.repo
FROM `{{project}}.{{dataset}}.test_files_latest` AS f
JOIN `{{project}}.{{dataset}}.test_runs_latest` AS r USING (repo, run_id)
WHERE f.started_at >= TIMESTAMP_SUB(CURRENT_TIMESTAMP(), INTERVAL 14 DAY)
  AND NOT IFNULL(r.coverage_build, FALSE)
  AND NOT IFNULL(r.dirty, FALSE)
  AND IFNULL(r.scope, 'full') = 'full'
  AND f.seconds IS NOT NULL
GROUP BY f.repo, f.path
