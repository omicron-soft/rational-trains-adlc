-- Coverage builds only, full runs only; the whole app is dir '(all)'.
CREATE OR REPLACE VIEW `{{project}}.{{dataset}}.v_coverage_trend` AS
SELECT
  r.started_at,
  DATE(r.started_at, '{{time_zone}}') AS day,
  r.run_id,
  r.branch,
  r.label,
  '(all)' AS dir,
  CAST(NULL AS INT64) AS files,
  r.coverage_lines_pct AS lines_pct,
  r.coverage_statements_pct AS statements_pct,
  r.coverage_branches_pct AS branches_pct,
  r.coverage_functions_pct AS functions_pct,
  r.repo
FROM `{{project}}.{{dataset}}.test_runs_latest` AS r
WHERE r.coverage_lines_pct IS NOT NULL AND IFNULL(r.scope, 'full') = 'full'
UNION ALL
SELECT
  d.started_at,
  DATE(d.started_at, '{{time_zone}}'),
  d.run_id,
  r.branch,
  r.label,
  d.dir,
  d.files,
  d.lines_pct,
  d.statements_pct,
  d.branches_pct,
  d.functions_pct,
  d.repo
FROM `{{project}}.{{dataset}}.coverage_dirs_latest` AS d
LEFT JOIN `{{project}}.{{dataset}}.test_runs_latest` AS r USING (repo, run_id)
WHERE IFNULL(r.scope, 'full') = 'full'
