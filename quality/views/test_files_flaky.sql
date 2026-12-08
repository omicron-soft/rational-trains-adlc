-- Dirty runs and runs with no commit are out: their source is not the commit, and NULL commits would group as one.
-- One line per identity (#1197): a target that always fails beside one that always passes is no flake.
CREATE OR REPLACE VIEW `{{project}}.{{dataset}}.test_files_flaky` AS
SELECT
  f.path,
  f.suite,
  f.component,
  f.target,
  f.`commit`,
  COUNTIF(f.status = 'failed') AS failed_runs,
  COUNTIF(f.status = 'passed') AS passed_runs,
  MIN(f.started_at) AS first_seen,
  MAX(f.started_at) AS last_seen,
  f.repo
FROM `{{project}}.{{dataset}}.test_files_latest` AS f
JOIN `{{project}}.{{dataset}}.test_runs_latest` AS r USING (repo, run_id)
WHERE NOT IFNULL(r.dirty, FALSE)
  AND f.`commit` IS NOT NULL
  -- A coverage build's timeouts are the instrumentation's, not flakes.
  AND NOT IFNULL(r.coverage_build, FALSE)
  AND IFNULL(r.scope, 'full') = 'full'
GROUP BY f.repo, f.path, f.suite, f.component, f.target, f.`commit`
HAVING failed_runs > 0 AND passed_runs > 0
