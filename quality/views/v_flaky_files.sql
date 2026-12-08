CREATE OR REPLACE VIEW `{{project}}.{{dataset}}.v_flaky_files` AS
SELECT
  path,
  suite,
  component,
  target,
  COUNT(*) AS flaky_commits,
  SUM(failed_runs) AS failed_runs,
  SUM(passed_runs) AS passed_runs,
  MIN(first_seen) AS first_seen,
  MAX(last_seen) AS last_seen,
  repo
FROM `{{project}}.{{dataset}}.test_files_flaky`
GROUP BY repo, path, suite, component, target
