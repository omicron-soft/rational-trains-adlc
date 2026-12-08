-- twin of quality/views/test_files_flaky.sql e58f8a21f0ff
CREATE VIEW test_files_flaky AS
SELECT
  f.path,
  f.suite,
  f.component,
  f.target,
  f."commit",
  countif(f.status = 'failed') AS failed_runs,
  countif(f.status = 'passed') AS passed_runs,
  MIN(f.started_at) AS first_seen,
  MAX(f.started_at) AS last_seen,
  f.repo
FROM test_files_latest AS f
JOIN test_runs_latest AS r USING (repo, run_id)
WHERE NOT IFNULL(r.dirty, FALSE)
  AND f."commit" IS NOT NULL
  AND NOT IFNULL(r.coverage_build, FALSE)
  AND IFNULL(r.scope, 'full') = 'full'
GROUP BY f.repo, f.path, f.suite, f.component, f.target, f."commit"
HAVING failed_runs > 0 AND passed_runs > 0
