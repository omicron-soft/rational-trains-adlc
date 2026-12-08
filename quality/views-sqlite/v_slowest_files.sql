-- twin of quality/views/v_slowest_files.sql 6091aba974e1
CREATE VIEW v_slowest_files AS
SELECT
  f.path,
  COUNT(*) AS runs,
  approx_quantile(f.seconds, 2, 1) AS median_seconds,
  approx_quantile(f.seconds, 10, 9) AS p90_seconds,
  MAX(f.seconds) AS max_seconds,
  MAX(f.tests) AS tests,
  MAX(f.started_at) AS last_seen,
  f.repo
FROM test_files_latest AS f
JOIN test_runs_latest AS r USING (repo, run_id)
WHERE f.started_at >= unixepoch('now', '-14 days', 'subsec')
  AND NOT IFNULL(r.coverage_build, FALSE)
  AND NOT IFNULL(r.dirty, FALSE)
  AND IFNULL(r.scope, 'full') = 'full'
  AND f.seconds IS NOT NULL
GROUP BY f.repo, f.path
